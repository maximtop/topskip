/**
 * @file Chunking tunables shared by the BYOK (extension) and server (backend)
 * promo-analysis routes. Change only with evaluation data.
 */

import type { ChunkPlanOptions } from '@topskip/common/promo-chunk-planner';

/**
 * Merge adjacent LLM-reported blocks when the gap is at most this (seconds).
 */
export const BLOCK_MERGE_GAP_SEC = 3;

/**
 * Drop blocks whose `startSec` is farther than this outside the chunk range.
 */
export const CHUNK_BLOCK_TOLERANCE_SEC = 5;

/**
 * Remote-model routes: transcript character budget per model call.
 */
const SERVER_CHUNK_BUDGET_CHARS = 60_000;

/**
 * Remote-model routes: fixed overlap so a typical promo block fits fully
 * inside at least one chunk; longer blocks are stitched by the cross-chunk
 * merge.
 */
const SERVER_CHUNK_OVERLAP_SEC = 240;

/**
 * Remote-model routes: chunk cap. A transcript at the 500k-char limit needs
 * 10–12 chunks once `[sec]` prefixes and overlap count, assuming captions of
 * about 30 characters or more (shorter ones carry more prefixes); the planner
 * shrinks the overlap before it would truncate coverage.
 */
const SERVER_MAX_CHUNKS_PER_VIDEO = 12;

/**
 * The remote-model values above as one plan, shared by the server route and the
 * extension's own-key cloud providers so both split a transcript into the same
 * chunks. A model with a small context plans with its own budget.
 */
export const REMOTE_MODEL_CHUNK_PLAN_OPTIONS: ChunkPlanOptions = {
    budgetChars: SERVER_CHUNK_BUDGET_CHARS,
    maxChunks: SERVER_MAX_CHUNKS_PER_VIDEO,
    overlap: { kind: 'fixed', sec: SERVER_CHUNK_OVERLAP_SEC },
};
