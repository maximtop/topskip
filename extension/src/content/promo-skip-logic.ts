/**
 * @file Promo block skip decision logic: evaluates when to skip a detected
 * promo block, tracks already-fired blocks, and explains suppressed skips.
 */

import { resolvePromoBlockEnd } from '@topskip/common/promo-block';

import { MAX_PLAYBACK_DELTA_SEC } from '@/content/skip-logic';

import type { PromoBlock } from '@topskip/common/promo-types';

/**
 * Playback state needed to evaluate promo block skip decisions.
 */
export interface PromoBlocksSkipInput {
    /**
     * Media time in seconds at the previous `timeupdate`.
     */
    prevTime: number;

    /**
     * Media time in seconds at the current `timeupdate`.
     */
    currentTime: number;

    /**
     * Media duration in seconds.
     */
    duration: number;

    /**
     * True while the browser is seeking (user scrub or programmatic seek).
     */
    isSeeking: boolean;

    /**
     * Rounded `startSec` keys for blocks that already fired
     * (stable across list reorders).
     */
    firedStartKeys: ReadonlySet<number>;

    /**
     * Detected promo blocks for the current video.
     */
    blocks: readonly PromoBlock[];
}

/**
 * Action produced by promo block skip evaluation.
 */
export type PromoBlocksSkipDecision = | { action: 'none' }
    | { action: 'skip'; blockIndex: number; targetTime: number };

/**
 * Computes seek target for a block, clamped to media duration.
 *
 * @param block - Promo block
 * @param duration - Media duration in seconds
 *
 * @returns Target `currentTime` after skip
 */
export function computePromoBlockTargetTime(
    block: PromoBlock,
    duration: number,
): number {
    return Math.min(resolvePromoBlockEnd(block).endSec, duration);
}

/**
 * Stable integer key for “already skipped” tracking across block list edits.
 *
 * @param startSec - Block start time
 *
 * @returns Rounded second used as fired-tracking key
 */
export function promoBlockStartKey(startSec: number): number {
    return Math.round(startSec);
}

/**
 * Decides whether to skip the next unseen promo block when playback crosses its
 * start during natural playback (FR-015).
 *
 * @param input - Playback state and blocks
 *
 * @returns Skip decision or none
 */
export function evaluatePromoBlocksSkip(
    input: PromoBlocksSkipInput,
): PromoBlocksSkipDecision {
    const {
        prevTime,
        currentTime,
        duration,
        isSeeking,
        firedStartKeys,
        blocks,
    } = input;

    if (
        !Number.isFinite(duration)
        || duration <= 0
        || isSeeking
        || blocks.length === 0
    ) {
        return { action: 'none' };
    }

    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        if (block !== undefined) {
            const startKey = promoBlockStartKey(block.startSec);
            if (!firedStartKeys.has(startKey)) {
                const start = block.startSec;
                const crossed = prevTime < start
                    && currentTime >= start
                    && currentTime < duration + 0.001;
                if (crossed) {
                    const delta = currentTime - prevTime;
                    if (delta <= MAX_PLAYBACK_DELTA_SEC) {
                        const targetTime = computePromoBlockTargetTime(block, duration);
                        // One time update can pass a whole short block; seeking
                        // to its end would then replay what was just watched.
                        if (targetTime > currentTime) {
                            return { action: 'skip', blockIndex: index, targetTime };
                        }
                    }
                }
            }
        }
    }

    return { action: 'none' };
}

/**
 * Mutable fired-block state used when playback seeks backward.
 */
export interface ResetFiredInput {
    /**
     * Media time in seconds at the current `timeupdate`.
     */
    currentTime: number;

    /**
     * Media time in seconds at the previous `timeupdate`.
     */
    prevTime: number;

    /**
     * Detected promo blocks for the current video.
     */
    blocks: readonly PromoBlock[];

    /**
     * Rounded `startSec` keys for blocks that already fired; mutated in place.
     */
    firedStartKeys: Set<number>;
}

