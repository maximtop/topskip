import { describe, expect, it } from 'vitest';

import { formatSectionHash, parseOptionsSectionHash } from '@/shared/options-section';

it('round trips a popup destination', () => {
    expect(parseOptionsSectionHash(formatSectionHash('diagnostics'))).toBe('diagnostics');
});

describe('parseOptionsSectionHash', () => {
    it('resolves known section hashes and rejects everything else', () => {
        expect(parseOptionsSectionHash('#analysis')).toBe('analysis');
        expect(parseOptionsSectionHash('#appearance')).toBe('appearance');
        expect(parseOptionsSectionHash('#diagnostics')).toBe('diagnostics');
        expect(parseOptionsSectionHash('#about')).toBe('about');
        expect(parseOptionsSectionHash('diagnostics')).toBe('diagnostics');
        expect(parseOptionsSectionHash('#nope')).toBeNull();
        expect(parseOptionsSectionHash('#shortcuts')).toBeNull();
        expect(parseOptionsSectionHash('')).toBeNull();
        expect(parseOptionsSectionHash('#')).toBeNull();
    });

    it('keeps the old General deep link working', () => {
        expect(parseOptionsSectionHash('#general')).toBe('analysis');
    });
});
