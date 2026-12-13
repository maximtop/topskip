/**
 * @file Derive localized toolbar content from preferences, detection and playback.
 */

import { resolvePromoBlockEnd } from '@topskip/common/promo-block';
import {
    PROMO_DETECTION_STATUS,
    type PromoBlock,
} from '@topskip/common/promo-types';

import { PROVIDER_AVAILABILITY } from '@/shared/chrome-prompt-api';
import { ANALYSIS_MODE, type AnalysisMode } from '@/shared/constants';
import { translator } from '@/shared/i18n/translator';
import {
    CAPTION_CAPTURE_FAILURE_REASON,
    CONNECTION_STATUS,
    PROMO_DETECTION_SOURCE,
    SERVER_ANALYSIS_PHASE,
    type ConnectionStatus,
    type PlaybackPositionResponse,
    type PromoDetectionStatePayload,
    type ProviderAvailabilityMessage,
    type ServerAnalysisFailureContext,
} from '@/shared/messages';
import { formatSecondsAsTimecode } from '@/shared/promo-range-format';
import {
    PROVIDER_HOST_ACCESS_STATUS,
    type ProviderHostAccessStatus,
} from '@/shared/provider-host-permissions';
import { PROVIDER_ID } from '@/shared/providers';
import {
    SERVER_FAILURE_CATEGORY,
    SERVER_FAILURE_REPORT_ACTION,
    classifyServerFailure,
    getServerFailureReportAction,
    type ServerFailureCategory,
} from '@/shared/server-analysis-failure';

/**
 * Every screen the popup can show. Each id maps to one copy and layout entry
 * in {@link POPUP_STATE_LAYOUT}, so new states change data, not branches.
 */
export const POPUP_STATE = {
    Loading: 'loading',
    StatusUnavailable: 'status-unavailable',
    Paused: 'paused',
    NoVideo: 'no-video',
    Capturing: 'capturing',
    Analyzing: 'analyzing',
    Found: 'found',
    NoSegments: 'no-segments',
    CaptureError: 'capture-error',
    Interrupted: 'interrupted',
    ServerError: 'server-error',
    ServerBusy: 'server-busy',
    UpdateRequired: 'update-required',
    VideoUnsupported: 'video-unsupported',
    ByokKeyMissing: 'byok-key-missing',
    ByokAccessMissing: 'byok-access-missing',
    ByokSetup: 'byok-setup',
    ChromeDownloadRequired: 'chrome-download-required',
    ChromeDownloading: 'chrome-downloading',
    ChromeUnavailable: 'chrome-unavailable',
    AnalysisFailed: 'analysis-failed',
    AnalysisUnavailable: 'analysis-unavailable',
} as const;

/**
 * Popup screen id.
 */
export type PopupState = (typeof POPUP_STATE)[keyof typeof POPUP_STATE];

/**
 * The scanning sweep hides marks during analysis. A static track shows
 * any known marks even when skipping is paused.
 */
export const POPUP_TRACK_MODE = {
    Scan: 'scan',
    Static: 'static',
} as const;

/**
 * Track drawing mode.
 */
export type PopupTrackMode = (typeof POPUP_TRACK_MODE)[keyof typeof POPUP_TRACK_MODE];

/**
 * User actions the popup can offer under the status line.
 */
export const POPUP_ACTION = {
    Reload: 'reload',
    Retry: 'retry',
    Settings: 'settings',
    Report: 'report',
} as const;

/**
 * Popup action id.
 */
export type PopupActionKind = (typeof POPUP_ACTION)[keyof typeof POPUP_ACTION];

/**
 * One action link with its localized label.
 */
export interface PopupAction {
    /**
     * Operation to dispatch on activation.
     */
    kind: PopupActionKind;

    /**
     * Localized action text.
     */
    label: string;
}

/**
 * One sponsor segment placed on the track, in seconds.
 */
export interface PopupTrackSegment {
    /**
     * Inclusive start on the video clock.
     */
    startSec: number;

    /**
     * End used for both the mark and the duration label.
     */
    endSec: number;

    /**
     * A duration limit does not turn an estimated end into a detected one.
     */
    approximate: boolean;
}

/**
 * Track geometry: segment marks, the real duration and the playhead.
 * `durationSec` is `null` until YouTube or the analysis reports one, and the
 * playhead is `null` while the player position is unknown.
 */
