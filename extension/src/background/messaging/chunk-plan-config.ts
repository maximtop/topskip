/**
 * @file Tunables for transcript chunking and the safety caps applied to
 * chunk-related log fields. Change only with evaluation data.
 */

import type { ChunkPlanOptions } from '@topskip/common/promo-chunk-planner';

export {
    BLOCK_MERGE_GAP_SEC,
    CHUNK_BLOCK_TOLERANCE_SEC,
} from '@topskip/common/promo-chunking-config';

/**
 * On-device model: upper bound on adapter calls per video analysis.
 */
const LOCAL_MODEL_MAX_CHUNKS_PER_VIDEO = 8;

/**
 * On-device model: target overlap as a fraction of the per-chunk char budget
 * (converted to seconds via transcript).
 */
const LOCAL_MODEL_OVERLAP_FRACTION = 0.15;

/**
 * On-device model: minimum overlap window in seconds of video time.
 */
const LOCAL_MODEL_OVERLAP_FLOOR_SEC = 30;

/**
 * On-device model: maximum overlap window in seconds of video time.
 */
const LOCAL_MODEL_OVERLAP_CEILING_SEC = 90;

/**
 * Chunk cap and overlap for the on-device model. Its context holds only a few
 * thousand tokens, so the per-call budget is measured from the live session
 * and the shared remote-model plan (one large budget, long fixed overlap)
 * would not fit.
 */
export const LOCAL_MODEL_CHUNK_POLICY: Omit<ChunkPlanOptions, 'budgetChars'> = {
    maxChunks: LOCAL_MODEL_MAX_CHUNKS_PER_VIDEO,
    overlap: {
        kind: 'dynamic',
        floorSec: LOCAL_MODEL_OVERLAP_FLOOR_SEC,
        ceilingSec: LOCAL_MODEL_OVERLAP_CEILING_SEC,
        fraction: LOCAL_MODEL_OVERLAP_FRACTION,
    },
};

/**
 * Safety cap for chunk text in service worker logs.
 */
export const LOG_CHUNK_TEXT_MAX_CHARS = 200_000;

/**
 * Safety cap for raw assistant text in logs.
 */
export const LOG_RAW_ASSISTANT_MAX_CHARS = 64_000;

/**
 * Safety cap for merged transcript in aggregate logs.
 */
export const LOG_MERGED_TEXT_MAX_CHARS = 300_000;
