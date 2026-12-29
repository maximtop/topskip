/**
 * @file Merges parsed caption segments into a single bounded transcript
 * string for the LLM prompt.
 */

import type { CaptionSegment } from '@topskip/common/caption-types';

/**
 * A merged transcript and, when the limit cut it, what was left out.
 */
export type MergedTranscript = | { text: string; truncated: false }
    | {
        text: string;
        truncated: true;

        /**
         * Start of the first dropped caption, in seconds.
         */
        droppedStartSec: number;

        /**
         * Start of the last dropped caption, in seconds.
         */
        droppedEndSec: number;

        /**
         * Share of all caption text that was kept (0–1).
         */
        keptTextFraction: number;
    };

/**
 * Merges caption segments into one deterministic transcript string for the LLM
 * user message (chronological, bounded).
 *
 * The bound counts caption text the way the server's transcript limit does
 * (Unicode scalar values after NFC, without the `[sec]` prefixes), so one limit
 * means the same video length on both analysis routes. Only whole lines are
 * kept: a cut line would reach the model as a caption that ends mid-word.
 *
 * @param segments - Caption rows from YouTube transcript
 * @param maxTextCharacters - Maximum caption text characters to keep
 *
 * @returns Merged transcript and, if captions were dropped, which part
 */
export function mergeCaptionSegmentsToTranscript(
    segments: CaptionSegment[],
    maxTextCharacters: number,
): MergedTranscript {
    const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);
    const lines: string[] = [];
    let keptCharacters = 0;
    let totalCharacters = 0;
    let firstDropped: CaptionSegment | undefined;
    for (const segment of sorted) {
        const text = segment.text.normalize('NFC').trim();
        totalCharacters += Array.from(text).length;
        if (firstDropped === undefined) {
            if (totalCharacters > maxTextCharacters) {
                firstDropped = segment;
            } else {
                keptCharacters = totalCharacters;
                lines.push(`[${segment.startSec}] ${text}`);
            }
        }
    }
    if (firstDropped === undefined) {
        return { text: lines.join('\n'), truncated: false };
    }
    return {
        text: lines.join('\n'),
        truncated: true,
        droppedStartSec: firstDropped.startSec,
        // A dropped caption exists, so the last one does.
        droppedEndSec: sorted.at(-1)!.startSec,
        keptTextFraction: keptCharacters / totalCharacters,
    };
}