export interface PopupTrack {
    /**
     * Rendering style for the current detection phase.
     */
    mode: PopupTrackMode;

    /**
     * Best available video length in seconds.
     */
    durationSec: number | null;

    /**
     * Playhead time for this video, when known.
     */
    positionSec: number | null;

    /**
     * Marks in chronological order.
     */
    segments: PopupTrackSegment[];
}

/**
 * One row of the sponsor segment list.
 */
export interface PopupSegmentRow {
    /**
     * Row identity across playback updates.
     */
    key: string;

    /**
     * Localized segment number.
     */
    title: string;

    /**
     * Start and end timecodes for the list.
     */
    rangeLabel: string;

    /**
     * Localized length of this segment.
     */
    durationLabel: string;
}

/**
 * Fully resolved popup content consumed by the React tree.
 */
export interface PopupViewModel {
    /**
     * Screen selected by the status rules.
     */
    state: PopupState;

    /**
     * Primary status text.
     */
    headline: string;

    /**
     * Explanation beneath the headline.
     */
    sub: string | null;

    /**
     * Additional guidance such as a partial coverage warning.
     */
    note: string | null;

    /**
     * Warning displayed while retaining a previous result.
     */
    staleNote: string | null;

    /**
     * Timeline geometry when a video is available.
     */
    track: PopupTrack | null;

    /**
     * Rows shown for a successful detection.
     */
    segments: PopupSegmentRow[];

    /**
     * Actions in display order for this screen.
     */
    actions: PopupAction[];

    /**
     * Short analysis route shown in the footer.
     */
    routeLabel: string;

    /**
     * Full route details for the tooltip.
     */
    routeTitle: string;

    /**
     * Accessible name for the logging link when logging is on.
     */
    debugLoggingLabel: string | null;
}

/**
 * Saved-key and host-grant state of the provider behind the active BYOK
 * model; `null` when the model needs no connection.
 */
export interface ActiveConnectionState {
    /**
     * Whether the provider has a saved key.
     */
    status: ConnectionStatus;

    /**
     * Browser grant independent of the saved key.
     */
    hostAccessStatus: ProviderHostAccessStatus;

    /**
     * Host named in the permission prompt.
     */
    hostLabel: string;
}

/**
 * Inputs needed to derive the popup screen. `debugLoggingEnabled` is `null`
 * while the background status is unknown.
 */
export interface PopupViewModelArgs {
    /**
     * Whether the switch reflects a background read.
     */
    prefsLoaded: boolean;

    /**
     * Whether the first detection read has completed.
     */
    detectionLoaded: boolean;

    /**
     * User preference controlling automatic skipping.
     */
    enabled: boolean;

    /**
     * Route selected in settings.
     */
    analysisMode: AnalysisMode;

    /**
     * Latest result for the active tab, if any.
     */
    detectionState: PromoDetectionStatePayload | null;

    /**
     * Failure of the latest preferences read.
     */
    prefsError: string | null;

    /**
     * Failure of the latest detection read.
     */
    detectionError: string | null;

    /**
     * Whether an earlier result is still displayed after a failed read.
     */
    detectionStale: boolean;

    /**
     * Identifier used for provider-specific setup checks.
     */
    providerId: string;

    /**
     * Provider label shared with settings.
     */
    providerDisplayName: string;

    /**
     * Selected entry included in the route tooltip.
     */
    modelDisplayName: string;

    /**
     * Local availability when using browser analysis.
     */
    chromeModelAvailability: ProviderAvailabilityMessage | null;

    /**
     * Key and access state for the selected remote provider.
     */
    activeConnection: ActiveConnectionState | null;

    /**
     * Last known logging switch value, or null before the first reply.
     */
    debugLoggingEnabled: boolean | null;

    /**
     * Current tab clock and video identity, if available.
     */
    playback: PlaybackPositionResponse | null;
}

/**
 * Static copy and layout for one popup state. Keys stay literal so the
 * unused-locale check can see them.
 */
interface PopupStateLayout {
    /**
     * Catalog key for the main status.
     */
    headlineKey: string;

    /**
     * Catalog key for the explanation.
     */
    subKey: string | null;

    /**
     * Optional guidance for this screen.
     */
    noteKey: string | null;

    /**
     * Drawing mode, or null for screens without a timeline.
     */
    track: PopupTrackMode | null;

    /**
     * Operations offered in display order.
     */
    actions: PopupActionKind[];
}

