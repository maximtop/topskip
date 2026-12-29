/**
 * @file Validates and normalizes model-produced promo blocks before the backend can deliver
 * them to clients: clamps block ends to the known video duration, rejects unsafe timing,
 * and deduplicates the result.
 */

import { DEFAULT_PROMO_BLOCK_DURATION_SEC } from '@topskip/common/promo-block';
import { sortAndDedupePromoBlocks } from '@topskip/common/promo-dedupe';
import { promoBlockSchema } from '@topskip/common/server-analysis-contract';
import * as v from 'valibot';

import {
    BACKEND_ANALYSIS_FAILURE_REASON,
    type BackendAnalysisFailureReason,
} from '@topskip/backend/analysis/promo-analysis-types';

import type { PromoBlock } from '@topskip/common/promo-types';

const MIN_TIMELINE_SEC = 0;
const FULL_VIDEO_BLOCK_START_SEC = 0;
const OPEN_ENDED_BLOCK_IMPLIED_DURATION_SEC = DEFAULT_PROMO_BLOCK_DURATION_SEC;

/**
 * Input for backend promo block normalization.
 */
export interface BackendPromoBlockNormalizationInput {
    /**
     * Raw promo blocks produced by the model, not yet validated or bounded.
     */
    promoBlocks: PromoBlock[];

    /**
     * Authoritative video length in seconds, when known. Caption uploads use the
     * end of the transcript timeline, so a model can report ends past it.
     */
    durationSec: number | undefined;
}

/**
 * Result of validating and normalizing model-produced promo blocks.
 */
export type BackendPromoBlockNormalizationResult = | { ok: true; promoBlocks: PromoBlock[] }
    | { ok: false; failureReason: BackendAnalysisFailureReason };

/**
 * Mirrors content-side interpretation for blocks that omit an explicit end.
 *
 * @param block - Validated promo block.
 *
 * @returns Explicit or implied timeline end.
 */
function effectiveEndSec(block: PromoBlock): number {
    return (
        block.endSec ?? block.startSec + OPEN_ENDED_BLOCK_IMPLIED_DURATION_SEC
    );
}

/**
 * Keeps a tail block that overshoots the video from discarding the whole result.
 * The end may be explicit or implied, and an implied end becomes explicit when
 * chunk results are merged. A block that starts outside the video is left for
 * validation to reject.
 *
 * @param block - Schema-valid model block, so a malformed end cannot be hidden.
 * @param durationSec - Known video duration, if available.
 *
 * @returns Original block or a copy ending at the known video boundary.
 */
function clampBlockEnd(
    block: PromoBlock,
    durationSec: number | undefined,
): PromoBlock {
    if (
        durationSec === undefined
        || block.startSec >= durationSec
        || effectiveEndSec(block) <= durationSec
    ) {
        return block;
    }
    return { ...block, endSec: durationSec };
}

/**
 * Builds a validation predicate scoped to the known duration.
 *
 * @param durationSec - Known video duration, if the extension sent one.
 *
 * @returns Predicate that accepts only delivery-safe blocks.
 */
function isSafeBlock(
    durationSec: number | undefined,
): (block: PromoBlock) => boolean {
    return (block) => {
        const parsed = v.safeParse(promoBlockSchema, block);
        if (!parsed.success) {
            return false;
        }

        const endSec = effectiveEndSec(parsed.output);
        if (
            parsed.output.startSec < MIN_TIMELINE_SEC
            || endSec <= parsed.output.startSec
        ) {
            return false;
        }

        if (durationSec === undefined) {
            return true;
        }

        if (parsed.output.startSec > durationSec || endSec > durationSec) {
            return false;
        }

        return !(
            parsed.output.startSec <= FULL_VIDEO_BLOCK_START_SEC
            && endSec >= durationSec
        );
    };
}

/**
 * Keeps unsafe model timing failures mapped to one public terminal reason.
 *
 * @returns Stable unsafe-block normalization failure.
 */
function unsafeBlocks(): BackendPromoBlockNormalizationResult {
    return {
        ok: false,
        failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
    };
}

/**
 * Normalizes model promo blocks before the backend can deliver them to clients.
 *
 * @param input - Raw model blocks and optional known video duration.
 *
 * @returns Sorted safe blocks, or a stable unsafe-block failure.
 */
export function normalizeBackendPromoBlocks(
    input: BackendPromoBlockNormalizationInput,
): BackendPromoBlockNormalizationResult {
    const parsed = v.safeParse(v.array(promoBlockSchema), input.promoBlocks);
    if (!parsed.success) {
        return unsafeBlocks();
    }

    const durationBoundBlocks = parsed.output.map((block) => clampBlockEnd(block, input.durationSec));
    if (!durationBoundBlocks.every(isSafeBlock(input.durationSec))) {
        return unsafeBlocks();
    }

    const normalized = sortAndDedupePromoBlocks(durationBoundBlocks);
    if (!normalized.every(isSafeBlock(input.durationSec))) {
        return unsafeBlocks();
    }

    return { ok: true, promoBlocks: normalized };
}