/**
 * Clears fired indices for blocks whose `startSec` is now ahead of
 * `currentTime` after a backward seek, so they can fire again on replay
 * (FR-004).
 *
 * @param input - Current playback state and fired set to mutate
 */
export function resetFiredIndicesOnBackwardSeek(input: ResetFiredInput): void {
    const {

        currentTime,
        prevTime,
        blocks,
        firedStartKeys,
    } = input;
    if (currentTime >= prevTime || firedStartKeys.size === 0) {
        return;
    }
    for (const key of [...firedStartKeys]) {
        const block = blocks.find(
            (b) => promoBlockStartKey(b.startSec) === key,
        );
        if (block !== undefined && block.startSec > currentTime) {
            firedStartKeys.delete(key);
        }
    }
}

/**
 * Stable reasons why playback reached a promo block without a skip; used
 * only for diagnostics, never for control flow.
 */
export const PROMO_SKIP_SUPPRESSION_REASON = {
    AlreadyFired: 'already-fired',
    NotCrossed: 'not-crossed',
    SeekGuard: 'seek-guard',
    AlreadyPassed: 'already-passed',
    Seeking: 'seeking',
    NoDuration: 'no-duration',
} as const;

/**
 * Suppression reason literal union.
 */
export type PromoSkipSuppressionReason = (typeof PROMO_SKIP_SUPPRESSION_REASON)[
    keyof typeof PROMO_SKIP_SUPPRESSION_REASON
];

/**
 * Block index plus the reason it did not fire on this time update.
 */
export interface PromoSkipSuppression {
    /**
     * Index of the block into `PromoBlocksSkipInput.blocks`.
     */
    blockIndex: number;

    /**
     * Why the block did not fire on this time update.
     */
    reason: PromoSkipSuppressionReason;
}

/**
 * Explains a missed skip for the first block whose start was crossed or whose
 * span contains `currentTime`; returns `null` when no block is involved (so
 * the playback hook stays silent on ordinary ticks) or when
 * {@link evaluatePromoBlocksSkip} would have skipped.
 *
 * @param input - Same playback state handed to `evaluatePromoBlocksSkip`.
 *
 * @returns Suppression for the first relevant block, or `null`.
 */
export function explainSuppressedPromoSkip(
    input: PromoBlocksSkipInput,
): PromoSkipSuppression | null {
    const {
        prevTime,
        currentTime,
        duration,
        isSeeking,
        firedStartKeys,
        blocks,
    } = input;
    const hasDuration = Number.isFinite(duration) && duration > 0;
    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        if (block !== undefined) {
            const start = block.startSec;
            const end = computePromoBlockTargetTime(
                block,
                hasDuration ? duration : Number.POSITIVE_INFINITY,
            );
            const crossed = prevTime < start && currentTime >= start;
            const inside = currentTime >= start && currentTime < end;
            if (crossed || inside) {
                if (!hasDuration) {
                    return {
                        blockIndex: index,
                        reason: PROMO_SKIP_SUPPRESSION_REASON.NoDuration,
                    };
                }
                if (isSeeking) {
                    return {
                        blockIndex: index,
                        reason: PROMO_SKIP_SUPPRESSION_REASON.Seeking,
                    };
                }
                if (firedStartKeys.has(promoBlockStartKey(start))) {
                    return {
                        blockIndex: index,
                        reason: PROMO_SKIP_SUPPRESSION_REASON.AlreadyFired,
                    };
                }
                if (!crossed) {
                    return {
                        blockIndex: index,
                        reason: PROMO_SKIP_SUPPRESSION_REASON.NotCrossed,
                    };
                }
                if (currentTime - prevTime > MAX_PLAYBACK_DELTA_SEC) {
                    return {
                        blockIndex: index,
                        reason: PROMO_SKIP_SUPPRESSION_REASON.SeekGuard,
                    };
                }
                if (end <= currentTime) {
                    return {
                        blockIndex: index,
                        reason: PROMO_SKIP_SUPPRESSION_REASON.AlreadyPassed,
                    };
                }
                return null;
            }
        }
    }
    return null;
}