const POPUP_STATE_LAYOUT: Record<PopupState, PopupStateLayout> = {
    [POPUP_STATE.Loading]: {
        headlineKey: 'popup_loading_title',
        subKey: null,
        noteKey: null,
        track: null,
        actions: [],
    },
    [POPUP_STATE.StatusUnavailable]: {
        headlineKey: 'popup_status_unavailable_title',
        subKey: 'popup_status_unavailable_description',
        noteKey: null,
        track: null,
        actions: [],
    },
    [POPUP_STATE.Paused]: {
        headlineKey: 'popup_paused_title',
        subKey: 'popup_paused_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [],
    },
    [POPUP_STATE.NoVideo]: {
        headlineKey: 'popup_no_video_title',
        subKey: 'popup_no_video_sub',
        noteKey: null,
        track: null,
        actions: [],
    },
    [POPUP_STATE.Capturing]: {
        headlineKey: 'popup_capturing_title',
        subKey: 'popup_capturing_sub',
        noteKey: 'popup_capturing_note',
        track: POPUP_TRACK_MODE.Scan,
        actions: [],
    },
    [POPUP_STATE.Analyzing]: {
        headlineKey: 'popup_analyzing_title',
        subKey: 'popup_analyzing_sub',
        noteKey: 'popup_analyzing_note',
        track: POPUP_TRACK_MODE.Scan,
        actions: [],
    },
    [POPUP_STATE.Found]: {
        headlineKey: 'popup_found_title',
        subKey: 'popup_found_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [],
    },
    [POPUP_STATE.NoSegments]: {
        headlineKey: 'popup_no_segments_title',
        subKey: 'popup_no_segments_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [],
    },
    [POPUP_STATE.CaptureError]: {
        headlineKey: 'popup_capture_error_title',
        subKey: 'popup_capture_error_sub',
        noteKey: 'popup_capture_error_note',
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Reload, POPUP_ACTION.Report],
    },
    [POPUP_STATE.Interrupted]: {
        headlineKey: 'popup_interrupted_title',
        subKey: 'popup_interrupted_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Reload],
    },
    [POPUP_STATE.ServerError]: {
        headlineKey: 'popup_server_error_title',
        subKey: 'popup_server_error_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Retry, POPUP_ACTION.Report],
    },
    [POPUP_STATE.ServerBusy]: {
        headlineKey: 'popup_server_busy_title',
        subKey: 'popup_server_busy_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Retry],
    },
    [POPUP_STATE.UpdateRequired]: {
        headlineKey: 'popup_update_required_title',
        subKey: 'popup_update_required_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [],
    },
    [POPUP_STATE.VideoUnsupported]: {
        headlineKey: 'popup_video_unsupported_title',
        subKey: 'popup_video_unsupported_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Report],
    },
    [POPUP_STATE.ByokKeyMissing]: {
        headlineKey: 'popup_byok_key_missing_title',
        subKey: 'popup_byok_key_missing_sub',
        noteKey: 'popup_byok_private_note',
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Settings],
    },
    [POPUP_STATE.ByokAccessMissing]: {
        headlineKey: 'popup_byok_access_missing_title',
        subKey: 'popup_byok_access_missing_sub',
        noteKey: 'popup_byok_private_note',
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Settings],
    },
    [POPUP_STATE.ByokSetup]: {
        headlineKey: 'popup_byok_setup_title',
        subKey: 'popup_byok_setup_sub',
        noteKey: 'popup_byok_private_note',
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Settings],
    },
    [POPUP_STATE.ChromeDownloadRequired]: {
        headlineKey: 'popup_chrome_download_title',
        subKey: 'popup_chrome_download_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Settings],
    },
    [POPUP_STATE.ChromeDownloading]: {
        headlineKey: 'popup_chrome_downloading_title',
        subKey: 'popup_chrome_downloading_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Scan,
        actions: [POPUP_ACTION.Settings],
    },
    [POPUP_STATE.ChromeUnavailable]: {
        headlineKey: 'popup_chrome_unavailable_title',
        subKey: 'popup_chrome_unavailable_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Settings],
    },
    [POPUP_STATE.AnalysisFailed]: {
        headlineKey: 'popup_analysis_failed_title',
        subKey: 'popup_analysis_failed_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Retry, POPUP_ACTION.Settings],
    },
    [POPUP_STATE.AnalysisUnavailable]: {
        headlineKey: 'popup_analysis_unavailable_title',
        subKey: 'popup_analysis_unavailable_sub',
        noteKey: null,
        track: POPUP_TRACK_MODE.Static,
        actions: [POPUP_ACTION.Retry],
    },
};

