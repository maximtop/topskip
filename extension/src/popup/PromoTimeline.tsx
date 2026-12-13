/**
 * @file Accessible timeline for sponsor segments and live playback.
 */

import { MIN_PROMO_BLOCK_WIDTH_SEC } from '@/popup/constants';
import {
    POPUP_TRACK_MODE,
    type PopupTrack,
} from '@/popup/popup-view-model';
import { PERCENT_SCALE } from '@/shared/constants';
import { translator } from '@/shared/i18n/translator';
import { formatSecondsAsTimecode } from '@/shared/promo-range-format';

import type { ReactElement } from 'react';

/**
 * Converts seconds to a CSS percentage of the video length.
 *
 * @param sec - Time in seconds.
 * @param durationSec - Video duration in seconds.
 *
 * @returns Percentage string clamped to the track.
 */
function toPercent(sec: number, durationSec: number): string {
    const ratio = Math.min(Math.max(sec / durationSec, 0), 1);
    return `${(ratio * PERCENT_SCALE).toFixed(2)}%`;
}

/**
 * Screen-reader summary of the track: where playback is and how long the
 * video runs, since the drawing itself is decorative.
 *
 * @param track - Track geometry from the view model.
 *
 * @returns Localized description, or `null` without a duration.
 */
function describeTrack(track: PopupTrack): string | null {
    if (track.durationSec === null) {
        return null;
    }
    const duration = formatSecondsAsTimecode(track.durationSec);
    if (track.positionSec === null) {
        return translator.getMessage('popup_timeline_duration_aria', {
            duration,
        });
    }
    return translator.getMessage('popup_timeline_position_aria', {
        position: formatSecondsAsTimecode(track.positionSec),
        duration,
    });
}

/**
 * Video timeline: the real duration, sponsor segment marks and a playhead
 * that follows the player. A sweep stands in for marks while analysis runs.
 *
 * @param props - Track geometry from the view model.
 * @param props.track - Geometry for the current watch video.
 *
 * @returns Timeline element.
 */
export function PromoTimeline(props: { track: PopupTrack }): ReactElement {
    const { track } = props;
    const { durationSec } = track;
    const showMarks = durationSec !== null && track.mode !== POPUP_TRACK_MODE.Scan;
    const description = describeTrack(track);

    return (
        <div className="ts-scrub" data-testid="popup-promo-timeline">
            <div
                className="ts-track"
                role={description === null ? undefined : 'img'}
                aria-label={description ?? undefined}
                aria-hidden={description === null ? true : undefined}
            >
                {track.mode === POPUP_TRACK_MODE.Scan ? (
                    <span className="ts-sweep" aria-hidden="true" />
                ) : null}
                {showMarks
                    ? track.segments.map((segment, index) => {
                        const span = Math.min(
                            Math.max(
                                segment.endSec - segment.startSec,
                                MIN_PROMO_BLOCK_WIDTH_SEC,
                            ),
                            durationSec - Math.min(segment.startSec, durationSec),
                        );
                        return (
                            <span
                                key={`${segment.startSec}-${index}`}
                                className="ts-mark"
                                data-testid="popup-timeline-segment"
                                style={{
                                    left: toPercent(segment.startSec, durationSec),
                                    width: toPercent(span, durationSec),
                                }}
                            />
                        );
                    })
                    : null}
                {durationSec !== null && track.positionSec !== null ? (
                    <span
                        className="ts-playhead"
                        data-testid="popup-timeline-playhead"
                        style={{ left: toPercent(track.positionSec, durationSec) }}
                    />
                ) : null}
            </div>
            {durationSec === null ? null : (
                <div className="ts-time-row" aria-hidden="true">
                    <span>
                        {track.positionSec === null ? null : formatSecondsAsTimecode(track.positionSec)}
                    </span>
                    <span data-testid="popup-timeline-duration">
                        {formatSecondsAsTimecode(durationSec)}
                    </span>
                </div>
            )}
        </div>
    );
}
