/**
 * @file Validates and normalizes model-produced promo blocks before the backend can deliver
 * them to clients: clamps block ends to the known video duration, merges nearby blocks and
 * rejects unsafe timing.
 */

import { resolvePromoBlockEnd } from '@topskip/common/promo-block';
import { BLOCK_MERGE_GAP_SEC } from '@topskip/common/promo-chunking-config';
import { mergePromoBlocksWithGap } from '@topskip/common/promo-dedupe';
import { promoBlockSchema } from '@topskip/common/server-analysis-contract';
import * as v from 'valibot';

import {
    BACKEND_ANALYSIS_FAILURE_REASON,
    type BackendAnalysisFailureReason,
} from '@topskip/backend/analysis/promo-analysis-types';

import type { PromoBlock } from '@topskip/common/promo-types';

const MIN_TIMELINE_SEC = 0;
const FULL_VIDEO_BLOCK_START_SEC = 0;

/**
 * Input for backend promo block normalization.
 */
export interface BackendPromoBlockNormalizationInput {
    /**
     * Raw promo blocks produced by the model, not yet validated, bounded or merged.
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
 * Keeps a tail block that overshoots the video from discarding the whole result.
 * The end may be explicit or implied, and merging nearby blocks makes an implied
 * end explicit. A block that starts outside the video is left for validation to
 * reject.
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
        || resolvePromoBlockEnd(block).endSec <= durationSec
    ) {
        return block;
    }
    return { ...block, endSec: durationSec };
}

/**
 * Builds a validation predicate scoped to the known duration.
 *
 * @param durationSec - Known video duration, if available.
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

        const { endSec } = resolvePromoBlockEnd(parsed.output);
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
 * @returns Sorted and merged safe blocks, or a stable unsafe-block failure.
 */
export function normalizeBackendPromoBlocks(
    input: BackendPromoBlockNormalizationInput,
): BackendPromoBlockNormalizationResult {
    // Each block is validated before the merge, which reads an end at or before
    // the start as a missing one and would absorb the malformed block.
    const parsed = v.safeParse(v.array(promoBlockSchema), input.promoBlocks);
    if (!parsed.success) {
        return unsafeBlocks();
    }

    const durationBoundBlocks = parsed.output.map((block) => clampBlockEnd(block, input.durationSec));
    const normalized = mergePromoBlocksWithGap(durationBoundBlocks, BLOCK_MERGE_GAP_SEC);
    if (!normalized.every(isSafeBlock(input.durationSec))) {
        return unsafeBlocks();
    }

    return { ok: true, promoBlocks: normalized };
}
