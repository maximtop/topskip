import { describe, expect, it } from 'vitest';

import { resolvePromoBlockEnd } from '@topskip/common/promo-block';

describe('resolvePromoBlockEnd', () => {
    it.each([undefined, 100, 99])('marks end %s at or before the start as implied', (endSec) => {
        expect(resolvePromoBlockEnd({ startSec: 100, endSec })).toEqual({
            endSec: 130,
            approximate: true,
        });
    });

    it('keeps an explicit end exact even when it matches the default length', () => {
        expect(resolvePromoBlockEnd({ startSec: 100, endSec: 130 })).toEqual({
            endSec: 130,
            approximate: false,
        });
    });
});
