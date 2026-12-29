/**
 * @file YouTube watch-page orchestration: binds the `<video>` element,
 * routes fixed-window and server/promo-block skip logic, drives server-mode
 * analysis submission/polling/retry, and reports content lifecycle state.
 */

import * as v from 'valibot';

import {
    DEBUG_LOG_SEEK_KIND,
    DebugLogClient,
    type DebugLogEventIds,
} from '@/content/debug-log-client';
import {
    E2E_HOST,
    getWatchVideoIdFromSearch,
    shouldActivateTopSkip,
} from '@/content/page-guards';
import {
    evaluatePromoBlocksSkip,
    explainSuppressedPromoSkip,
    promoBlockStartKey,
    resetFiredIndicesOnBackwardSeek,
    type PromoBlocksSkipInput,
} from '@/content/promo-skip-logic';
import { ContentServerAnalysisLog } from '@/content/server-analysis-log';
import {
    buildRefreshServerAnalysisStatusMessage,
    buildRequestServerAnalysisMessage,
    shouldUseServerAnalysis,
} from '@/content/server-analysis-request';
import {
    SERVER_ANALYSIS_OPERATION_KIND,
    SERVER_ANALYSIS_RUNTIME_MESSAGE_TIMEOUT_MS,
    ServerAnalysisSession,
    type ServerAnalysisInterruptionReason,
    type ServerAnalysisPendingOperation,
    type ServerAnalysisPollSummary,
    type ServerAnalysisTerminalEvent,
} from '@/content/server-analysis-session';
import { WatchCaptions } from '@/content/watch-captions';
import {
    SKIP_TOAST_BOTTOM_PX,
    SKIP_TOAST_DISPLAY_MS,
    SKIP_TOAST_FADE_MS,
    SKIP_TOAST_ID,
    SKIP_TOAST_Z_INDEX,
    VIDEO_BINDING_POLL_INTERVAL_MS,
    YOUTUBE_AD_OVERLAY_SELECTOR,
    YOUTUBE_PLAYER_SELECTOR,
    YOUTUBE_VIDEO_ELEMENT_SELECTOR,
} from '@/content/youtube-dom';
import browser from '@/shared/browser';
import {
    ANALYSIS_MODE,
    MS_PER_SECOND,
    userPreferencesSchema,
    type AnalysisMode,
    type UserPreferences,
} from '@/shared/constants';
import { DEBUG_LOG_POLL_SUMMARY_EVERY_POLLS } from '@/shared/debug-log-constants';
import {
    DEBUG_LOG_EVENT,
    formatPromoBlockTimings,
    roundLogSeconds,
} from '@/shared/debug-log-events';
import { getExtensionBuildLabel } from '@/shared/extension-build';
import { translator } from '@/shared/i18n/translator';
import {
    CAPTION_CAPTURE_FAILURE_REASON,
    CONTENT_SCRIPT_PROTOCOL_VERSION,
    PROMO_DETECTION_SOURCE,
    pickMessage,
    requestServerAnalysisResponseSchema,
    SERVER_ANALYSIS_INTERRUPTION_REASON,
    SERVER_ANALYSIS_SESSION_EVENT,
    TOPSKIP_MESSAGE,
    type RequestServerAnalysisResponse,
    type ContentRouteStatusResponse,
    type ContentScriptReadyResponse,
    type PlaybackPositionResponse,
    type RetryAnalysisResponse,
    type PromoDetectionSource,
    type ServerAnalysisSessionEventPayload,
    type TopSkipRuntimeMessage,
} from '@/shared/messages';

import type { PromoBlock } from '@topskip/common/promo-types';

/**
 * Stores the teardown callback for each bound `<video>` element.
 * Using a WeakMap avoids patching the DOM element with extension-private
 * properties and allows GC if the element is removed.
 */
const videoCleanup = new WeakMap<HTMLVideoElement, () => void>();

/**
 * A lightweight preferences read should not outlive a suspended MV3 worker.
 */
export const CONTENT_PREFS_REQUEST_TIMEOUT_MS = 2 * MS_PER_SECOND;

/**
 * A short delay avoids a tight wake-up loop while a replacement worker starts.
 */
export const CONTENT_PREFS_RETRY_DELAY_MS = 2 * MS_PER_SECOND;

/**
 * Runtime transport diagnostics are shared by analysis, terminal, and prefs flows.
 */
const CONTENT_RUNTIME_FAILURE_REASON = {
    InvalidResponse: 'invalid-response',
    InvalidAck: 'invalid-ack',
    RuntimeRejected: 'runtime-rejected',
    WatchdogTimeout: 'watchdog-timeout',
} as const;

/**
 * Internal delivery outcomes keep transport state separate from analysis state.
 */
const CONTENT_RUNTIME_OUTCOME_STATUS = {
    Response: 'response',
    Acknowledged: 'acknowledged',
    Failed: 'failed',
    Cancelled: 'cancelled',
} as const;
const SERVER_ANALYSIS_DEADLINE_TIMER_REASON = 'analysis-deadline';
const SERVER_ANALYSIS_FAILED_ACK_LOG_STATUS = 'failed';

/**
 * Polling stops for the old job when the server asks for an exact resubmit.
 */
const SERVER_ANALYSIS_RESUBMIT_POLL_REASON = 'resubmit';

/**
 * Stable capture-owner reasons keep route cleanup diagnostics comparable.
 */
const WATCH_CAPTION_CANCEL_REASON = {
    AnalysisModeChanged: 'analysis-mode-changed',
    Disabled: 'disabled',
    Navigation: 'navigation',
    UserRetry: 'user-retry',
} as const;

/**
 * Why a preferences snapshot arrived; `prefs-received` carries only this fact
 * because enabled/mode values are recorded by the background `prefs-saved`.
 */
const PREFS_RECEIVED_REASON = {
    Bootstrap: 'bootstrap',
    Broadcast: 'broadcast',
} as const;

/**
 * Listener that cleared fired keys, recorded on `fired-reset`.
 */
const FIRED_RESET_REASON = {
    TimeUpdate: 'timeupdate',
    Seeked: 'seeked',
} as const;

/**
 * Bounded tokens for content-lifecycle events.
 */
const CONTENT_LIFECYCLE_TOKEN = {
    Enabled: 'enabled',
    Disabled: 'disabled',
    Bound: 'bound',
    ElementReplaced: 'element-replaced',
    NoRoute: 'none',
} as const;

/**
 * A `timeupdate` gap larger than this did not come from playback (element
 * swap, MSE repositioning) and is worth one coalesced `seek-summary`.
 */
const TIMEUPDATE_JUMP_THRESHOLD_SEC = 2;

/**
 * Reads the discriminant of an opaque runtime message without trusting any
 * other field.
 *
 * @param message - Value delivered by `runtime.onMessage`.
 *
 * @returns The `type` field, or `undefined` for non-objects.
 */
function readRuntimeMessageType(message: unknown): unknown {
    return message !== null && typeof message === 'object'
        ? Reflect.get(message, 'type')
        : undefined;
}

/**
 * Safe retry reasons keep diagnostics free of rejected runtime details.
 */
type ContentPrefsRetryReason = | typeof CONTENT_RUNTIME_FAILURE_REASON.InvalidResponse
    | typeof CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected
    | typeof CONTENT_RUNTIME_FAILURE_REASON.WatchdogTimeout;

/**
 * Runtime outcomes separate an acknowledged response from worker transport loss.
 */
type ServerAnalysisRuntimeOutcome = | {
    status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Response;
    response: unknown;
}
    | {
        status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Failed;
        reason:
              | typeof CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected
              | typeof CONTENT_RUNTIME_FAILURE_REASON.WatchdogTimeout;
    }
    | { status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled };

/**
 * Terminal-event outcomes distinguish a durable ack from safe retry causes.
 */
type ServerAnalysisTerminalEventDeliveryOutcome = | { status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Acknowledged }
    | {
        status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Failed;
        reason:
              | typeof CONTENT_RUNTIME_FAILURE_REASON.InvalidAck
              | typeof CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected
              | typeof CONTENT_RUNTIME_FAILURE_REASON.WatchdogTimeout;
    }
    | { status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled };

/**
 * A single token prevents an old session with the same local operation number
 * from releasing ownership held by its replacement.
 */
interface ServerAnalysisOperationOwner {
    /**
     * Session that owns the operation.
     */
    session: ServerAnalysisSession;

    /**
     * Local operation identity captured at scheduling.
     */
    operationId: number;
}

/**
 * Attempt ownership prevents late terminal-event completions crossing routes.
 */
interface ServerAnalysisTerminalEventDeliveryOwner {
    /**
     * Session that owns the delivery attempt.
     */
    session: ServerAnalysisSession;

    /**
     * Local attempt identity captured when delivery started.
     */
    attemptId: number;
}

/**
 * Retry timer ownership prevents an old route from clearing replacement work.
 */
interface ServerAnalysisTerminalEventRetryTimer {
    /**
     * Session that owns the retry timer.
     */
    session: ServerAnalysisSession;

    /**
     * Timer id returned by `setTimeout`, so only its owner can clear it.
     */
    timerId: number;
}

/**
 * Retains an assigned route until navigation clears the current-video lock.
 *
 * @param currentMode - Route already assigned to the active video, if any.
 * @param prefs - Latest preference snapshot.
 *
 * @returns Existing route, or the selected route when the video is first routed.
 */
export function resolveAnalysisModeForCurrentVideo(
    currentMode: AnalysisMode | null,
    prefs: UserPreferences,
): AnalysisMode | null {
    if (currentMode !== null) {
        return currentMode;
    }
    return prefs.enabled ? prefs.analysisMode : null;
}

/**
 * Stable causes for refusing delivered promo blocks. Diagnostics only; the
 * boolean gate derives from this function so the two can never disagree.
 */
export const PROMO_BLOCKS_REJECTION_CAUSE = {
    Disabled: 'disabled',
    VideoMismatch: 'video-mismatch',
    RouteMismatch: 'route-mismatch',
    SessionMismatch: 'session-mismatch',
    DuplicateTerminal: 'duplicate-terminal',
} as const;

/**
 * Rejection cause literal union.
 */
export type PromoBlocksRejectionCause = (typeof PROMO_BLOCKS_REJECTION_CAUSE)[
    keyof typeof PROMO_BLOCKS_REJECTION_CAUSE
];

/**
 * Route identity compared against the delivered block-message identity.
 */
export interface PromoBlocksAcceptanceInput {
    /**
     * Video id bound to the active route, or `null` off watch.
     */
    currentVideoId: string | null;

    /**
     * Video id carried by the delivered block message.
     */
    messageVideoId: string;

    /**
     * Where the delivered blocks came from (server or promo detection).
     */
    source: PromoDetectionSource;

    /**
     * Whether TopSkip is currently enabled.
     */
    enabled: boolean;

    /**
     * Route already assigned to the active video, or `null` before routing.
     */
    analysisMode: AnalysisMode | null;

    /**
     * Session id owned by the active route, or `null` outside server mode.
     */
    activeSessionId: string | null;

    /**
     * Session id carried by the delivered message, when the source reports one.
     */
    messageSessionId?: string | undefined;
}

/**
 * Explains why delivered blocks must be refused for the active route, or
 * `null` when they are acceptable.
 *
 * @param input - Current route identity and the delivered block-message identity.
 *
 * @returns Stable cause, or `null` when playback may accept the blocks.
 */