/**
 * Popup states reached from a typed Server failure category.
 */
const SERVER_FAILURE_STATE: Record<ServerFailureCategory, PopupState> = {
    [SERVER_FAILURE_CATEGORY.VideoLimitation]: POPUP_STATE.VideoUnsupported,
    [SERVER_FAILURE_CATEGORY.CaptureFailure]: POPUP_STATE.CaptureError,
    [SERVER_FAILURE_CATEGORY.TemporaryCapacity]: POPUP_STATE.ServerBusy,
    [SERVER_FAILURE_CATEGORY.UpgradeRequired]: POPUP_STATE.UpdateRequired,
    [SERVER_FAILURE_CATEGORY.ExtensionFailure]: POPUP_STATE.Interrupted,
    [SERVER_FAILURE_CATEGORY.ServerFailure]: POPUP_STATE.ServerError,
};

/**
 * Chrome Built-in readiness states that block local analysis.
 */
const CHROME_AVAILABILITY_STATE: Partial<
    Record<ProviderAvailabilityMessage, PopupState>
> = {
    [PROVIDER_AVAILABILITY.DOWNLOADABLE]: POPUP_STATE.ChromeDownloadRequired,
    [PROVIDER_AVAILABILITY.DOWNLOADING]: POPUP_STATE.ChromeDownloading,
    [PROVIDER_AVAILABILITY.UNAVAILABLE]: POPUP_STATE.ChromeUnavailable,
};

/**
 * Classified screen plus the extra copy inputs some states need.
 */
interface PopupClassification {
    /**
     * Screen selected before resolving localized copy.
     */
    state: PopupState;

    /**
     * Optional explanation overriding the layout default.
     */
    subKey?: string;

    /**
     * Substitutions for the localized status.
     */
    params?: Record<string, string>;

    /**
     * Label for a reportable failure, omitted when reporting is unavailable.
     */
    reportLabelKey?: string;
}

/**
 * Whether the snapshot comes from the Server route rather than local BYOK.
 *
 * @param state - Detection snapshot for the active tab.
 *
 * @returns `true` for Server and exact-cache sources.
 */
function isServerSource(state: PromoDetectionStatePayload): boolean {
    return (
        state.source !== undefined
        && state.source !== PROMO_DETECTION_SOURCE.LocalProvider
    );
}

/**
 * The background can retain a result after navigation. Only a matching
 * playback reply confirms that its marks and retry actions still apply.
 *
 * @param args - Detection snapshot and the live player position.
 *
 * @returns Snapshot for the current video, or `null` when it is stale.
 */
function currentDetection(
    args: PopupViewModelArgs,
): PromoDetectionStatePayload | null {
    const state = args.detectionState;
    return state !== null && args.playback?.videoId === state.videoId
        ? state
        : null;
}

/**
 * Setup problems that stop Private BYOK before it can analyze anything.
 * They are shown even without a video so the user can fix them up front.
 *
 * @param args - Current preferences and provider readiness.
 * @param provider - Same localized provider label as in the footer.
 *
 * @returns Setup state, or `null` when BYOK is ready or not selected.
 */
function classifyByokSetup(
    args: PopupViewModelArgs,
    provider: string,
): PopupClassification | null {
    if (args.analysisMode !== ANALYSIS_MODE.Byok) {
        return null;
    }
    if (
        args.providerId === PROVIDER_ID.ChromePromptApi
        && args.chromeModelAvailability !== null
    ) {
        const state = CHROME_AVAILABILITY_STATE[args.chromeModelAvailability];
        return state === undefined ? null : { state };
    }
    const connection = args.activeConnection;
    if (connection === null) {
        return null;
    }
    if (connection.status === CONNECTION_STATUS.Missing) {
        return { state: POPUP_STATE.ByokKeyMissing, params: { provider } };
    }
    if (connection.hostAccessStatus === PROVIDER_HOST_ACCESS_STATUS.Missing) {
        return {
            state: POPUP_STATE.ByokAccessMissing,
            params: { provider, host: connection.hostLabel },
        };
    }
    return null;
}

