import { describe, expect, it } from 'vitest';

import { BACKEND_ANALYSIS_FAILURE_REASON } from '@topskip/backend/analysis/promo-analysis-types';
import { normalizeBackendPromoBlocks } from '@topskip/backend/analysis/promo-block-normalization';

describe('backend promo block normalization', () => {
    it('sorts and merges valid blocks inside known duration', () => {
        const normalized = normalizeBackendPromoBlocks({
            promoBlocks: [
                { startSec: 18, endSec: 24, confidence: 'medium' },
                { startSec: 4, endSec: 10, confidence: 'high' },
                { startSec: 9, endSec: 20, confidence: 'low' },
            ],
            durationSec: 120,
            transcriptStartSec: 0,
        });

        expect(normalized).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 4, endSec: 24, confidence: 'high' }],
        });
    });

    it('bounds an open-ended tail block at the known video duration', () => {
        const normalized = normalizeBackendPromoBlocks({
            promoBlocks: [
                { startSec: 79.28, endSec: 307.4, confidence: 'high' },
                { startSec: 644.4, endSec: 672.36, confidence: 'high' },
                { startSec: 1753.56, confidence: 'high' },
            ],
            durationSec: 1766.28,
            transcriptStartSec: 0,
        });

        expect(normalized).toEqual({
            ok: true,
            promoBlocks: [
                { startSec: 79.28, endSec: 307.4, confidence: 'high' },
                { startSec: 644.4, endSec: 672.36, confidence: 'high' },
                {
                    startSec: 1753.56,
                    endSec: 1766.28,
                    confidence: 'high',
                },
            ],
        });
    });

    it('preserves an open-ended block whose implied end is in range', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 60, confidence: 'medium' }],
                durationSec: 120,
                transcriptStartSec: 0,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 60, confidence: 'medium' }],
        });
    });

    it('clamps an explicit tail end to the duration and keeps earlier blocks', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [
                    { startSec: 4, endSec: 24, confidence: 'high' },
                    { startSec: 100, endSec: 130, confidence: 'medium' },
                ],
                durationSec: 120,
                transcriptStartSec: 0,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [
                { startSec: 4, endSec: 24, confidence: 'high' },
                { startSec: 100, endSec: 120, confidence: 'medium' },
            ],
        });
    });

    it('merges an overshooting block into an overlapping one', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [
                    { startSec: 90, endSec: 110 },
                    { startSec: 100, endSec: 130 },
                ],
                durationSec: 120,
                transcriptStartSec: 0,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 90, endSec: 120 }],
        });
    });

    it('keeps the exact duration when clamping a block with under a second left', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 119.9, endSec: 130 }],
                durationSec: 120.125,
                transcriptStartSec: 0,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 119.9, endSec: 120.125 }],
        });
    });

    it('leaves a block open when its implied end is exactly the duration', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 90 }],
                durationSec: 120,
                transcriptStartSec: 0,
            }),
        ).toStrictEqual({ ok: true, promoBlocks: [{ startSec: 90 }] });
    });

    it.each([
        {
            promoBlocks: [{ startSec: 1, endSec: 55 }],
            label: 'clamped block from the first caption',
        },
        {
            promoBlocks: [{ startSec: 1, endSec: 40 }],
            label: 'exact span of the captions',
        },
        {
            promoBlocks: [
                { startSec: 1, endSec: 99_999 },
                { startSec: 20, endSec: 25 },
            ],
            label: 'clamped block around another one',
        },
    ])(
        'rejects a block over the whole transcript when captions start late: $label',
        ({ promoBlocks }) => {
            expect(
                normalizeBackendPromoBlocks({
                    promoBlocks: [...promoBlocks],
                    durationSec: 40,
                    transcriptStartSec: 1,
                }),
            ).toMatchObject({
                ok: false,
                failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
            });
        },
    );

    it('rejects every block when the duration is zero', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 0, endSec: 10 }],
                durationSec: 0,
                transcriptStartSec: 0,
            }),
        ).toMatchObject({
            ok: false,
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
        });
    });

    it.each([
        {
            promoBlocks: [{ startSec: 130, endSec: 140 }],
            label: 'out-of-bounds start',
        },
        {
            promoBlocks: [{ startSec: 120, endSec: 130 }],
            label: 'explicit start at duration',
        },
        {
            promoBlocks: [
                { startSec: 10, endSec: 25 },
                { startSec: 130, endSec: 140 },
            ],
            label: 'out-of-bounds start next to a valid block',
        },
        {
            promoBlocks: [{ startSec: 120 }],
            label: 'open-ended start at duration',
        },
        {
            promoBlocks: [{ startSec: 0, endSec: 130 }],
            label: 'full-video degenerate after clamping',
        },
        {
            promoBlocks: [
                { startSec: 0, endSec: 80 },
                { startSec: 70, endSec: 130 },
            ],
            label: 'full-video degenerate after clamping and merging',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: Number.POSITIVE_INFINITY }],
            label: 'infinite end',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: Number.NaN }],
            label: 'non-numeric end',
        },
        {
            promoBlocks: [{ startSec: 0, endSec: 120 }],
            label: 'full-video degenerate',
        },
        {
            promoBlocks: [{ startSec: -1, endSec: 10 }],
            label: 'negative start',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: 10 }],
            label: 'zero-length block (endSec equals startSec)',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: 5 }],
            label: 'inverted block (endSec before startSec)',
        },
    ])('rejects unsafe blocks: $label', ({ promoBlocks }) => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [...promoBlocks],
                durationSec: 120,
                transcriptStartSec: 0,
            }),
        ).toMatchObject({
            ok: false,
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
        });
    });

    it('passes through an in-bounds block unchanged when duration is unknown', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 4, endSec: 24, confidence: 'high' }],
                durationSec: undefined,
                transcriptStartSec: 0,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 4, endSec: 24, confidence: 'high' }],
        });
    });

    it('does not reject a full-video-degenerate block when duration is unknown', () => {
        // isSafeBlock's upper-bound and full-video-degenerate checks only
        // apply when durationSec is known; with no duration, a block report
        // spanning from 0 to an arbitrarily large endSec is accepted as-is.
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 0, endSec: 999_999 }],
                durationSec: undefined,
                transcriptStartSec: 0,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 0, endSec: 999_999 }],
        });
    });

    it.each([
        {
            promoBlocks: [{ startSec: -1, endSec: 10 }],
            label: 'negative start',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: 5 }],
            label: 'inverted block',
        },
        {
            // At this magnitude the implied end equals the start.
            promoBlocks: [{ startSec: 1e18 }],
            label: 'open-ended block too far out to have a length',
        },
    ])(
        'still rejects unsafe blocks when duration is unknown: $label',
        ({ promoBlocks }) => {
            expect(
                normalizeBackendPromoBlocks({
                    promoBlocks: [...promoBlocks],
                    durationSec: undefined,
                    transcriptStartSec: 0,
                }),
            ).toMatchObject({
                ok: false,
                failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
            });
        },
    );
});
