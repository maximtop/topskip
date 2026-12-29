import { describe, expect, it } from 'vitest';

import { mergeCaptionSegmentsToTranscript } from '@/shared/captions/merge-transcript';

import type { CaptionSegment } from '@topskip/common/caption-types';

describe('mergeCaptionSegmentsToTranscript', () => {
    it('returns empty string for empty segments', () => {
        const r = mergeCaptionSegmentsToTranscript([], 10_000);
        expect(r.text).toBe('');
        expect(r.truncated).toBe(false);
    });

    it('sorts by startSec and joins deterministically', () => {
        const segments: CaptionSegment[] = [
            { startSec: 10, durationSec: 1, text: 'B' },
            { startSec: 2, durationSec: 1, text: 'A' },
        ];
        const r = mergeCaptionSegmentsToTranscript(segments, 10_000);
        expect(r.text).toBe('[2] A\n[10] B');
        expect(r.truncated).toBe(false);
    });

    it('keeps a transcript whose caption text is exactly at the limit', () => {
        const segments: CaptionSegment[] = [
            { startSec: 0, durationSec: 1, text: 'hello' },
            { startSec: 1000, durationSec: 1, text: 'world' },
        ];

        // The `[sec]` prefixes and the newline make the merged string longer
        // than the limit; only caption text counts toward it.
        const r = mergeCaptionSegmentsToTranscript(segments, 10);

        expect(r.text).toBe('[0] hello\n[1000] world');
        expect(r.truncated).toBe(false);
    });

    it('drops whole trailing lines once caption text exceeds the limit', () => {
        const segments: CaptionSegment[] = [
            { startSec: 0, durationSec: 1, text: 'hello' },
            { startSec: 5, durationSec: 1, text: 'world' },
            { startSec: 10, durationSec: 1, text: 'again' },
        ];

        const r = mergeCaptionSegmentsToTranscript(segments, 9);

        expect(r.text).toBe('[0] hello');
        expect(r.truncated).toBe(true);
    });

    it('counts an astral character once, as the server limit does', () => {
        const segments: CaptionSegment[] = [
            { startSec: 0, durationSec: 1, text: '😀😀' },
            { startSec: 5, durationSec: 1, text: '😀' },
        ];

        const r = mergeCaptionSegmentsToTranscript(segments, 3);

        expect(r.text).toBe('[0] 😀😀\n[5] 😀');
        expect(r.truncated).toBe(false);
    });

    it('counts a decomposed accent as the server does after NFC', () => {
        const segments: CaptionSegment[] = [
            { startSec: 0, durationSec: 1, text: 'e\u0301' },
            { startSec: 5, durationSec: 1, text: 'e\u0301' },
        ];

        const r = mergeCaptionSegmentsToTranscript(segments, 2);

        expect(r.text).toBe('[0] \u00e9\n[5] \u00e9');
        expect(r.truncated).toBe(false);
    });

    it('returns no text when the first caption alone exceeds the limit', () => {
        const segments: CaptionSegment[] = [
            { startSec: 0, durationSec: 1, text: 'hello' },
        ];

        const r = mergeCaptionSegmentsToTranscript(segments, 4);

        expect(r.text).toBe('');
        expect(r.truncated).toBe(true);
    });
});