/**
 * Maps a typed Server failure to its screen and report link.
 *
 * @param failure - Stable failure details for the current server request.
 *
 * @returns Classified failure screen.
 */
function classifyServerFailureState(
    failure: ServerAnalysisFailureContext,
): PopupClassification {
    const category = classifyServerFailure(failure.code);
    const popupState = SERVER_FAILURE_STATE[category];
    const reportAction = getServerFailureReportAction(failure.code);
    const classification: PopupClassification = { state: popupState };
    if (reportAction !== SERVER_FAILURE_REPORT_ACTION.None) {
        classification.reportLabelKey = reportAction === SERVER_FAILURE_REPORT_ACTION.Primary
            ? 'popup_server_report_primary'
            : 'popup_server_report_secondary';
    }
    if (
        popupState === POPUP_STATE.ServerBusy
        && failure.retryAfterSec !== undefined
    ) {
        classification.subKey = 'popup_server_busy_retry_after';
        classification.params = { seconds: String(failure.retryAfterSec) };
    }
    return classification;
}

/**
 * Maps a detection snapshot for the current video to a popup screen.
 *
 * @param args - Popup inputs (used for setup fallbacks).
 * @param state - Snapshot for the current video.
 *
 * @returns Classified screen.
 *
 * @throws {Error} When a new detection status has no corresponding screen.
 */
function classifyDetection(
    args: PopupViewModelArgs,
    state: PromoDetectionStatePayload,
): PopupClassification {
    const fromServer = isServerSource(state);
    if (fromServer && state.serverFailure !== undefined) {
        return classifyServerFailureState(state.serverFailure);
    }
    if (state.source === PROMO_DETECTION_SOURCE.LocalProvider && state.captureFailureReason !== undefined) {
        return state.captureFailureReason === CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable
            ? { state: POPUP_STATE.VideoUnsupported, subKey: 'popup_no_captions_sub' }
            : { state: POPUP_STATE.CaptureError };
    }
    switch (state.status) {
        case PROMO_DETECTION_STATUS.Analyzing:
            return {
                state:
                    state.serverAnalysisPhase
                    === SERVER_ANALYSIS_PHASE.CaptionAcquisition
                        ? POPUP_STATE.Capturing
                        : POPUP_STATE.Analyzing,
            };
        case PROMO_DETECTION_STATUS.Detected:
            return {
                state:
                    (state.promoBlocks?.length ?? 0) > 0
                        ? POPUP_STATE.Found
                        : POPUP_STATE.NoSegments,
            };
        case PROMO_DETECTION_STATUS.NoPromo:
            return { state: POPUP_STATE.NoSegments };
        case PROMO_DETECTION_STATUS.Error:
            return {
                state: fromServer
                    ? POPUP_STATE.ServerError
                    : POPUP_STATE.AnalysisFailed,
            };
        case PROMO_DETECTION_STATUS.Unavailable:
            return {
                state: fromServer
                    ? POPUP_STATE.ServerError
                    : POPUP_STATE.AnalysisUnavailable,
            };
        case PROMO_DETECTION_STATUS.NotConfigured:
            return args.analysisMode === ANALYSIS_MODE.Byok
                ? { state: POPUP_STATE.ByokSetup }
                : { state: POPUP_STATE.AnalysisUnavailable };
        default:
            throw new Error('Unhandled detection status.');
    }
}

/**
 * Chooses the popup screen. Order matters: an unreadable status beats
 * everything, then loading, the paused switch, BYOK setup blockers (unless a
 * result for this video already exists), and finally the analysis result.
 *
 * @param args - Current preferences, readiness and detection state.
 * @param detection - Snapshot for the current video, if any.
 * @param routeLabel - Footer label for provider-specific guidance.
 *
 * @returns Classified screen.
 */
function classifyPopupState(
    args: PopupViewModelArgs,
    detection: PromoDetectionStatePayload | null,
    routeLabel: string,
): PopupClassification {
    if (args.prefsError !== null || args.detectionError !== null) {
        return { state: POPUP_STATE.StatusUnavailable };
    }
    if (!args.prefsLoaded || !args.detectionLoaded) {
        return { state: POPUP_STATE.Loading };
    }
    if (!args.enabled) {
        return { state: POPUP_STATE.Paused };
    }
    const byokSetup = classifyByokSetup(args, routeLabel);
    const setupBlocksResult = detection === null
        || detection.status === PROMO_DETECTION_STATUS.NotConfigured;
    if (byokSetup !== null && setupBlocksResult) {
        return byokSetup;
    }
    if (detection !== null) {
        return classifyDetection(args, detection);
    }
    // A watch page without a snapshot yet is still starting its capture.
    const watchVideoId = args.playback?.videoId ?? null;
    return {
        state:
            watchVideoId === null ? POPUP_STATE.NoVideo : POPUP_STATE.Capturing,
    };
}

