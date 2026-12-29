/**
 * @file Merges parsed caption segments into a single bounded transcript
 * string for the LLM prompt.
 */

import type { CaptionSegment } from '@topskip/common/caption-types';

/**
 * Merges caption segments into one deterministic transcript string for the LLM
 * user message (chronological, bounded).
 *
 * The bound counts caption text the way the server's transcript limit does
 * (Unicode scalar values after NFC, without the `[sec]` prefixes), so one limit means
 * the same video length on both analysis routes. Only whole lines are kept: a
 * cut line would reach the model as a caption that ends mid-word.
 *
 * @param segments - Caption rows from YouTube transcript
 * @param maxTextCharacters - Maximum caption text characters to keep
 *
 * @returns Merged transcript and whether trailing captions were dropped
 */
export function mergeCaptionSegmentsToTranscript(
    segments: CaptionSegment[],
    maxTextCharacters: number,
): { text: string; truncated: boolean } {
    const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);
    const lines: string[] = [];
    let textCharacters = 0;
    let truncated = false;
    for (const segment of sorted) {
        const text = segment.text.normalize('NFC').trim();
        textCharacters += Array.from(text).length;
        if (textCharacters > maxTextCharacters) {
            truncated = true;
            break;
        }
        lines.push(`[${segment.startSec}] ${text}`);
    }
    return { text: lines.join('\n'), truncated };
}
