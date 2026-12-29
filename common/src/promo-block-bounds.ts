/**
 * @file Timing rules that hold model-reported promo blocks to the captions the
 * model saw, shared by the server and own-key routes.
 */

import { resolvePromoBlockEnd } from '@topskip/common/promo-block';

import type { PromoBlock } from '@topskip/common/promo-types';

/**
 * The caption span a promo block is checked against.
 */
export interface CaptionBounds {
    /**
     * Start of the first caption in seconds. The model sees nothing earlier, so
     * a block from here to the end covers the whole video.
     */
    transcriptStartSec: number;

    /**
     * Authoritative video length in seconds, when known. Caption transcripts use
     * the end of their timeline, so a model can report ends past it.
     */
    durationSec: number | undefined;
}

/**
 * Bounds checks for model-reported promo blocks; static API only.
 */
export class PromoBlockBounds {
    /**
     * Keeps a tail block that overshoots the video from discarding the whole
     * result. The end may be explicit or implied, and merging nearby blocks
     * makes an implied end explicit. A block that starts outside the video is
     * left for {@link PromoBlockBounds.isSafe} to reject.
     *
     * @param block - Model block with a well-formed end.
     * @param durationSec - Known video duration, if available.
     *
     * @returns Original block or a copy ending at the known video boundary.
     */
    static clampEnd(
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
     * Timing rules that the block schema cannot express.
     *
     * @param block - Block with its end already clamped.
     * @param bounds - Caption span the model was shown.
     *
     * @returns Whether the block is safe to deliver to a player.
     */
    static isSafe(block: PromoBlock, bounds: CaptionBounds): boolean {
        const { durationSec, transcriptStartSec } = bounds;
        const { endSec } = resolvePromoBlockEnd(block);
        // Far enough out, adding the implied length no longer moves the end.
        if (endSec <= block.startSec) {
            return false;
        }

        if (durationSec === undefined) {
            return true;
        }

        if (endSec > durationSec) {
            return false;
        }

        return !(block.startSec <= transcriptStartSec && endSec >= durationSec);
    }
}