export function explainPromoBlocksRejection(
    input: PromoBlocksAcceptanceInput,
): PromoBlocksRejectionCause | null {
    if (!input.enabled) {
        return PROMO_BLOCKS_REJECTION_CAUSE.Disabled;
    }
    if (input.messageVideoId !== input.currentVideoId) {
        return PROMO_BLOCKS_REJECTION_CAUSE.VideoMismatch;
    }
    if (input.source === PROMO_DETECTION_SOURCE.LocalProvider) {
        return input.analysisMode === ANALYSIS_MODE.Byok
            ? null
            : PROMO_BLOCKS_REJECTION_CAUSE.RouteMismatch;
    }
    if (input.analysisMode !== ANALYSIS_MODE.Server) {
        return PROMO_BLOCKS_REJECTION_CAUSE.RouteMismatch;
    }
    if (
        input.activeSessionId === null
        || input.messageSessionId !== input.activeSessionId
    ) {
        return PROMO_BLOCKS_REJECTION_CAUSE.SessionMismatch;
    }
    return null;
}

/**
 * Rejects late Server blocks after navigation or a same-video session replacement.
 *
 * @param input - Current route identity and the delivered block-message identity.
 *
 * @returns Whether playback may accept the blocks.
 */
export function shouldAcceptPromoBlocksForActiveRoute(
    input: PromoBlocksAcceptanceInput,
): boolean {
    return explainPromoBlocksRejection(input) === null;
}

/**
 * Prevents binding polls and player swaps from repeating a BYOK readiness probe.
 *
 * @param analysisMode - Route locked to the current video.
 * @param videoId - Current non-empty video id.
 * @param requestedVideoId - Video id already preflighted, if any.
 *
 * @returns Whether the current video needs its one readiness probe.
 */
export function shouldRequestByokSetupPreflight(
    analysisMode: AnalysisMode | null,
    videoId: string,
    requestedVideoId: string | null,
): boolean {
    return analysisMode === ANALYSIS_MODE.Byok && requestedVideoId !== videoId;
}

/**
 * YouTube watch DOM + runtime messaging; not instantiable.
 */
export class YoutubeWatch {
    /**
     * Preferences from background; `null` means routing waits for GET_PREFS.
     */
    private static prefs: UserPreferences | null = null;

    /**
     * A request generation lets timed-out replies lose to newer state.
     */
    private static prefsRequestSequence = 0;

    /**
     * Only one logical preferences read may own response application.
     */
    private static activePrefsRequestId: number | null = null;

    /**
     * Timer bounding the currently owned preferences read.
     */
    private static prefsRequestTimeoutTimerId: number | null = null;

    /**
     * Timer delaying the next preferences read after a bounded failure.
     */
    private static prefsRetryTimerId: number | null = null;

    /**
     * Disposed contexts reject every late timer and runtime completion.
     */
    private static prefsLoadingActive = false;

    /**
     * Watch URL video id (or e2e fixture id) for the bound player.
     */
    private static currentVideoId: string | null = null;

    /**
     * Analysis route fixed for the lifetime of the current video id.
     */
    private static analysisModeForCurrentVideo: AnalysisMode | null = null;

    /**
     * Video id whose caption-independent BYOK readiness probe was sent.
     */
    private static byokPreflightVideoId: string | null = null;

    /**
     * Active Server route owns cancellation, retained captions, and poll identity.
     */
    private static serverAnalysisSession: ServerAnalysisSession | null = null;

    /**
     * Timer id for the content-owned server job polling loop.
     */
    private static serverAnalysisPollTimerId: number | null = null;

    /**
     * Runtime recovery waits independently of the backend-requested poll cadence.
     */
    private static serverAnalysisRetryTimerId: number | null = null;

    /**
     * Fixed session deadline remains active across every transport retry.
     */
    private static serverAnalysisDeadlineTimerId: number | null = null;

    /**
     * One owner token prevents concurrent work and cross-session ABA release.
     */
    private static serverAnalysisOperationOwner: ServerAnalysisOperationOwner | null = null;

    /**
     * Deadline expiry waits for an in-flight operation before taking the final poll.
     */
    private static serverAnalysisFinalPollPending = false;

    /**
     * Independent terminal-event delivery survives the analysis terminal signal.
     */
    private static terminalEventDeliveryOwner: ServerAnalysisTerminalEventDeliveryOwner | null = null;

    /**
     * Monotonic attempt ids reject late completions from timed-out deliveries.
     */
    private static terminalEventDeliveryAttemptSequence = 0;

    /**
     * A retry timer remains tied to the terminal session that scheduled it.
     */
    private static terminalEventRetryTimer: ServerAnalysisTerminalEventRetryTimer | null = null;

    /**
     * Last emitted route snapshot prevents the binding poll from flooding logs.
     */
    private static serverAnalysisRouteLogKey: string | null = null;

    /**
     * Last video id for which BYOK caption capture was scheduled.
     */
    private static captionScheduledVideoId: string | null = null;

    /**
     * Last `timeupdate` position used for seek / skip heuristics.
     */
    private static lastTime = 0;

    /**
     * True while the user is scrubbing so we do not treat jumps as promos.
     */
    private static isSeeking = false;

    /**
     * Currently bound `<video>` element, if any.
     */
    private static boundVideo: HTMLVideoElement | null = null;

    /**
     * Merged promo blocks from background for the current video.
     */
    private static promoBlocks: PromoBlock[] = [];

    /**
     * Rounded {@link promoBlockStartKey} for blocks that already skipped.
     */
    private static firedPromoBlockStartKeys = new Set<number>();

    /**
     * Last `block:reason` pair logged as `skip-suppressed`; the playback hook
     * stays silent while that situation is unchanged so ordinary ticks send
     * nothing.
     */
    private static lastSkipSuppressionKey: string | null = null;

    /**
     * Current page’s watch `v` query param (or e2e fixture id).
     *
     * @returns The video id from the URL, or `null`.
     */
    private static getWatchVideoId(): string | null {
        return getWatchVideoIdFromSearch(globalThis.location.hostname, globalThis.location.search);
    }

    /**
     * Common identity for content events: the bound video and, in Server
     * mode, the analysis session that owns the current route.
     *
     * @returns Ids with `undefined` for unknown values.
     */
    private static debugLogIds(): DebugLogEventIds {
        return {
            video: YoutubeWatch.currentVideoId ?? undefined,
            session: YoutubeWatch.serverAnalysisSession?.sessionId,
        };
    }

    /**
     * Reports route ownership from live content state without exposing tab URL.
     *
     * A just-completed SPA navigation invalidates the old lock immediately,
     * even when the binding poll has not yet finished its normal cleanup.
     *
     * @returns Versioned identity used by background delayed-result guards.
     */
    private static getContentRouteStatus(): ContentRouteStatusResponse {
        const videoId = YoutubeWatch.shouldActivateForPage()
            ? YoutubeWatch.getWatchVideoId()
            : null;
        const routeIsSynchronized = videoId === YoutubeWatch.currentVideoId;
        const status: ContentRouteStatusResponse = {
            ok: true,
            protocolVersion: CONTENT_SCRIPT_PROTOCOL_VERSION,
            extensionVersion: browser.runtime.getManifest().version,
            videoId,
            enabled: YoutubeWatch.prefs?.enabled ?? false,
            analysisMode: routeIsSynchronized
                ? YoutubeWatch.analysisModeForCurrentVideo
                : null,
            serverSessionId: routeIsSynchronized
                ? YoutubeWatch.serverAnalysisSession?.sessionId ?? null
                : null,
        };
        DebugLogClient.log(
            DEBUG_LOG_EVENT.RouteStatus,
            {
                route: status.analysisMode ?? CONTENT_LIFECYCLE_TOKEN.NoRoute,
                outcome: status.enabled
                    ? CONTENT_LIFECYCLE_TOKEN.Enabled
                    : CONTENT_LIFECYCLE_TOKEN.Disabled,
                protocol: CONTENT_SCRIPT_PROTOCOL_VERSION,
            },
            {
                video: status.videoId ?? undefined,
                session: status.serverSessionId ?? undefined,
            },
        );
        return status;
    }

    /**
     * Whether this document URL is one TopSkip should handle (watch or e2e).
     *
     * @returns `true` when TopSkip should run on this page.
     */
    static shouldActivateForPage(): boolean {
        return shouldActivateTopSkip({
            hostname: globalThis.location.hostname,
            pathname: globalThis.location.pathname,
            search: globalThis.location.search,
        });
    }

    /**
     * Heuristic: true when the YouTube player UI indicates an ad is showing.
     *
     * @returns Whether an ad overlay appears active.
     */
    private static isLikelyAdPlaying(): boolean {
        const overlay = document.querySelector(YOUTUBE_AD_OVERLAY_SELECTOR);
        if (overlay) {
            const style = getComputedStyle(overlay);
            if (style.display !== 'none' && style.visibility !== 'hidden') {
                return true;
            }
        }
        const player = document.querySelector(YOUTUBE_PLAYER_SELECTOR);
        return player?.classList.contains('ad-showing') ?? false;
    }

    /**
     * Resolves the primary watch `<video>` element (main player or e2e page).
     *
     * @returns The main player video element, or `null` if not found.
     */
    private static getMainVideo(): HTMLVideoElement | null {
        if (globalThis.location.hostname === E2E_HOST) {
            const videoElement = document.querySelector('video');
            return videoElement instanceof HTMLVideoElement ? videoElement : null;
        }
        const el = document.querySelector(YOUTUBE_VIDEO_ELEMENT_SELECTOR);
        return el instanceof HTMLVideoElement ? el : null;
    }

    /**
     * Brief on-screen confirmation after a skip seek is applied.
     */
    private static showSkipToast(): void {
        let root = document.getElementById(SKIP_TOAST_ID);
        if (!root) {
            root = document.createElement('div');
            root.id = SKIP_TOAST_ID;
            root.style.cssText = [
                'position:fixed',
                `bottom:${SKIP_TOAST_BOTTOM_PX}px`,
                'left:50%',
                'transform:translateX(-50%)',
                `z-index:${SKIP_TOAST_Z_INDEX}`,
                'background:rgba(15,23,42,0.92)',
                'color:#fff',
                'padding:0.625rem 1rem',
                'border-radius:0.5rem',
                'border:1px solid rgba(255,255,255,0.12)',
                'box-shadow:0 14px 30px rgba(15,23,42,0.35)',
                'font:0.8125rem/1.4 system-ui,'
                    + '-apple-system,"Segoe UI",Roboto,'
                    + 'Helvetica,Arial,sans-serif',
                'pointer-events:none',
                `transition:opacity ${SKIP_TOAST_FADE_MS}ms ease-out`,
            ].join(';');
            document.documentElement.appendChild(root);
        }
        root.textContent = translator.getMessage('content_skip_applied');
        root.style.opacity = '1';

        const prefersReducedMotion = window.matchMedia(
            '(prefers-reduced-motion: reduce)',
        ).matches;

        window.setTimeout(() => {
            if (prefersReducedMotion) {
                root.style.opacity = '0';
                root.remove();
            } else {
                root.style.opacity = '0';
                window.setTimeout(() => {
                    root.remove();
                }, SKIP_TOAST_FADE_MS);
            }
        }, SKIP_TOAST_DISPLAY_MS);
    }

    /**
     * Seeks the video after a promo-block skip decision.
     *
     * @param video Active watch player element.
     * @param targetTime Seek target in seconds
     */
    private static applyPromoSeek(
        video: HTMLVideoElement,
        targetTime: number,
    ): void {
        // eslint-disable-next-line no-param-reassign -- seeking means setting currentTime on the player element
        video.currentTime = targetTime;
        YoutubeWatch.lastTime = targetTime;
        YoutubeWatch.showSkipToast();
    }