/**
 * Sorts marks and floors negative starts at zero. Only buildTrack knows
 * the duration needed to limit the far end of each interval.
 *
 * @param blocks - Promo blocks for the current video.
 *
 * @returns Track segments in seconds.
 */
function toTrackSegments(blocks: readonly PromoBlock[]): PopupTrackSegment[] {
    return blocks
        .map((block) => ({
            startSec: Math.max(0, block.startSec),
            ...resolvePromoBlockEnd(block),
        }))
        .sort((a, b) => a.startSec - b.startSec);
}

/**
 * Total sponsor time with overlaps counted once, so the summary never
 * claims more time than the video actually spends in sponsor segments.
 *
 * @param segments - Sorted track segments.
 *
 * @returns Seconds covered by at least one segment.
 */
export function getTotalSegmentSeconds(
    segments: readonly PopupTrackSegment[],
): number {
    let total = 0;
    let coveredUntil = 0;
    for (const segment of segments) {
        const start = Math.max(segment.startSec, coveredUntil);
        if (segment.endSec > start) {
            total += segment.endSec - start;
        }
        coveredUntil = Math.max(coveredUntil, segment.endSec);
    }
    return total;
}

/**
 * Resolves the video duration: the analysis value first (it scaled the
 * blocks), then the live player value.
 *
 * @param detection - Snapshot for the current video.
 * @param playback - Live player snapshot for the same tab.
 *
 * @returns Duration in seconds, or `null` when neither source knows it.
 */
function resolveDurationSec(
    detection: PromoDetectionStatePayload | null,
    playback: PlaybackPositionResponse | null,
): number | null {
    const fromAnalysis = detection?.durationSec;
    const analysisKnowsDuration = fromAnalysis !== undefined
        && Number.isFinite(fromAnalysis)
        && fromAnalysis > 0;
    if (analysisKnowsDuration) {
        return fromAnalysis;
    }
    const fromPlayer = playback?.durationSec ?? null;
    return fromPlayer !== null && fromPlayer > 0 ? fromPlayer : null;
}

/**
 * Builds the track for screens that have a video to draw.
 *
 * @param mode - Drawing mode from the state layout.
 * @param detection - Snapshot for the current video.
 * @param playback - Live player snapshot.
 *
 * @returns Track geometry, or `null` when no video is known.
 */
function buildTrack(
    mode: PopupTrackMode,
    detection: PromoDetectionStatePayload | null,
    playback: PlaybackPositionResponse | null,
): PopupTrack | null {
    const videoId = detection?.videoId ?? playback?.videoId ?? null;
    if (videoId === null) {
        return null;
    }
    const playbackMatches = playback !== null && playback.videoId === videoId;
    const durationSec = resolveDurationSec(
        detection,
        playbackMatches ? playback : null,
    );
    const positionSec = playbackMatches ? playback.currentTimeSec : null;
    const blocks = detection?.status === PROMO_DETECTION_STATUS.Detected
        ? detection.promoBlocks ?? []
        : [];
    const segments = toTrackSegments(blocks);
    if (durationSec !== null) {
        for (const segment of segments) {
            segment.startSec = Math.min(segment.startSec, durationSec);
            segment.endSec = Math.min(segment.endSec, durationSec);
        }
    }
    return {
        mode,
        durationSec,
        positionSec:
            positionSec !== null && durationSec !== null
                ? Math.min(positionSec, durationSec)
                : positionSec,
        segments,
    };
}

/**
 * Localized list rows for found segments.
 *
 * @param segments - Sorted track segments.
 *
 * @returns One row per segment.
 */
