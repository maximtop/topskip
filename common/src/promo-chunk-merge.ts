/**
 * @file Filters promo blocks reported for one caption chunk down to the
 * blocks that plausibly belong to that chunk's time range, before
 * cross-chunk merge.
 */

import type { PromoBlock } from '@topskip/common/promo-types';

/**
 * Where a slice sits in its transcript, which decides which of its edges a
 * neighbouring slice covers.
 */
export interface SlicePosition {
    /**
     * Whether no analyzed caption precedes the slice.
     */
    startsTranscript: boolean;

    /**
     * Whether no caption of the video follows the slice. The last slice of a
     * plan that a limit cut short does not end the transcript.
     */
    endsTranscript: boolean;
}

/**
 * Chunk-local promo block filtering before cross-chunk merge; static API only.
 */
export class ChunkMerge {
    /**
     * Keeps the blocks one slice may contribute. A boundary shared with a
     * neighbouring slice is trimmed to the slice's own caption span, because
     * the neighbour covers what lies beyond it. Where the slice begins or
     * ends the transcript there is no neighbour, so that edge stays open and a
     * promo the model times just before the first caption is kept.
     *
     * @param blocks - Parsed blocks from the slice's response
     * @param slice - Caption span of the slice and its position
     * @param toleranceSec - Slack on both closed sides
     *
     * @returns Filtered blocks (copy)
     */
    static filterPromoBlocksForSlice(
        blocks: readonly PromoBlock[],
        slice: SlicePosition & { startSec: number; endSec: number },
        toleranceSec: number,
    ): PromoBlock[] {
        return ChunkMerge.filterPromoBlocksForChunkTimeRange(
            blocks,
            slice.startsTranscript ? Number.NEGATIVE_INFINITY : slice.startSec,
            slice.endsTranscript ? Number.POSITIVE_INFINITY : slice.endSec,
            toleranceSec,
        );
    }

    /**
     * Drops promo blocks whose `startSec` lies outside this chunk's caption time
     * span, expanded by `toleranceSec` on both sides. Lets `endSec` extend past
     * the chunk so overlaps merge with later chunks; trims bogus chunk-local
     * timestamps from the model.
     *
     * @param blocks - Parsed blocks from one chunk response
     * @param chunkStartSec - First caption `startSec` in the chunk
     * @param chunkEndSec - Last caption `startSec` in the chunk
     * @param toleranceSec - Slack on both sides
     *
     * @returns Filtered blocks (copy)
     */
    static filterPromoBlocksForChunkTimeRange(
        blocks: readonly PromoBlock[],
        chunkStartSec: number,
        chunkEndSec: number,
        toleranceSec: number,
    ): PromoBlock[] {
        const lo = chunkStartSec - toleranceSec;
        const hi = chunkEndSec + toleranceSec;
        return blocks.filter((b) => b.startSec >= lo && b.startSec <= hi);
    }
}