    /**
     * `timeupdate` handler: evaluates skip logic and updates `lastTime` / seek
     * state.
     *
     * @param video Active watch player element.
     */
    private static onTimeUpdate(video: HTMLVideoElement): void {
        if (
            YoutubeWatch.prefs?.enabled !== true
            || YoutubeWatch.isLikelyAdPlaying()
        ) {
            YoutubeWatch.lastTime = video.currentTime;
            return;
        }

        const { duration } = video;
        if (
            !Number.isFinite(duration)
            || duration === Number.POSITIVE_INFINITY
        ) {
            YoutubeWatch.lastTime = video.currentTime;
            return;
        }

        const { currentTime } = video;
        const prev = YoutubeWatch.lastTime;

        if (YoutubeWatch.promoBlocks.length > 0) {
            // A gap that did not come through seeking/seeked (element swap,
            // MSE repositioning) is recorded as a coalesced jump; the client
            // queues it without touching the runtime on this stack.
            const delta = currentTime - prev;
            if (Math.abs(delta) > TIMEUPDATE_JUMP_THRESHOLD_SEC) {
                DebugLogClient.logSeek(
                    DEBUG_LOG_SEEK_KIND.Jump,
                    { fromSec: prev, toSec: currentTime },
                    YoutubeWatch.debugLogIds(),
                );
            }

            const firedBefore = YoutubeWatch.firedPromoBlockStartKeys.size;
            resetFiredIndicesOnBackwardSeek({
                currentTime,
                prevTime: prev,
                blocks: YoutubeWatch.promoBlocks,
                firedStartKeys: YoutubeWatch.firedPromoBlockStartKeys,
            });
            YoutubeWatch.logFiredReset(firedBefore, FIRED_RESET_REASON.TimeUpdate);

            const skipInput: PromoBlocksSkipInput = {
                prevTime: prev,
                currentTime,
                duration,
                isSeeking: YoutubeWatch.isSeeking,
                firedStartKeys: YoutubeWatch.firedPromoBlockStartKeys,
                blocks: YoutubeWatch.promoBlocks,
            };
            const decision = evaluatePromoBlocksSkip(skipInput);
            if (decision.action === 'skip') {
                DebugLogClient.log(
                    DEBUG_LOG_EVENT.SkipApplied,
                    {
                        block: decision.blockIndex,
                        fromSec: roundLogSeconds(currentTime),
                        toSec: roundLogSeconds(decision.targetTime),
                        deltaSec: roundLogSeconds(delta),
                    },
                    YoutubeWatch.debugLogIds(),
                );
                YoutubeWatch.lastSkipSuppressionKey = null;
                const blk = YoutubeWatch.promoBlocks[decision.blockIndex];
                if (blk !== undefined) {
                    YoutubeWatch.firedPromoBlockStartKeys.add(
                        promoBlockStartKey(blk.startSec),
                    );
                }
                YoutubeWatch.applyPromoSeek(video, decision.targetTime);
            } else {
                YoutubeWatch.logSkipSuppressed(skipInput);
                YoutubeWatch.lastTime = currentTime;
            }
            return;
        }

        YoutubeWatch.lastTime = currentTime;
    }

    /**
     * Logs a suppressed skip once per `(block, reason)` pair while it
     * persists, so the `timeupdate` hook costs one string compare on
     * ordinary ticks and sends nothing while the situation is unchanged.
     *
     * @param input - Playback state already evaluated without a skip.
     */
    private static logSkipSuppressed(input: PromoBlocksSkipInput): void {
        const suppression = explainSuppressedPromoSkip(input);
        if (suppression === null) {
            YoutubeWatch.lastSkipSuppressionKey = null;
            return;
        }
        const key = `${suppression.blockIndex}:${suppression.reason}`;
        if (key === YoutubeWatch.lastSkipSuppressionKey) {
            return;
        }
        YoutubeWatch.lastSkipSuppressionKey = key;
        DebugLogClient.log(
            DEBUG_LOG_EVENT.SkipSuppressed,
            {
                block: suppression.blockIndex,
                reason: suppression.reason,
                fromSec: roundLogSeconds(input.prevTime),
                toSec: roundLogSeconds(input.currentTime),
            },
            YoutubeWatch.debugLogIds(),
        );
    }

    /**
     * Logs a fired-key reset only when a backward move actually cleared keys.
     *
     * @param sizeBefore - Fired-key count before the reset ran.
     * @param reason - Listener that performed the reset.
     */
    private static logFiredReset(sizeBefore: number, reason: string): void {
        const cleared = sizeBefore - YoutubeWatch.firedPromoBlockStartKeys.size;
        if (cleared <= 0) {
            return;
        }
        DebugLogClient.log(
            DEBUG_LOG_EVENT.FiredReset,
            { count: cleared, reason },
            YoutubeWatch.debugLogIds(),
        );
    }

    /**
     * Attaches listeners to the active video and tracks seek vs playback.
     *
     * @param video Active element.
     */
    private static bindVideo(video: HTMLVideoElement): void {
        if (YoutubeWatch.boundVideo === video) {
            return;
        }
        YoutubeWatch.unbindVideo();
        YoutubeWatch.boundVideo = video;
        YoutubeWatch.isSeeking = false;
        YoutubeWatch.lastTime = video.currentTime;
        DebugLogClient.log(
            DEBUG_LOG_EVENT.VideoBound,
            { outcome: CONTENT_LIFECYCLE_TOKEN.Bound },
            YoutubeWatch.debugLogIds(),
        );

        const onSeeking = (): void => {
            YoutubeWatch.isSeeking = true;
        };
        const onSeeked = (): void => {
            YoutubeWatch.isSeeking = false;
            if (YoutubeWatch.promoBlocks.length > 0) {
                const fromSec = YoutubeWatch.lastTime;
                const toSec = video.currentTime;
                if (toSec < fromSec) {
                    const firedBefore = YoutubeWatch.firedPromoBlockStartKeys.size;
                    resetFiredIndicesOnBackwardSeek({
                        currentTime: toSec,
                        prevTime: fromSec,
                        blocks: YoutubeWatch.promoBlocks,
                        firedStartKeys: YoutubeWatch.firedPromoBlockStartKeys,
                    });
                    YoutubeWatch.logFiredReset(
                        firedBefore,
                        FIRED_RESET_REASON.Seeked,
                    );
                }
                DebugLogClient.logSeek(
                    DEBUG_LOG_SEEK_KIND.Seek,
                    { fromSec, toSec },
                    YoutubeWatch.debugLogIds(),
                );
            }
            YoutubeWatch.lastTime = video.currentTime;
        };
        const onTu = (): void => {
            YoutubeWatch.onTimeUpdate(video);
        };

        video.addEventListener('seeking', onSeeking);
        video.addEventListener('seeked', onSeeked);
        video.addEventListener('timeupdate', onTu);

        videoCleanup.set(video, () => {
            video.removeEventListener('seeking', onSeeking);
            video.removeEventListener('seeked', onSeeked);
            video.removeEventListener('timeupdate', onTu);
        });
    }

    /**
     * Removes listeners from the previously bound video, if any.
     */
    private static unbindVideo(): void {
        if (!YoutubeWatch.boundVideo) {
            return;
        }
        videoCleanup.get(YoutubeWatch.boundVideo)?.();
        videoCleanup.delete(YoutubeWatch.boundVideo);
        YoutubeWatch.boundVideo = null;
    }

    /**
     * Clears binding when the watch URL’s video id changes (SPA navigation).
     *
     * @param videoId New id or null.
     */
    private static resetForNewVideo(videoId: string | null): void {
        YoutubeWatch.abortByokAnalysis();
        YoutubeWatch.unbindVideo();
        YoutubeWatch.cancelServerAnalysisSession('navigation');
        if (
            YoutubeWatch.analysisModeForCurrentVideo !== null
            || YoutubeWatch.captionScheduledVideoId !== null
        ) {
            WatchCaptions.cancel(WATCH_CAPTION_CANCEL_REASON.Navigation);
        }
        YoutubeWatch.currentVideoId = videoId;
        YoutubeWatch.serverAnalysisRouteLogKey = null;
        YoutubeWatch.lastTime = 0;
        YoutubeWatch.clearAnalysisState();
    }

