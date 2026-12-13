/**
 * @file Consistent video timecodes for the timeline and segment list.
 */

import { SECONDS_PER_HOUR, SECONDS_PER_MINUTE } from '@/shared/constants';

/**
 * Formats seconds as `m:ss` or `h:mm:ss` for popup display.
 *
 * @param sec - Time in seconds (non-negative)
 *
 * @returns Compact timecode string
 */
export function formatSecondsAsTimecode(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) {
        return '?';
    }
    const total = Math.floor(sec);
    const h = Math.floor(total / SECONDS_PER_HOUR);
    const m = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
    const s = total % SECONDS_PER_MINUTE;
    if (h > 0) {
        return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
}