function buildSegmentRows(
    segments: readonly PopupTrackSegment[],
): PopupSegmentRow[] {
    return segments.map((segment, index) => {
        const marker = segment.approximate ? '~' : '';
        const start = formatSecondsAsTimecode(segment.startSec);
        const end = formatSecondsAsTimecode(segment.endSec);
        const seconds = Math.round(segment.endSec - segment.startSec);
        return {
            key: `${segment.startSec}-${segment.endSec}-${index}`,
            title: translator.getMessage('popup_segment_title', {
                index: String(index + 1),
            }),
            rangeLabel: `${start}–${marker}${end}`,
            durationLabel: translator.getMessage('popup_segment_duration', {
                seconds: `${marker}${seconds}`,
            }),
        };
    });
}

/**
 * Footer route link: the mode name for Server, the provider name settings
 * shows for BYOK, so both pages describe the same choice.
 *
 * @param args - Current preferences and provider metadata.
 *
 * @returns Visible label and a fuller tooltip.
 */
function buildRoute(args: PopupViewModelArgs): { label: string; title: string } {
    if (args.analysisMode !== ANALYSIS_MODE.Byok) {
        const label = translator.getMessage('popup_route_server');
        return { label, title: label };
    }
    const label = args.providerDisplayName.trim()
        || translator.getMessage('popup_route_byok');
    const title = args.modelDisplayName.trim()
        ? `${label} · ${args.modelDisplayName}`
        : label;
    return { label, title };
}

/**
 * Resolves action labels; the report label depends on the failure.
 *
 * @param kinds - Actions from the state layout.
 * @param reportLabelKey - Report label for this failure, if reportable.
 *
 * @returns Actions that can be shown.
 */
function buildActions(
    kinds: readonly PopupActionKind[],
    reportLabelKey: string | undefined,
): PopupAction[] {
    return kinds.flatMap((kind): PopupAction[] => {
        switch (kind) {
            case POPUP_ACTION.Reload:
                return [{
                    kind,
                    label: translator.getMessage('popup_action_reload'),
                }];
            case POPUP_ACTION.Retry:
                return [{
                    kind,
                    label: translator.getMessage('popup_action_retry'),
                }];
            case POPUP_ACTION.Settings:
                return [{
                    kind,
                    label: translator.getMessage('popup_action_settings'),
                }];
            case POPUP_ACTION.Report:
                return reportLabelKey === undefined
                    ? []
                    : [{ kind, label: translator.getMessage(reportLabelKey) }];
            default:
                return [];
        }
    });
}

/**
 * Builds the popup content from extension state, detection results and the
 * live player position.
 *
 * @param args - Current preferences, readiness, detection and playback.
 *
 * @returns The resolved view model.
 */
export function buildPopupViewModel(args: PopupViewModelArgs): PopupViewModel {
    const detection = currentDetection(args);
    const route = buildRoute(args);
    const classification = classifyPopupState(args, detection, route.label);
    const layout = POPUP_STATE_LAYOUT[classification.state];
    const track = layout.track === null
        ? null
        : buildTrack(layout.track, detection, args.playback);
    const segments = classification.state === POPUP_STATE.Found && track !== null
        ? track.segments
        : [];
    const params = {
        ...classification.params,
        total: formatSecondsAsTimecode(getTotalSegmentSeconds(segments)),
    };
    const noSegments = classification.state === POPUP_STATE.NoSegments;
    const partialCoverage = detection?.partialCoverage === true
        && (classification.state === POPUP_STATE.Found || noSegments);
    // The usual empty-result subtitle promises that the whole video was checked.
    const subKey = partialCoverage && noSegments ? null : classification.subKey ?? layout.subKey;
    const noteKey = partialCoverage
        ? 'popup_partial_coverage_note'
        : layout.noteKey;
    const showStale = args.detectionStale
        && args.prefsError === null
        && classification.state !== POPUP_STATE.Loading;

    return {
        state: classification.state,
        headline: segments.length > 0
            // The found headline counts segments, so it needs plural forms.
            ? translator.getPlural(layout.headlineKey, segments.length)
            : translator.getMessage(layout.headlineKey),
        sub: subKey === null ? null : translator.getMessage(subKey, params),
        note: noteKey === null ? null : translator.getMessage(noteKey),
        staleNote: showStale
            ? translator.getMessage('popup_status_stale_activity')
            : null,
        track,
        segments: buildSegmentRows(segments),
        actions: buildActions(layout.actions, classification.reportLabelKey),
        routeLabel: route.label,
        routeTitle: route.title,
        debugLoggingLabel:
            args.debugLoggingEnabled === true
                ? translator.getMessage('popup_debug_logging_on')
                : null,
    };
}
