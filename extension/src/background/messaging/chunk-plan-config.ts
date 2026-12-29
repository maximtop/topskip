/**
 * @file Block-merge tunables shared with the server route, and the safety caps
 * applied to chunk-related log fields.
 */

export {
    BLOCK_MERGE_GAP_SEC,
    CHUNK_BLOCK_TOLERANCE_SEC,
} from '@topskip/common/promo-chunking-config';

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
