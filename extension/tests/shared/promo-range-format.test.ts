import { describe, expect, it } from 'vitest';

import {
    formatSecondsAsTimecode,
} from '@/shared/promo-range-format';

describe('formatSecondsAsTimecode', () => {
    it('formats under one hour as m:ss', () => {
        expect(formatSecondsAsTimecode(45)).toBe('0:45');
        expect(formatSecondsAsTimecode(125)).toBe('2:05');
    });

    it('formats one hour or more as h:mm:ss', () => {
        expect(formatSecondsAsTimecode(3600)).toBe('1:00:00');
        expect(formatSecondsAsTimecode(3725)).toBe('1:02:05');
    });
});