    /**
     * Stops the background own-key run for the video being left. It would
     * otherwise keep sending paid requests and overwrite the next video's status.
     */
    private static abortByokAnalysis(): void {
        const videoId = YoutubeWatch.currentVideoId;
        if (
            videoId === null
            || YoutubeWatch.analysisModeForCurrentVideo !== ANALYSIS_MODE.Byok
        ) {
            return;
        }
        try {
            const pending = browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.ABORT_BYOK_ANALYSIS,
                videoId,
            });
            void pending.catch(() => {
                // A background that cannot be reached has no run to stop.
            });
        } catch {
            // Reloaded content contexts cannot reach the replacement background.
        }
    }

    /**
     * A new analysis must not inherit pending work or fired skips. Disabled
     * pages also clear this state on every poll, so only a route restart or
     * navigation invalidates the last logged decision.
     */
    private static clearAnalysisState(): void {
        YoutubeWatch.analysisModeForCurrentVideo = null;
        YoutubeWatch.byokPreflightVideoId = null;
        YoutubeWatch.captionScheduledVideoId = null;
        YoutubeWatch.promoBlocks = [];
        YoutubeWatch.firedPromoBlockStartKeys.clear();
        YoutubeWatch.lastSkipSuppressionKey = null;
    }

    /**
     * Returns a disabled static context to a passive document observer without
     * issuing cleanup commands when the route never acquired capture ownership.
     */
    private static deactivateDisabledRoute(): void {
        const hadCaptionRouteOwnership = YoutubeWatch.analysisModeForCurrentVideo !== null
            || YoutubeWatch.serverAnalysisSession !== null
            || YoutubeWatch.captionScheduledVideoId !== null;

        YoutubeWatch.cancelServerAnalysisSession(
            WATCH_CAPTION_CANCEL_REASON.Disabled,
        );
        if (hadCaptionRouteOwnership) {
            WatchCaptions.cancel(WATCH_CAPTION_CANCEL_REASON.Disabled);
        }
        YoutubeWatch.unbindVideo();
        YoutubeWatch.lastTime = 0;
        YoutubeWatch.isSeeking = false;
        YoutubeWatch.clearAnalysisState();
    }

    /**
     * Stops the pending server-job polling loop for this watch page.
     *
     * @param reason - Stable reason included when an active poll is stopped.
     */
    private static clearServerAnalysisPolling(reason = 'cleared'): void {
        const pollPayload = YoutubeWatch.serverAnalysisSession?.getPollPayload() ?? null;
        if (
            YoutubeWatch.serverAnalysisPollTimerId !== null
            || pollPayload !== null
        ) {
            ContentServerAnalysisLog.info('polling-stopped', {
                videoId: pollPayload?.videoId,
                jobId: pollPayload?.jobId,
                reason,
            });
        }
        if (YoutubeWatch.serverAnalysisPollTimerId !== null) {
            window.clearTimeout(YoutubeWatch.serverAnalysisPollTimerId);
        }
        YoutubeWatch.serverAnalysisPollTimerId = null;
    }

    /**
     * Stops a pending runtime retry without disturbing normal poll scheduling.
     *
     * @param reason - Safe route reason used only in development logs.
     */
    private static clearServerAnalysisRetry(reason: string): void {
        if (YoutubeWatch.serverAnalysisRetryTimerId === null) {
            return;
        }
        window.clearTimeout(YoutubeWatch.serverAnalysisRetryTimerId);
        YoutubeWatch.serverAnalysisRetryTimerId = null;
        ContentServerAnalysisLog.info('runtime-retry-stopped', {
            videoId: YoutubeWatch.serverAnalysisSession?.getVideoId(),
            reason,
        });
    }

    /**
     * Stops the fixed wall-clock deadline after a terminal or cancelled route.
     */
    private static clearServerAnalysisDeadline(): void {
        if (YoutubeWatch.serverAnalysisDeadlineTimerId !== null) {
            window.clearTimeout(YoutubeWatch.serverAnalysisDeadlineTimerId);
        }
        YoutubeWatch.serverAnalysisDeadlineTimerId = null;
        YoutubeWatch.serverAnalysisFinalPollPending = false;
    }

    /**
     * Clears every content-owned timer associated with the active Server route.
     *
     * @param reason - Safe route reason used by timer diagnostics.
     * @param session - Route whose operation ownership may be released.
     */
    private static clearServerAnalysisTimers(
        reason: string,
        session: ServerAnalysisSession | null,
    ): void {
        if (session !== null) {
            // Every terminal and cancelled route passes through here before
            // `complete()`/`cancel()` release the job, so the final per-job
            // summary is complete and emitted exactly once.
            YoutubeWatch.logPollSummary(session, session.getPollSummary(), {
                terminal: true,
                reason,
            });
        }
        YoutubeWatch.clearServerAnalysisPolling(reason);
        YoutubeWatch.clearServerAnalysisRetry(reason);
        YoutubeWatch.clearServerAnalysisDeadline();
        if (
            session === null
            || YoutubeWatch.serverAnalysisOperationOwner?.session === session
        ) {
            YoutubeWatch.serverAnalysisOperationOwner = null;
        }
    }

    /**
     * Clears only terminal-event transport owned by the invalidated route.
     *
     * @param reason - Safe lifecycle reason for diagnostics.
     * @param session - Route whose delivery work may be released.
     */
    private static clearTerminalEventDelivery(
        reason: string,
        session: ServerAnalysisSession | null,
    ): void {
        const retry = YoutubeWatch.terminalEventRetryTimer;
        if (retry !== null && (session === null || retry.session === session)) {
            window.clearTimeout(retry.timerId);
            YoutubeWatch.terminalEventRetryTimer = null;
            ContentServerAnalysisLog.info('terminal-event-retry-stopped', {
                videoId: retry.session.getVideoId(),
                reason,
            });
        }
        if (
            session === null
            || YoutubeWatch.terminalEventDeliveryOwner?.session === session
        ) {
            YoutubeWatch.terminalEventDeliveryOwner = null;
        }
    }

    /**
     * Emits the content-owned polling summary. The background keeps no
     * per-job polling memory, so this is the only place `polls`/`retries`
     * are known; the final summary uses the polling-stopped reason.
     *
     * @param session - Session owning the job.
     * @param summary - Snapshot taken before the job was released.
     * @param outcome - Final (with reason) or interim marker.
     */
    private static logPollSummary(
        session: ServerAnalysisSession,
        summary: ServerAnalysisPollSummary | null,
        outcome: { terminal: true; reason: string } | { terminal: false },
    ): void {
        if (summary === null) {
            return;
        }
        const { job, ...counters } = summary;
        DebugLogClient.log(
            DEBUG_LOG_EVENT.PollSummary,
            { ...counters, ...outcome },
            { video: session.getVideoId(), session: session.sessionId, job },
        );
    }

    /**
     * Keeps the completed session as a same-video sentinel against recapture.
     *
     * @param session - Active session receiving its first terminal outcome.
     * @param reason - Safe terminal reason used by timer diagnostics.
     */
    private static completeServerAnalysisSession(
        session: ServerAnalysisSession,
        reason: string,
    ): void {
        if (
            session !== YoutubeWatch.serverAnalysisSession
            || !session.isActive()
        ) {
            return;
        }
        YoutubeWatch.clearServerAnalysisTimers(reason, session);
        session.complete();
    }

    /**
     * Keeps a safe local failure deliverable after analysis becomes terminal.
     *
     * @param session - Active route receiving its terminal local failure.
     * @param event - Safe event retained without captions or server payloads.
     * @param reason - Safe timer-cleanup reason.
     */
    private static completeServerAnalysisSessionWithEvent(
        session: ServerAnalysisSession,
        event: ServerAnalysisTerminalEvent,
        reason: string,
    ): void {
        if (
            session !== YoutubeWatch.serverAnalysisSession
            || !session.isActive()
            || !session.retainTerminalEvent(event)
        ) {
            return;
        }
        YoutubeWatch.clearServerAnalysisTimers(reason, session);
        session.complete();
        void YoutubeWatch.deliverPendingTerminalEvent(session);
    }

    /**
     * Cancels the complete Server route so late same-video work cannot be applied.
     *
     * @param reason - Stable route invalidation reason for development logs.
     */
    private static cancelServerAnalysisSession(reason: string): void {
        const session = YoutubeWatch.serverAnalysisSession;
        YoutubeWatch.clearServerAnalysisTimers(reason, session);
        YoutubeWatch.clearTerminalEventDelivery(reason, session);
        if (session !== null) {
            session.cancel();
            void YoutubeWatch.sendServerAnalysisSessionEvent(
                session,
                SERVER_ANALYSIS_SESSION_EVENT.Cancelled,
            );
        }
        YoutubeWatch.serverAnalysisSession = null;
    }

    /**
     * Ends transport recovery without making the same watch route restartable.
     *
     * @param session - Active route session that could not continue safely.
     * @param reason - Typed local interruption shown by the background state.
     */
    private static interruptServerAnalysisSession(
        session: ServerAnalysisSession,
        reason: ServerAnalysisInterruptionReason,
    ): void {
        DebugLogClient.log(
            DEBUG_LOG_EVENT.AnalysisInterrupted,
            { reason },
            { video: session.getVideoId(), session: session.sessionId },
        );
        YoutubeWatch.completeServerAnalysisSessionWithEvent(
            session,
            {
                event: SERVER_ANALYSIS_SESSION_EVENT.AnalysisInterrupted,
                reason,
            },
            reason,
        );
    }

    /**
     * Narrows runtime acks from background server-analysis handlers.
     *
     * @param response - Untyped `runtime.sendMessage` response.
     *
     * @returns Whether the response has the supported ack shape.
     */
    private static isServerAnalysisResponse(
        response: unknown,
    ): response is RequestServerAnalysisResponse {
        return v.safeParse(requestServerAnalysisResponseSchema, response)
            .success;
    }

    /**
     * Rechecks all route ownership before sending or applying asynchronous work.
     *
     * @param session - Session expected to own the current Server route.
     *
     * @returns Whether the same tab route may still advance that session.
     */
    private static isServerAnalysisRouteActive(
        session: ServerAnalysisSession,
    ): boolean {
        return (
            session === YoutubeWatch.serverAnalysisSession
            && session.isActive()
            && session.getVideoId() === YoutubeWatch.currentVideoId
            && YoutubeWatch.analysisModeForCurrentVideo === ANALYSIS_MODE.Server
            && YoutubeWatch.prefs !== null
            && shouldUseServerAnalysis(YoutubeWatch.prefs)
        );
    }

    /**
     * Converts the retained operation into its existing validated runtime envelope.
     *
     * @param operation - Immutable submit, exact resubmit, or poll operation.
     *
     * @returns Runtime message owned by the background HTTP boundary.
     */
    private static buildServerAnalysisOperationMessage(
        operation: ServerAnalysisPendingOperation,
    ): TopSkipRuntimeMessage {
        return operation.kind === SERVER_ANALYSIS_OPERATION_KIND.Poll
            ? buildRefreshServerAnalysisStatusMessage(operation.payload)
            : buildRequestServerAnalysisMessage(operation.payload);
    }

    /**
     * Bounds a runtime acknowledgement and wakes immediately on route abort.
     *
     * @param session - Active route session owning cancellation.
     * @param message - Validated runtime message for the background.
     *
     * @returns Acknowledgement, transport failure, or local cancellation.
     */
    private static async waitForServerAnalysisRuntime(
        session: ServerAnalysisSession,
        message: TopSkipRuntimeMessage,
    ): Promise<ServerAnalysisRuntimeOutcome> {
        if (session.signal.aborted) {
            return { status: CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled };
        }

        return new Promise((resolve) => {
            let settled = false;
            // Forward-declared: `finish` below must clear the eventual timer
            // and remove the eventual abort listener, both of which close
            // over `finish` themselves, so the three cannot be declared in
            // reference order.
            let timeoutId: number;
            let onAbort: () => void;
            const finish = (outcome: ServerAnalysisRuntimeOutcome): void => {
                if (settled) {
                    return;
                }
                settled = true;
                window.clearTimeout(timeoutId);
                session.signal.removeEventListener('abort', onAbort);
                resolve(outcome);
            };
            onAbort = (): void => {
                finish({ status: CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled });
            };
            timeoutId = window.setTimeout(() => {
                finish({
                    status: CONTENT_RUNTIME_OUTCOME_STATUS.Failed,
                    reason: CONTENT_RUNTIME_FAILURE_REASON.WatchdogTimeout,
                });
            }, SERVER_ANALYSIS_RUNTIME_MESSAGE_TIMEOUT_MS);
            session.signal.addEventListener('abort', onAbort, { once: true });

            try {
                const pending = browser.runtime.sendMessage(message);
                void pending.then(
                    (response: unknown) => {
                        finish({
                            status: CONTENT_RUNTIME_OUTCOME_STATUS.Response,
                            response,
                        });
                    },
                    () => {
                        finish({
                            status: CONTENT_RUNTIME_OUTCOME_STATUS.Failed,
                            reason:
                                CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected,
                        });
                    },
                );
            } catch {
                finish({
                    status: CONTENT_RUNTIME_OUTCOME_STATUS.Failed,
                    reason: CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected,
                });
            }
        });
    }

    /**
     * Arms one fixed deadline independent of poll cadence and transport retries.
     *
     * @param session - Newly created Server route session.
     */
    private static scheduleServerAnalysisDeadline(
        session: ServerAnalysisSession,
    ): void {
        YoutubeWatch.clearServerAnalysisDeadline();
        const delayMs = Math.max(0, session.getDeadlineAtMs() - Date.now());
        YoutubeWatch.serverAnalysisDeadlineTimerId = window.setTimeout(() => {
            YoutubeWatch.serverAnalysisDeadlineTimerId = null;
            YoutubeWatch.handleServerAnalysisDeadline(session);
        }, delayMs);
    }

    /**
     * Queues one final poll, waiting for an already in-flight operation if needed.
     *
     * @param session - Session whose wall-clock lifetime has elapsed.
     */
    private static handleServerAnalysisDeadline(
        session: ServerAnalysisSession,
    ): void {
        if (!YoutubeWatch.isServerAnalysisRouteActive(session)) {
            return;
        }
        YoutubeWatch.clearServerAnalysisPolling(
            SERVER_ANALYSIS_DEADLINE_TIMER_REASON,
        );
        YoutubeWatch.clearServerAnalysisRetry(
            SERVER_ANALYSIS_DEADLINE_TIMER_REASON,
        );
        YoutubeWatch.serverAnalysisFinalPollPending = true;
        YoutubeWatch.runFinalServerAnalysisPoll(session);
    }

    /**
     * Executes the one final poll or publishes deadline interruption when unavailable.
     *
     * @param session - Active session at or beyond its fixed deadline.
     */
    private static runFinalServerAnalysisPoll(
        session: ServerAnalysisSession,
    ): void {
        if (
            !YoutubeWatch.serverAnalysisFinalPollPending
            || YoutubeWatch.serverAnalysisOperationOwner !== null
            || !YoutubeWatch.isServerAnalysisRouteActive(session)
        ) {
            return;
        }
        YoutubeWatch.serverAnalysisFinalPollPending = false;
        const operation = session.takeFinalPoll();
        if (operation === null) {
            YoutubeWatch.interruptServerAnalysisSession(
                session,
                SERVER_ANALYSIS_INTERRUPTION_REASON.AnalysisDeadlineExceeded,
            );
            return;
        }
        void YoutubeWatch.executeServerAnalysisOperation(
            session,
            operation,
            true,
        );
    }

    /**
     * Schedules the next status refresh while the current video stays active.
     *
     * @param input - Polling job id, video id, and server interval.
     * @param input.session - Session owning the pinned job to poll.
     * @param input.pollAfterSec - Server-directed delay in seconds before the next poll.
     */
    private static scheduleServerAnalysisStatusRefresh(input: {
        session: ServerAnalysisSession;
        pollAfterSec: number;
    }): void {
        const pollPayload = input.session.getPollPayload();
        if (
            pollPayload === null
            || !YoutubeWatch.isServerAnalysisRouteActive(input.session)
        ) {
            return;
        }
        if (input.session.isDeadlineReached()) {
            YoutubeWatch.handleServerAnalysisDeadline(input.session);
            return;
        }
        if (YoutubeWatch.serverAnalysisPollTimerId !== null) {
            window.clearTimeout(YoutubeWatch.serverAnalysisPollTimerId);
        }
        ContentServerAnalysisLog.info('polling-scheduled', {
            videoId: pollPayload.videoId,
            jobId: pollPayload.jobId,
            pollAfterSec: input.pollAfterSec,
        });
        YoutubeWatch.serverAnalysisPollTimerId = window.setTimeout(() => {
            void YoutubeWatch.refreshServerAnalysisStatus();
        }, input.pollAfterSec * MS_PER_SECOND);
    }

    /**
     * Schedules the next replay of exactly the operation whose ack was lost.
     *
     * @param session - Active Server route session.
     * @param failureReason - Bounded transport failure classification.
     */
    private static scheduleServerAnalysisTransportRetry(
        session: ServerAnalysisSession,
        failureReason:
            | typeof CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected
            | typeof CONTENT_RUNTIME_FAILURE_REASON.WatchdogTimeout,
    ): void {
        if (!YoutubeWatch.isServerAnalysisRouteActive(session)) {
            return;
        }
        if (
            session.isDeadlineReached()
            || YoutubeWatch.serverAnalysisFinalPollPending
        ) {
            YoutubeWatch.handleServerAnalysisDeadline(session);
            return;
        }
        const retry = session.takeTransportRetry();
        if (retry === null) {
            YoutubeWatch.interruptServerAnalysisSession(
                session,
                SERVER_ANALYSIS_INTERRUPTION_REASON.RuntimeUnavailable,
            );
            return;
        }
        if (retry.operation.kind === SERVER_ANALYSIS_OPERATION_KIND.Poll) {
            session.recordPollStatus(SERVER_ANALYSIS_FAILED_ACK_LOG_STATUS, true);
        }

        YoutubeWatch.clearServerAnalysisRetry('retry-replaced');
        ContentServerAnalysisLog.warn('runtime-operation-retry-scheduled', {
            videoId: session.getVideoId(),
            operation: retry.operation.kind,
            retryNumber: retry.retryNumber,
            retryAfterMs: retry.retryAfterMs,
            reason: failureReason,
            ...(retry.operation.kind === SERVER_ANALYSIS_OPERATION_KIND.Poll
                ? { jobId: retry.operation.payload.jobId }
                : {}),
        });
        YoutubeWatch.serverAnalysisRetryTimerId = window.setTimeout(() => {
            YoutubeWatch.serverAnalysisRetryTimerId = null;
            if (session.isDeadlineReached()) {
                YoutubeWatch.handleServerAnalysisDeadline(session);
                return;
            }
            void YoutubeWatch.executeServerAnalysisOperation(
                session,
                retry.operation,
            );
        }, retry.retryAfterMs);
    }

    /**
     * Sends every Server runtime operation through one watchdog/retry boundary.
     *
     * @param session - Active route session.
     * @param operation - Immutable submit, exact resubmit, or poll operation.
     * @param isFinalPoll - Whether deadline policy forbids another retry.
     *
     * @returns Promise resolved after response or recovery scheduling.
     */
    private static async executeServerAnalysisOperation(
        session: ServerAnalysisSession,
        operation: ServerAnalysisPendingOperation,
        isFinalPoll = false,
    ): Promise<void> {
        if (
            !YoutubeWatch.isServerAnalysisRouteActive(session)
            || !session.isCurrentOperation(operation.operationId)
            || YoutubeWatch.serverAnalysisOperationOwner !== null
        ) {
            return;
        }

        YoutubeWatch.clearServerAnalysisRetry('operation-started');
        YoutubeWatch.serverAnalysisOperationOwner = {
            session,
            operationId: operation.operationId,
        };
        ContentServerAnalysisLog.info('runtime-operation-sent', {
            videoId: session.getVideoId(),
            operation: operation.kind,
            finalPoll: isFinalPoll,
            ...(operation.kind === SERVER_ANALYSIS_OPERATION_KIND.Poll
                ? { jobId: operation.payload.jobId }
                : {}),
        });
        const outcome = await YoutubeWatch.waitForServerAnalysisRuntime(
            session,
            YoutubeWatch.buildServerAnalysisOperationMessage(operation),
        );
        if (
            YoutubeWatch.serverAnalysisOperationOwner?.session === session
            && YoutubeWatch.serverAnalysisOperationOwner.operationId
                === operation.operationId
        ) {
            YoutubeWatch.serverAnalysisOperationOwner = null;
        }

        if (
            outcome.status === CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled
            || !YoutubeWatch.isServerAnalysisRouteActive(session)
            || !session.isCurrentOperation(operation.operationId)
        ) {
            return;
        }

        if (outcome.status === CONTENT_RUNTIME_OUTCOME_STATUS.Response) {
            YoutubeWatch.handleServerAnalysisResponse(
                outcome.response,
                session,
                isFinalPoll,
            );
        } else if (isFinalPoll) {
            YoutubeWatch.interruptServerAnalysisSession(
                session,
                SERVER_ANALYSIS_INTERRUPTION_REASON.AnalysisDeadlineExceeded,
            );
        } else {
            YoutubeWatch.scheduleServerAnalysisTransportRetry(
                session,
                outcome.reason,
            );
        }

        if (
            YoutubeWatch.serverAnalysisFinalPollPending
            && YoutubeWatch.serverAnalysisOperationOwner === null
            && YoutubeWatch.isServerAnalysisRouteActive(session)
        ) {
            YoutubeWatch.runFinalServerAnalysisPoll(session);
        }
    }

    /**
     * Sends a status refresh only when the page still owns the same job/video.
     *
     * @returns Promise resolved after the refresh response is handled.
     */
    private static async refreshServerAnalysisStatus(): Promise<void> {
        const session = YoutubeWatch.serverAnalysisSession;
        const operation = session?.getPendingOperation() ?? null;
        YoutubeWatch.serverAnalysisPollTimerId = null;

        if (
            session === null
            || operation?.kind !== SERVER_ANALYSIS_OPERATION_KIND.Poll
            || !YoutubeWatch.isServerAnalysisRouteActive(session)
        ) {
            YoutubeWatch.cancelServerAnalysisSession('route-inactive');
            return;
        }
        await YoutubeWatch.executeServerAnalysisOperation(session, operation);
    }

    /**
     * Applies background acks to the content-owned polling lifecycle.
     *
     * @param response - Untyped ack from the background.
     * @param session - Active content-owned session that produced the request.
     * @param isFinalPoll - Whether a processing ack must end at the deadline.
     */
    private static handleServerAnalysisResponse(
        response: unknown,
        session: ServerAnalysisSession,
        isFinalPoll = false,
    ): void {
        if (session.isTerminal()) {
            return;
        }
        const videoId = session.getVideoId();
        if (
            !YoutubeWatch.isServerAnalysisRouteActive(session)
        ) {
            if (session === YoutubeWatch.serverAnalysisSession) {
                YoutubeWatch.cancelServerAnalysisSession('stale-response');
            }
            return;
        }
        if (!YoutubeWatch.isServerAnalysisResponse(response)) {
            ContentServerAnalysisLog.warn('runtime-ack-invalid', { videoId });
            YoutubeWatch.interruptServerAnalysisSession(
                session,
                SERVER_ANALYSIS_INTERRUPTION_REASON.RuntimeUnavailable,
            );
            return;
        }

        const ackStatus = response.ok
            ? response.status
            : SERVER_ANALYSIS_FAILED_ACK_LOG_STATUS;
        ContentServerAnalysisLog.info('runtime-ack', {
            videoId,
            status: ackStatus,
            jobId:
                response.ok && response.status === 'processing'
                    ? response.jobId
                    : undefined,
        });
        // The pending operation is still the poll that produced this ack:
        // `pinProcessing`/`takeExactResubmission` replace it further below.
        const isPollAck = session.getPendingOperation()?.kind
            === SERVER_ANALYSIS_OPERATION_KIND.Poll;
        if (isPollAck) {
            session.recordPollStatus(ackStatus, false);
            const interim = session.getPollSummary();
            if (
                interim !== null
                && interim.polls % DEBUG_LOG_POLL_SUMMARY_EVERY_POLLS === 0
            ) {
                YoutubeWatch.logPollSummary(session, interim, {
                    terminal: false,
                });
            }
        }

        if (!response.ok) {
            YoutubeWatch.completeServerAnalysisSession(
                session,
                'background-error',
            );
            return;
        }

        if (response.status === 'processing') {
            const pollPayload = session.pinProcessing(
                response.jobId,
                response.identity,
            );
            if (pollPayload === null) {
                YoutubeWatch.interruptServerAnalysisSession(
                    session,
                    SERVER_ANALYSIS_INTERRUPTION_REASON.RuntimeUnavailable,
                );
                return;
            }
            if (isFinalPoll) {
                YoutubeWatch.interruptServerAnalysisSession(
                    session,
                    SERVER_ANALYSIS_INTERRUPTION_REASON
                        .AnalysisDeadlineExceeded,
                );
                return;
            }
            if (
                session.isDeadlineReached()
                || YoutubeWatch.serverAnalysisFinalPollPending
            ) {
                YoutubeWatch.serverAnalysisFinalPollPending = true;
                return;
            }
            YoutubeWatch.scheduleServerAnalysisStatusRefresh({
                session,
                pollAfterSec: response.pollAfterSec,
            });
            return;
        }

        if (response.status === 'resubmit_required') {
            if (isFinalPoll || session.isDeadlineReached()) {
                YoutubeWatch.interruptServerAnalysisSession(
                    session,
                    SERVER_ANALYSIS_INTERRUPTION_REASON
                        .AnalysisDeadlineExceeded,
                );
                return;
            }
            // Snapshot first: a successful take releases the old job, and a
            // failed take leaves it for the interruption path to summarize.
            const resubmittedJob = session.getPollSummary();
            const request = session.takeExactResubmission();
            if (request === null) {
                YoutubeWatch.interruptServerAnalysisSession(
                    session,
                    SERVER_ANALYSIS_INTERRUPTION_REASON.RuntimeUnavailable,
                );
                return;
            }
            YoutubeWatch.logPollSummary(session, resubmittedJob, {
                terminal: true,
                reason: SERVER_ANALYSIS_RESUBMIT_POLL_REASON,
            });
            YoutubeWatch.clearServerAnalysisPolling(
                SERVER_ANALYSIS_RESUBMIT_POLL_REASON,
            );
            const operation = session.getPendingOperation();
            if (operation !== null) {
                void YoutubeWatch.executeServerAnalysisOperation(
                    session,
                    operation,
                );
            }
            return;
        }

        if (response.status === 'inactive') {
            YoutubeWatch.completeServerAnalysisSession(session, 'inactive');
            return;
        }
        YoutubeWatch.completeServerAnalysisSession(
            session,
            'terminal-response',
        );
    }

    /**
     * Sends one caption-independent provider readiness probe for a BYOK video.
     *
     * @param videoId - Video assigned to the locked BYOK route.
     */
    private static requestByokSetupPreflight(videoId: string): void {
        if (
            !shouldRequestByokSetupPreflight(
                YoutubeWatch.analysisModeForCurrentVideo,
                videoId,
                YoutubeWatch.byokPreflightVideoId,
            )
        ) {
            return;
        }
        YoutubeWatch.byokPreflightVideoId = videoId;
        try {
            const pending = browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.PREFLIGHT_BYOK_SETUP,
                payload: { videoId },
            });
            void pending.catch(() => {
                // The background owns setup status; caption capture remains independent.
            });
        } catch {
            // Reloaded content contexts cannot reach the replacement background.
        }
    }

    /**
     * Sends a local phase event without giving content access to backend HTTP.
     *
     * @param session - Active route session.
     * @param event - Safe local acquisition outcome.
     *
     * @returns Promise resolved after best-effort background delivery.
     */
    private static async sendServerAnalysisSessionEvent(
        session: ServerAnalysisSession,
        event: Exclude<
            ServerAnalysisSessionEventPayload['event'],
            | typeof SERVER_ANALYSIS_SESSION_EVENT.AnalysisInterrupted
            | typeof SERVER_ANALYSIS_SESSION_EVENT.CaptionsUnavailable
            | typeof SERVER_ANALYSIS_SESSION_EVENT.CaptionExtractionFailed
        >,
    ): Promise<void> {
        try {
            await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SERVER_ANALYSIS_SESSION_EVENT,
                payload: {
                    event,
                    sessionId: session.sessionId,
                    videoId: session.getVideoId(),
                },
            });
        } catch {
            // Background state is advisory; route cancellation remains content-owned.
        }
    }

    /**
     * Accepts only a durable acknowledgement from the background event handler.
     *
     * @param response - Opaque runtime acknowledgement.
     *
     * @returns Whether background accepted and persisted the terminal event.
     */
    private static isTerminalEventDeliveryAck(response: unknown): boolean {
        return (
            response !== null
            && typeof response === 'object'
            && Reflect.get(response, 'ok') === true
        );
    }

    /**
     * Rejects delivery work after navigation, acknowledgement, or cancellation.
     *
     * @param session - Terminal session expected to own the pending event.
     *
     * @returns Whether the same terminal route still needs delivery.
     */
    private static isTerminalEventDeliveryCurrent(
        session: ServerAnalysisSession,
    ): boolean {
        return (
            session === YoutubeWatch.serverAnalysisSession
            && session.isTerminal()
            && session.getPendingTerminalEvent() !== null
            && !session.getTerminalEventDeliverySignal().aborted
            && session.getVideoId() === YoutubeWatch.currentVideoId
        );
    }

    /**
     * Bounds one terminal-event acknowledgement and wakes on route cancellation.
     *
     * @param session - Terminal route retaining the event.
     * @param event - Safe local terminal event without captions or server data.
     *
     * @returns Durable ack, retryable failure, or route cancellation.
     */
    private static async waitForTerminalEventDelivery(
        session: ServerAnalysisSession,
        event: ServerAnalysisTerminalEvent,
    ): Promise<ServerAnalysisTerminalEventDeliveryOutcome> {
        const signal = session.getTerminalEventDeliverySignal();
        if (signal.aborted) {
            return { status: CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled };
        }
        return new Promise((resolve) => {
            let settled = false;
            // Forward-declared: `finish` below must clear the eventual timer
            // and remove the eventual abort listener, both of which close
            // over `finish` themselves, so the three cannot be declared in
            // reference order.
            let timeoutId: number;
            let onAbort: () => void;
            const finish = (
                outcome: ServerAnalysisTerminalEventDeliveryOutcome,
            ): void => {
                if (settled) {
                    return;
                }
                settled = true;
                window.clearTimeout(timeoutId);
                signal.removeEventListener('abort', onAbort);
                resolve(outcome);
            };
            onAbort = (): void => {
                finish({ status: CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled });
            };
            timeoutId = window.setTimeout(() => {
                finish({
                    status: CONTENT_RUNTIME_OUTCOME_STATUS.Failed,
                    reason: CONTENT_RUNTIME_FAILURE_REASON.WatchdogTimeout,
                });
            }, SERVER_ANALYSIS_RUNTIME_MESSAGE_TIMEOUT_MS);
            signal.addEventListener('abort', onAbort, { once: true });

            try {
                const pending = browser.runtime.sendMessage({
                    type: TOPSKIP_MESSAGE.SERVER_ANALYSIS_SESSION_EVENT,
                    payload: {
                        ...event,
                        sessionId: session.sessionId,
                        videoId: session.getVideoId(),
                    },
                });
                void pending.then(
                    (response: unknown) => {
                        finish(
                            YoutubeWatch.isTerminalEventDeliveryAck(response)
                                ? {
                                    status:
                                            CONTENT_RUNTIME_OUTCOME_STATUS
                                                .Acknowledged,
                                }
                                : {
                                    status:
                                            CONTENT_RUNTIME_OUTCOME_STATUS
                                                .Failed,
                                    reason:
                                            CONTENT_RUNTIME_FAILURE_REASON
                                                .InvalidAck,
                                },
                        );
                    },
                    () => {
                        finish({
                            status: CONTENT_RUNTIME_OUTCOME_STATUS.Failed,
                            reason:
                                CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected,
                        });
                    },
                );
            } catch {
                finish({
                    status: CONTENT_RUNTIME_OUTCOME_STATUS.Failed,
                    reason: CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected,
                });
            }
        });
    }

    /**
     * Schedules one bounded retry while retaining the terminal event on exhaustion.
     *
     * @param session - Terminal route retaining the event.
     * @param failureReason - Safe transport classification for diagnostics.
     */
    private static scheduleTerminalEventDeliveryRetry(
        session: ServerAnalysisSession,
        failureReason: Exclude<
            ServerAnalysisTerminalEventDeliveryOutcome,
            | { status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Acknowledged }
            | { status: typeof CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled }
        >['reason'],
    ): void {
        if (!YoutubeWatch.isTerminalEventDeliveryCurrent(session)) {
            return;
        }
        const retry = session.takeTerminalEventDeliveryRetry();
        const event = session.getPendingTerminalEvent();
        if (retry === null || event === null) {
            ContentServerAnalysisLog.warn('terminal-event-delivery-exhausted', {
                videoId: session.getVideoId(),
                event: event?.event,
                reason: failureReason,
            });
            return;
        }
        ContentServerAnalysisLog.warn('terminal-event-retry-scheduled', {
            videoId: session.getVideoId(),
            event: event.event,
            retryNumber: retry.retryNumber,
            retryAfterMs: retry.retryAfterMs,
            reason: failureReason,
        });
        const timerId = window.setTimeout(() => {
            if (
                YoutubeWatch.terminalEventRetryTimer?.session !== session
                || YoutubeWatch.terminalEventRetryTimer.timerId !== timerId
            ) {
                return;
            }
            YoutubeWatch.terminalEventRetryTimer = null;
            void YoutubeWatch.deliverPendingTerminalEvent(session);
        }, retry.retryAfterMs);
        YoutubeWatch.terminalEventRetryTimer = { session, timerId };
    }

    /**
     * Delivers one retained terminal event through an ownership-safe attempt.
     *
     * @param session - Terminal route retaining the event.
     *
     * @returns Promise resolved after ack or recovery scheduling.
     */
    private static async deliverPendingTerminalEvent(
        session: ServerAnalysisSession,
    ): Promise<void> {
        const event = session.getPendingTerminalEvent();
        if (
            event === null
            || !YoutubeWatch.isTerminalEventDeliveryCurrent(session)
            || YoutubeWatch.terminalEventDeliveryOwner !== null
            || YoutubeWatch.terminalEventRetryTimer !== null
        ) {
            return;
        }
        YoutubeWatch.terminalEventDeliveryAttemptSequence += 1;
        const attemptId = YoutubeWatch.terminalEventDeliveryAttemptSequence;
        YoutubeWatch.terminalEventDeliveryOwner = { session, attemptId };
        ContentServerAnalysisLog.info('terminal-event-delivery-sent', {
            videoId: session.getVideoId(),
            event: event.event,
            attemptId,
        });
        const outcome = await YoutubeWatch.waitForTerminalEventDelivery(
            session,
            event,
        );
        if (
            YoutubeWatch.terminalEventDeliveryOwner?.session === session
            && YoutubeWatch.terminalEventDeliveryOwner.attemptId === attemptId
        ) {
            YoutubeWatch.terminalEventDeliveryOwner = null;
        }
        if (
            outcome.status === CONTENT_RUNTIME_OUTCOME_STATUS.Cancelled
            || !YoutubeWatch.isTerminalEventDeliveryCurrent(session)
        ) {
            return;
        }
        if (outcome.status === CONTENT_RUNTIME_OUTCOME_STATUS.Acknowledged) {
            if (session.acknowledgeTerminalEventDelivery()) {
                ContentServerAnalysisLog.info(
                    'terminal-event-delivery-acknowledged',
                    {
                        videoId: session.getVideoId(),
                        event: event.event,
                    },
                );
            }
            return;
        }
        YoutubeWatch.scheduleTerminalEventDeliveryRetry(
            session,
            outcome.reason,
        );
    }

    /**
     * Replenishes exhausted delivery only when a live worker probes this bundle.
     */
    private static resumePendingTerminalEventDelivery(): void {
        const session = YoutubeWatch.serverAnalysisSession;
        if (
            session === null
            || YoutubeWatch.terminalEventDeliveryOwner !== null
            || YoutubeWatch.terminalEventRetryTimer !== null
            || !YoutubeWatch.isTerminalEventDeliveryCurrent(session)
            || !session.restartTerminalEventDeliveryRetries()
        ) {
            return;
        }
        const event = session.getPendingTerminalEvent();
        ContentServerAnalysisLog.info('terminal-event-delivery-resumed', {
            videoId: session.getVideoId(),
            event: event?.event,
        });
        void YoutubeWatch.deliverPendingTerminalEvent(session);
    }

    /**
     * Captures captions before the first Server request and retains them for recovery.
     *
     * @param session - Active cancellable route session.
     * @param video - Bound player used only for an optional duration hint.
     * @param videoId - Watch video owned by the session.
     *
     * @returns Promise resolved after the request or local terminal outcome.
     */
    private static async captureAndRequestServerAnalysis(
        session: ServerAnalysisSession,
        video: HTMLVideoElement,
        videoId: string,
    ): Promise<void> {
        void YoutubeWatch.sendServerAnalysisSessionEvent(
            session,
            SERVER_ANALYSIS_SESSION_EVENT.AcquisitionStarted,
        );
        WatchCaptions.preparePageBridge();
        const capture = await WatchCaptions.capture({
            videoId,
            signal: session.signal,
        });
        if (
            session !== YoutubeWatch.serverAnalysisSession
            || session.signal.aborted
            || capture.status === 'cancelled'
        ) {
            return;
        }
        if (capture.status === 'failed') {
            const eventName = capture.failure.reason
                === CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable
                ? SERVER_ANALYSIS_SESSION_EVENT.CaptionsUnavailable
                : SERVER_ANALYSIS_SESSION_EVENT.CaptionExtractionFailed;
            const event: ServerAnalysisTerminalEvent = {
                event: eventName,
            };
            YoutubeWatch.completeServerAnalysisSessionWithEvent(
                session,
                event,
                'caption-acquisition-failed',
            );
            return;
        }

        const retained = session.acceptCaptions(
            capture.payload,
            video.duration,
        );
        if (retained === null) {
            YoutubeWatch.completeServerAnalysisSessionWithEvent(
                session,
                {
                    event: SERVER_ANALYSIS_SESSION_EVENT
                        .CaptionExtractionFailed,
                },
                'caption-validation-failed',
            );
            return;
        }

        const operation = session.getPendingOperation();
        if (operation === null) {
            YoutubeWatch.interruptServerAnalysisSession(
                session,
                SERVER_ANALYSIS_INTERRUPTION_REASON.RuntimeUnavailable,
            );
            return;
        }
        await YoutubeWatch.executeServerAnalysisOperation(session, operation);
    }

    /**
     * Starts one capture-owned Server session without waiting for playback or duration.
     *
     * @param video - Active watch player element.
     * @param videoId - Current watch video id.
     *
     * @returns Deduplicated route outcome for development diagnostics.
     */
    private static requestServerAnalysis(
        video: HTMLVideoElement,
        videoId: string,
    ): 'already-requested' | 'server-request' {
        if (YoutubeWatch.serverAnalysisSession !== null) {
            return 'already-requested';
        }

        YoutubeWatch.clearTerminalEventDelivery('new-session', null);
        const session = ServerAnalysisSession.create(videoId);
        YoutubeWatch.serverAnalysisSession = session;
        DebugLogClient.log(
            DEBUG_LOG_EVENT.AnalysisRequested,
            { route: ANALYSIS_MODE.Server },
            { video: videoId, session: session.sessionId },
        );
        YoutubeWatch.scheduleServerAnalysisDeadline(session);
        void YoutubeWatch.captureAndRequestServerAnalysis(
            session,
            video,
            videoId,
        );
        return 'server-request';
    }

    /**
     * Emits route state only when a meaningful watch prerequisite changes.
     *
     * @param input - Current video identity, prerequisite state, and outcome.
     * @param input.videoId - Current watch video id, or `null` off watch.
     * @param input.outcome - Routing outcome reached for this evaluation.
     * @param input.hasVideo - Whether a bound `<video>` element is present.
     * @param input.enabled - Whether TopSkip is currently enabled.
     * @param input.analysisMode - Route assigned to the current video, if any.
     */
    private static logServerAnalysisRoute(input: {
        videoId: string | null;
        outcome: string;
        hasVideo: boolean;
        enabled?: boolean;
        analysisMode?: AnalysisMode;
    }): void {
        const key = [
            input.videoId ?? 'none',
            input.outcome,
            String(input.hasVideo),
            String(input.enabled),
            input.analysisMode ?? 'unknown',
        ].join('|');
        if (key === YoutubeWatch.serverAnalysisRouteLogKey) {
            return;
        }
        YoutubeWatch.serverAnalysisRouteLogKey = key;
        ContentServerAnalysisLog.info('route-decision', input);
        DebugLogClient.log(
            DEBUG_LOG_EVENT.RouteDecision,
            {
                route: input.analysisMode ?? CONTENT_LIFECYCLE_TOKEN.NoRoute,
                decision: input.outcome,
            },
            { video: input.videoId ?? undefined },
        );
    }

    /**
     * Re-binds or unbinds the video element after navigation or DOM changes.
     */
    private static syncVideoBinding(): void {
        if (!YoutubeWatch.shouldActivateForPage()) {
            YoutubeWatch.logServerAnalysisRoute({
                videoId: null,
                outcome: 'page-inactive',
                hasVideo: false,
            });
            if (YoutubeWatch.currentVideoId !== null) {
                YoutubeWatch.resetForNewVideo(null);
            }
            return;
        }

        const vid = YoutubeWatch.getWatchVideoId();
        const isNewVideo = vid !== YoutubeWatch.currentVideoId;

        if (isNewVideo) {
            YoutubeWatch.resetForNewVideo(vid);
        }

        const { prefs } = YoutubeWatch;
        if (prefs === null) {
            YoutubeWatch.logServerAnalysisRoute({
                videoId: vid,
                outcome: 'waiting-for-prefs',
                hasVideo: false,
            });
            return;
        }
        if (!prefs.enabled) {
            YoutubeWatch.deactivateDisabledRoute();
            YoutubeWatch.logServerAnalysisRoute({
                videoId: vid,
                outcome: 'disabled',
                hasVideo: false,
                enabled: prefs.enabled,
                analysisMode: prefs.analysisMode,
            });
            return;
        }

        const video = YoutubeWatch.getMainVideo();

        if (!video) {
            YoutubeWatch.logServerAnalysisRoute({
                videoId: vid,
                outcome: 'waiting-for-video',
                hasVideo: false,
            });
            return;
        }

        const isVideoElementSwap = !isNewVideo && YoutubeWatch.boundVideo !== video;
        // A deferred first bind (prefs arrived after the initial sync pass)
        // has no previous element, so it must not read as a player swap.
        const hadBoundVideo = YoutubeWatch.boundVideo !== null;
        YoutubeWatch.bindVideo(video);
        if (isVideoElementSwap && hadBoundVideo) {
            DebugLogClient.log(
                DEBUG_LOG_EVENT.VideoSwapped,
                { reason: CONTENT_LIFECYCLE_TOKEN.ElementReplaced },
                YoutubeWatch.debugLogIds(),
            );
        }

        YoutubeWatch.analysisModeForCurrentVideo = resolveAnalysisModeForCurrentVideo(
            YoutubeWatch.analysisModeForCurrentVideo,
            prefs,
        );
        const analysisMode = YoutubeWatch.analysisModeForCurrentVideo;
        if (analysisMode === null) {
            YoutubeWatch.logServerAnalysisRoute({
                videoId: vid,
                outcome: 'disabled',
                hasVideo: true,
                enabled: prefs.enabled,
                analysisMode: prefs.analysisMode,
            });
            YoutubeWatch.deactivateDisabledRoute();
            return;
        }

        if (analysisMode === ANALYSIS_MODE.Server) {
            if (vid !== null && shouldUseServerAnalysis(prefs)) {
                const outcome = YoutubeWatch.requestServerAnalysis(video, vid);
                YoutubeWatch.logServerAnalysisRoute({
                    videoId: vid,
                    outcome,
                    hasVideo: true,
                    enabled: prefs.enabled,
                    analysisMode,
                });
            } else {
                YoutubeWatch.logServerAnalysisRoute({
                    videoId: vid,
                    outcome: 'server-inactive',
                    hasVideo: true,
                    enabled: prefs.enabled,
                    analysisMode,
                });
            }
            return;
        }

        YoutubeWatch.logServerAnalysisRoute({
            videoId: vid,
            outcome: 'byok',
            hasVideo: true,
            enabled: prefs.enabled,
            analysisMode,
        });

        if (vid !== null) {
            YoutubeWatch.requestByokSetupPreflight(vid);
        }
        WatchCaptions.preparePageBridge();
        if (vid !== null && YoutubeWatch.captionScheduledVideoId !== vid) {
            YoutubeWatch.captionScheduledVideoId = vid;
            WatchCaptions.scheduleForVideoId(vid, 'video-id-change');
            return;
        }

        if (isVideoElementSwap) {
            WatchCaptions.scheduleForVideoId(vid, 'video-element-ready');
        }
    }

    /**
     * Narrows an untrusted runtime reply before it may control route selection.
     *
     * @param response - Opaque GET_PREFS acknowledgement.
     *
     * @returns Valid preferences or `null` when another read is required.
     */
    private static parsePrefsResponse(
        response: unknown,
    ): UserPreferences | null {
        if (
            response === null
            || typeof response !== 'object'
            || Reflect.get(response, 'ok') !== true
        ) {
            return null;
        }
        const parsed = v.safeParse(
            userPreferencesSchema,
            Reflect.get(response, 'prefs'),
        );
        return parsed.success ? parsed.output : null;
    }

    /**
     * Reads the logging switch carried by the GET_PREFS reply. A missing or
     * malformed flag reads as off so a mismatched background can never turn
     * logging on by accident.
     *
     * @param response - Opaque GET_PREFS acknowledgement.
     *
     * @returns Whether debug logging is on.
     */
    private static parseDebugLogEnabled(response: unknown): boolean {
        if (response === null || typeof response !== 'object') {
            return false;
        }
        return Reflect.get(response, 'debugLogEnabled') === true;
    }

    /**
     * Clears the watchdog owned by the current logical preferences read.
     */
    private static clearPrefsRequestTimeout(): void {
        if (YoutubeWatch.prefsRequestTimeoutTimerId !== null) {
            window.clearTimeout(YoutubeWatch.prefsRequestTimeoutTimerId);
        }
        YoutubeWatch.prefsRequestTimeoutTimerId = null;
    }

    /**
     * Clears a delayed retry after valid state or context disposal.
     */
    private static clearPrefsRetry(): void {
        if (YoutubeWatch.prefsRetryTimerId !== null) {
            window.clearTimeout(YoutubeWatch.prefsRetryTimerId);
        }
        YoutubeWatch.prefsRetryTimerId = null;
    }

    /**
     * Invalidates pending ownership so its eventual reply cannot mutate state.
     */
    private static invalidatePrefsLoading(): void {
        YoutubeWatch.clearPrefsRequestTimeout();
        YoutubeWatch.clearPrefsRetry();
        YoutubeWatch.activePrefsRequestId = null;
    }

    /**
     * Stops all preferences recovery when this content context is replaced.
     */
    private static stopPrefsLoading(): void {
        YoutubeWatch.prefsLoadingActive = false;
        YoutubeWatch.invalidatePrefsLoading();
    }

    /**
     * Releases one request only if it still owns the latest generation.
     *
     * @param requestId - Generation captured before runtime messaging.
     *
     * @returns Whether this completion may advance preferences state.
     */
    private static finishPrefsRequest(requestId: number): boolean {
        if (
            !YoutubeWatch.prefsLoadingActive
            || YoutubeWatch.activePrefsRequestId !== requestId
        ) {
            return false;
        }
        YoutubeWatch.clearPrefsRequestTimeout();
        YoutubeWatch.activePrefsRequestId = null;
        return true;
    }

    /**
     * Schedules another bounded read while no valid snapshot has arrived.
     *
     * @param reason - Safe classification for development diagnostics.
     */
    private static schedulePrefsRetry(reason: ContentPrefsRetryReason): void {
        if (
            !YoutubeWatch.prefsLoadingActive
            || YoutubeWatch.prefs !== null
            || YoutubeWatch.activePrefsRequestId !== null
            || YoutubeWatch.prefsRetryTimerId !== null
        ) {
            return;
        }
        ContentServerAnalysisLog.warn('prefs-load-retry-scheduled', {
            reason,
            retryAfterMs: CONTENT_PREFS_RETRY_DELAY_MS,
        });
        YoutubeWatch.prefsRetryTimerId = window.setTimeout(() => {
            YoutubeWatch.prefsRetryTimerId = null;
            YoutubeWatch.loadPrefsFromBackground();
        }, CONTENT_PREFS_RETRY_DELAY_MS);
    }

    /**
     * Converts a rejected or timed-out owned read into a delayed retry.
     *
     * @param requestId - Generation that observed the transport failure.
     * @param reason - Safe retry classification.
     */
    private static handlePrefsRequestFailure(
        requestId: number,
        reason: ContentPrefsRetryReason,
    ): void {
        if (!YoutubeWatch.finishPrefsRequest(requestId)) {
            return;
        }
        YoutubeWatch.schedulePrefsRetry(reason);
    }

    /**
     * Reads initial preferences until a valid response or broadcast wins.
     */
    private static loadPrefsFromBackground(): void {
        if (
            !YoutubeWatch.prefsLoadingActive
            || YoutubeWatch.prefs !== null
            || YoutubeWatch.activePrefsRequestId !== null
            || YoutubeWatch.prefsRetryTimerId !== null
        ) {
            return;
        }

        YoutubeWatch.prefsRequestSequence += 1;
        const requestId = YoutubeWatch.prefsRequestSequence;
        YoutubeWatch.activePrefsRequestId = requestId;
        YoutubeWatch.prefsRequestTimeoutTimerId = window.setTimeout(() => {
            YoutubeWatch.handlePrefsRequestFailure(
                requestId,
                CONTENT_RUNTIME_FAILURE_REASON.WatchdogTimeout,
            );
        }, CONTENT_PREFS_REQUEST_TIMEOUT_MS);

        try {
            const pending = browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.GET_PREFS,
            });
            void pending.then(
                (response: unknown) => {
                    if (!YoutubeWatch.finishPrefsRequest(requestId)) {
                        return;
                    }
                    const prefs = YoutubeWatch.parsePrefsResponse(response);
                    if (prefs === null) {
                        YoutubeWatch.schedulePrefsRetry(
                            CONTENT_RUNTIME_FAILURE_REASON.InvalidResponse,
                        );
                        return;
                    }
                    // The switch must be known before the first route
                    // decision so nothing below is dropped as "state unknown".
                    DebugLogClient.applyState(
                        YoutubeWatch.parseDebugLogEnabled(response),
                    );
                    YoutubeWatch.prefs = prefs;
                    ContentServerAnalysisLog.info('prefs-loaded', {
                        enabled: prefs.enabled,
                        analysisMode: prefs.analysisMode,
                    });
                    DebugLogClient.log(
                        DEBUG_LOG_EVENT.PrefsReceived,
                        { reason: PREFS_RECEIVED_REASON.Bootstrap },
                        YoutubeWatch.debugLogIds(),
                    );
                    YoutubeWatch.syncVideoBinding();
                },
                () => {
                    YoutubeWatch.handlePrefsRequestFailure(
                        requestId,
                        CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected,
                    );
                },
            );
        } catch {
            YoutubeWatch.handlePrefsRequestFailure(
                requestId,
                CONTENT_RUNTIME_FAILURE_REASON.RuntimeRejected,
            );
        }
    }

    /**
     * Starts a fresh recovery lifecycle for this content context.
     */
    private static startPrefsLoading(): void {
        YoutubeWatch.invalidatePrefsLoading();
        YoutubeWatch.prefs = null;
        YoutubeWatch.prefsLoadingActive = true;
        YoutubeWatch.loadPrefsFromBackground();
    }

    /**
     * Logs one refused delivery with its stable cause.
     *
     * @param cause - Why the blocks were refused.
     * @param count - Delivered block count.
     * @param videoId - Video id named by the message.
     * @param sessionId - Session id named by the message, when any.
     */
    private static logBlocksRejected(
        cause: PromoBlocksRejectionCause,
        count: number,
        videoId: string,
        sessionId: string | undefined,
    ): void {
        DebugLogClient.log(
            DEBUG_LOG_EVENT.BlocksRejected,
            { cause, count },
            { video: videoId, session: sessionId },
        );
    }

    /**
     * Applies promo blocks delivered from the background for the active video.
     *
     * @param message Runtime message payload
     */
    private static onPromoBlocksMessage(message: unknown): void {
        const m = pickMessage(TOPSKIP_MESSAGE.PROMO_BLOCKS_DETECTED, message);
        if (!m) {
            return;
        }
        const { videoId, promoBlocks } = m;
        const messageSessionId = 'sessionId' in m ? m.sessionId : undefined;
        const rejectionCause = explainPromoBlocksRejection({
            currentVideoId: YoutubeWatch.currentVideoId,
            messageVideoId: videoId,
            source: m.source,
            enabled: YoutubeWatch.prefs?.enabled === true,
            analysisMode: YoutubeWatch.analysisModeForCurrentVideo,
            activeSessionId:
                YoutubeWatch.serverAnalysisSession?.sessionId ?? null,
            ...(messageSessionId !== undefined ? { messageSessionId } : {}),
        });
        if (rejectionCause !== null) {
            YoutubeWatch.logBlocksRejected(
                rejectionCause,
                promoBlocks.length,
                videoId,
                messageSessionId,
            );
            return;
        }
        if (m.source !== PROMO_DETECTION_SOURCE.LocalProvider) {
            const session = YoutubeWatch.serverAnalysisSession;
            if (session === null || !session.acceptTerminalDelivery()) {
                YoutubeWatch.logBlocksRejected(
                    PROMO_BLOCKS_REJECTION_CAUSE.DuplicateTerminal,
                    promoBlocks.length,
                    videoId,
                    messageSessionId,
                );
                return;
            }
        }
        DebugLogClient.log(
            DEBUG_LOG_EVENT.BlocksReceived,
            {
                count: promoBlocks.length,
                blocks: formatPromoBlockTimings(promoBlocks),
                reason: m.source,
            },
            YoutubeWatch.debugLogIds(),
        );
        YoutubeWatch.promoBlocks = promoBlocks;
        YoutubeWatch.firedPromoBlockStartKeys.clear();
        YoutubeWatch.lastSkipSuppressionKey = null;
    }

    /**
     * Updates `enabled` when the background broadcasts PREFS_UPDATED.
     *
     * @param message Runtime message payload.
     */
    private static onPrefsUpdatedMessage(message: unknown): void {
        const m = pickMessage(TOPSKIP_MESSAGE.PREFS_UPDATED, message);
        if (!m) {
            return;
        }
        YoutubeWatch.invalidatePrefsLoading();
        const previousPrefs = YoutubeWatch.prefs;
        YoutubeWatch.prefs = m.prefs;
        DebugLogClient.log(
            DEBUG_LOG_EVENT.PrefsReceived,
            { reason: PREFS_RECEIVED_REASON.Broadcast },
            YoutubeWatch.debugLogIds(),
        );
        if (!m.prefs.enabled) {
            YoutubeWatch.deactivateDisabledRoute();
            YoutubeWatch.syncVideoBinding();
            return;
        }

        const replacesActiveAnalysisMode = previousPrefs?.enabled === true
            && previousPrefs.analysisMode !== m.prefs.analysisMode;
        if (replacesActiveAnalysisMode) {
            YoutubeWatch.releaseAnalysisRoute(
                WATCH_CAPTION_CANCEL_REASON.AnalysisModeChanged,
            );
        }
        YoutubeWatch.syncVideoBinding();
    }

    /**
     * Drops the current video's analysis ownership while keeping the player
     * bound, so the next binding pass starts a fresh route for the same video.
     *
     * @param reason - Why the route is released, for capture diagnostics.
     */
    private static releaseAnalysisRoute(reason: string): void {
        YoutubeWatch.cancelServerAnalysisSession(reason);
        WatchCaptions.cancel(reason);
        YoutubeWatch.serverAnalysisRouteLogKey = null;
        YoutubeWatch.lastTime = YoutubeWatch.boundVideo?.currentTime ?? 0;
        YoutubeWatch.isSeeking = false;
        YoutubeWatch.clearAnalysisState();
    }

    /**
     * Restarts analysis for the bound video after the user asked the popup to
     * retry. A disabled or inactive page has no route to restart, so it stays
     * inert instead of binding the player on the popup's behalf.
     *
     * @returns Whether a new analysis route was started.
     */
    private static retryAnalysis(): RetryAnalysisResponse {
        const canRestart = YoutubeWatch.prefs?.enabled === true
            && YoutubeWatch.currentVideoId !== null
            && YoutubeWatch.shouldActivateForPage();
        if (!canRestart) {
            return { ok: true, restarted: false };
        }
        YoutubeWatch.releaseAnalysisRoute(WATCH_CAPTION_CANCEL_REASON.UserRetry);
        YoutubeWatch.syncVideoBinding();
        return { ok: true, restarted: true };
    }

    /**
     * Reads the player position for the popup timeline. Reading the clock is
     * not a player binding, but ads report their own clock, so the position
     * is withheld while one plays.
     *
     * @returns Current watch video id with its position and duration.
     */
    private static getPlaybackPosition(): PlaybackPositionResponse {
        const videoId = YoutubeWatch.shouldActivateForPage()
            ? YoutubeWatch.getWatchVideoId()
            : null;
        const video = videoId === null ? null : YoutubeWatch.getMainVideo();
        if (video === null || YoutubeWatch.isLikelyAdPlaying()) {
            return {
                ok: true,
                videoId,
                currentTimeSec: null,
                durationSec: null,
            };
        }
        const hasDuration = Number.isFinite(video.duration) && video.duration > 0;
        return {
            ok: true,
            videoId,
            currentTimeSec: Number.isFinite(video.currentTime)
                ? Math.max(0, video.currentTime)
                : null,
            durationSec: hasDuration ? video.duration : null,
        };
    }

    /**
     * Applies the background's logging on/off push. Only collector state
     * changes: logging never binds the player, wakes the bridge, or starts a
     * capture by itself.
     *
     * @param message - Runtime message already matched by type.
     */
    private static onDebugLogStateUpdatedMessage(message: unknown): void {
        if (message === null || typeof message !== 'object') {
            return;
        }
        const enabled: unknown = Reflect.get(message, 'enabled');
        if (typeof enabled === 'boolean') {
            DebugLogClient.applyState(enabled);
        }
    }

    /**
     * Wires SPA hooks, video binding, and runtime messaging for prefs.
     *
     * @returns Cleanup callback for replacement content bundles.
     */
    static init(): () => void {
        ContentServerAnalysisLog.info('content-initialized', {
            videoId: YoutubeWatch.getWatchVideoId(),
            version: getExtensionBuildLabel(),
        });
        YoutubeWatch.startPrefsLoading();
        // `runtime.onMessage` replies reach the sender only when the listener
        // returns a Promise (or `true` plus `sendResponse`); the polyfill
        // treats a plain object as "no reply", and the background gates
        // Server analysis and wake accounting on these two replies.
        const onRuntimeMessage = (message: unknown): unknown => {
            switch (readRuntimeMessageType(message)) {
                case TOPSKIP_MESSAGE.CONTENT_ROUTE_STATUS:
                    return Promise.resolve(
                        YoutubeWatch.getContentRouteStatus(),
                    );
                case TOPSKIP_MESSAGE.CONTENT_SCRIPT_READY: {
                    YoutubeWatch.resumePendingTerminalEventDelivery();
                    const ack: ContentScriptReadyResponse = {
                        ok: true,
                        protocolVersion: CONTENT_SCRIPT_PROTOCOL_VERSION,
                        extensionVersion:
                            browser.runtime.getManifest().version,
                    };
                    return Promise.resolve(ack);
                }
                case TOPSKIP_MESSAGE.GET_PLAYBACK_POSITION:
                    return Promise.resolve(YoutubeWatch.getPlaybackPosition());
                case TOPSKIP_MESSAGE.RETRY_ANALYSIS:
                    return Promise.resolve(YoutubeWatch.retryAnalysis());
                case TOPSKIP_MESSAGE.DEBUG_LOG_STATE_UPDATED:
                    // Acknowledged with a Promise so the broadcaster's
                    // `tabs.sendMessage` settles cleanly on every tab.
                    YoutubeWatch.onDebugLogStateUpdatedMessage(message);
                    return Promise.resolve({ ok: true });
                default:
                    YoutubeWatch.onPrefsUpdatedMessage(message);
                    YoutubeWatch.onPromoBlocksMessage(message);
                    return undefined;
            }
        };
        browser.runtime.onMessage.addListener(onRuntimeMessage);

        YoutubeWatch.syncVideoBinding();

        const onNav = (): void => {
            YoutubeWatch.syncVideoBinding();
        };

        window.addEventListener('popstate', onNav);
        window.addEventListener('yt-navigate-finish', onNav);

        const pollIntervalId = globalThis.setInterval(() => {
            YoutubeWatch.syncVideoBinding();
        }, VIDEO_BINDING_POLL_INTERVAL_MS);

        return (): void => {
            // Queued events leave before the context is replaced; the runtime
            // is still alive on this path (unlike the orphan teardown).
            void DebugLogClient.flushNow();
            YoutubeWatch.stopPrefsLoading();
            globalThis.clearInterval(pollIntervalId);
            window.removeEventListener('popstate', onNav);
            window.removeEventListener('yt-navigate-finish', onNav);
            try {
                browser.runtime.onMessage.removeListener(onRuntimeMessage);
            } catch {
                // Reloaded extension contexts can no longer access runtime APIs.
            }
            YoutubeWatch.cancelServerAnalysisSession('content-replaced');
            YoutubeWatch.unbindVideo();
            WatchCaptions.dispose();
            DebugLogClient.dispose();
        };
    }
}
