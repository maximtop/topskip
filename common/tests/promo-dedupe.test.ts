import { describe, expect, it } from 'vitest';

import { mergePromoBlocksWithGap, sortAndDedupePromoBlocks } from '@topskip/common/promo-dedupe';

describe('sortAndDedupePromoBlocks', () => {
    it('sorts by startSec', () => {
        const r = sortAndDedupePromoBlocks([
            { startSec: 10, endSec: 12 },
            { startSec: 2, endSec: 4 },
        ]);
        expect(r[0]?.startSec).toBe(2);
        expect(r[1]?.startSec).toBe(10);
    });

    it('merges overlapping blocks', () => {
        const r = sortAndDedupePromoBlocks([
            { startSec: 0, endSec: 5 },
            { startSec: 4, endSec: 8 },
        ]);
        expect(r).toHaveLength(1);
        expect(r[0]?.startSec).toBe(0);
        expect(r[0]?.endSec).toBe(8);
    });

    it('returns an empty array for no blocks', () => {
        expect(sortAndDedupePromoBlocks([])).toEqual([]);
    });

    it('chain-merges three overlapping blocks into one span', () => {
        const r = sortAndDedupePromoBlocks([
            { startSec: 20, endSec: 30 },
            { startSec: 0, endSec: 12 },
            { startSec: 10, endSec: 22 },
        ]);
        expect(r).toEqual([{ startSec: 0, endSec: 30 }]);
    });

    it('does not merge adjacent blocks that only touch at the boundary', () => {
        const r = sortAndDedupePromoBlocks([
            { startSec: 0, endSec: 5 },
            { startSec: 5, endSec: 10 },
        ]);
        expect(r).toEqual([
            { startSec: 0, endSec: 5 },
            { startSec: 5, endSec: 10 },
        ]);
    });

    it('keeps the higher confidence when merging overlapping blocks', () => {
        const r = sortAndDedupePromoBlocks([
            { startSec: 0, endSec: 10, confidence: 'low' },
            { startSec: 5, endSec: 20, confidence: 'high' },
        ]);
        expect(r).toEqual([{ startSec: 0, endSec: 20, confidence: 'high' }]);
    });
});

describe('implied promo ends', () => {
    it('merges overlapping estimates in both passes', () => {
        const blocks = [{ startSec: 10 }, { startSec: 35, endSec: 35 }];
        const merged = [{ startSec: 10, endSec: 65 }];
        expect(sortAndDedupePromoBlocks(blocks)).toEqual(merged);
        expect(mergePromoBlocksWithGap(blocks, 0)).toEqual(merged);
    });

    it('measures the gap from the estimated end', () => {
        const blocks = [{ startSec: 10, endSec: 9 }, { startSec: 42, endSec: 50 }];
        expect(mergePromoBlocksWithGap(blocks, 1)).toEqual(blocks);
        expect(mergePromoBlocksWithGap(blocks, 2)).toEqual([{ startSec: 10, endSec: 50 }]);
    });
});
