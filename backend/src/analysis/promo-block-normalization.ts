/**
 * @file Validates and normalizes model-produced promo blocks before the backend can deliver
 * them to clients: clamps block ends to the known video duration, merges nearby blocks and
 * rejects unsafe timing.
 */

import { PromoBlockBounds, type CaptionBounds } from '@topskip/common/promo-block-bounds';
import { BLOCK_MERGE_GAP_SEC } from '@topskip/common/promo-chunking-config';
import { mergePromoBlocksWithGap } from '@topskip/common/promo-dedupe';
import { promoBlockSchema } from '@topskip/common/server-analysis-contract';
import * as v from 'valibot';

import {
    BACKEND_ANALYSIS_FAILURE_REASON,
    type BackendAnalysisFailureReason,
} from '@topskip/backend/analysis/promo-analysis-types';

import type { PromoBlock } from '@topskip/common/promo-types';

/**
 * Input for backend promo block normalization.
 */
export interface BackendPromoBlockNormalizationInput extends CaptionBounds {
    /**
     * Raw promo blocks produced by the model, not yet validated, bounded or merged.
     */
    promoBlocks: PromoBlock[];
}

/**
 * Result of validating and normalizing model-produced promo blocks.
 */
export type BackendPromoBlockNormalizationResult = | { ok: true; promoBlocks: PromoBlock[] }
    | { ok: false; failureReason: BackendAnalysisFailureReason };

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
 * @param input - Raw model blocks and the transcript bounds they are checked against.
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

    const durationBoundBlocks = parsed.output.map(
        (block) => PromoBlockBounds.clampEnd(block, input.durationSec),
    );
    const normalized = mergePromoBlocksWithGap(durationBoundBlocks, BLOCK_MERGE_GAP_SEC);
    if (!normalized.every((block) => PromoBlockBounds.isSafe(block, input))) {
        return unsafeBlocks();
    }

    return { ok: true, promoBlocks: normalized };
}
