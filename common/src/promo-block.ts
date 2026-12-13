/**
 * @file Shared end-time semantics for promo merging, seeking and display.
 */

import type { PromoBlock } from '@topskip/common/promo-types';

/**
 * Unknown ends use a fixed estimate so playback and presentation agree.
 */
export const DEFAULT_PROMO_BLOCK_DURATION_SEC = 30;

/**
 * Only an end after the start can describe a measured interval. Keep the
 * estimate explicit so callers can distinguish it even after duration limits.
 *
 * @param block - Sponsor interval on the video clock.
 */
export function resolvePromoBlockEnd(block: PromoBlock): { endSec: number; approximate: boolean } {
    if (block.endSec !== undefined && block.endSec > block.startSec) {
        return { endSec: block.endSec, approximate: false };
    }
    return { endSec: block.startSec + DEFAULT_PROMO_BLOCK_DURATION_SEC, approximate: true };
}
