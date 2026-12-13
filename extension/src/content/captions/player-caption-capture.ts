/**
 * @file Coordinates player-mediated caption capture from the content script:
 * bridge activation, page-message handling, empty-body reload recovery, and
 * bounded diagnostics.
 */

import { parseTranscriptJson3 } from '@topskip/common/captions/transcript-json3';

import {
    createCaptureSession,
    shouldIgnoreCapturedTimedtext,
} from '@/content/captions/caption-capture-state';
import { CaptionPageBridgeClient } from '@/content/captions/caption-page-bridge-client';
import {
    CAPTION_PAGE_BRIDGE_COMMAND,
    CAPTION_PAGE_BRIDGE_COMMAND_TIMEOUT_MS,
    CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE,
    CAPTION_PAGE_BRIDGE_EVENT,
    CAPTION_PAGE_BRIDGE_SOURCE,
} from '@/content/captions/caption-page-bridge-contract';
import {
    CaptureDiagnostics,
    PAGE_DIAGNOSTIC_STAGE_PREFIX,
} from '@/content/captions/capture-diagnostics';
import { contentLog } from '@/content/content-log';
import { DebugLogClient } from '@/content/debug-log-client';
import browser from '@/shared/browser';
import { CAPTION_CAPTURE_VERBOSE_LOGS } from '@/shared/constants';
import { formatLogStage } from '@/shared/log-fields';
import {
    CAPTION_CAPTURE_FAILURE_REASON,
    TOPSKIP_MESSAGE,
    type CaptionCaptureFailureReason,
} from '@/shared/messages';

import type {
    CaptionCaptureFailure,
    CaptionCaptureInput,
    CaptionCaptureResult,
    CaptionCaptureSession,
    CapturedTimedtextUrlShape,
    CapturedTimedtextPayload,
} from '@/content/captions/caption-capture-types';

/**
 * Default capture budget when a caller does not override it. Kept well
 * under {@link CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS} so the MAIN lease never
 * expires mid-capture; exported so tests can assert that relationship
 * directly instead of hardcoding the number.
 */
export const DEFAULT_CAPTURE_TIMEOUT_MS = 15_000;
const ACTIVATION_RETRY_DELAY_MS = 250;
const SILENCE_RETRY_DELAY_MS = 1_500;
const TRACKS_PENDING_BUDGET_MS = 3_000;

/**
 * Wall-clock time activation may spend on a *visible* watch player that keeps
 * answering `player-not-ready`. Every millisecond the tab is visible counts —
 * the Activate round trips as well as the gaps between them — so the budget
 * is a real deadline rather than a retry count that each slow round trip
 * stretches. Hidden time never counts: a background tab loads no media at
 * all, so polling it would only burn the budget. Long pre-roll ads are the
 * reason this is minutes rather than seconds.
 */
export const ACTIVATION_VISIBLE_BUDGET_MS = 120_000;

/**
 * Document event that reports a tab moving between foreground and background.
 */
const VISIBILITY_CHANGE_EVENT = 'visibilitychange';

/**
 * `document.visibilityState` value for a tab the user cannot see.
 */
const HIDDEN_VISIBILITY_STATE = 'hidden';

/**
 * Diagnostic reason recorded when activation parks on tab visibility.
 */
const HIDDEN_DEFERRAL_REASON = 'hidden';

/**
 * Reloads spent on empty bodies that *did* carry a `pot` token. Those are the
 * only empties that mean "YouTube had everything it needed and still returned
 * nothing", so they are the ones worth a bounded budget. Empties without a
 * token are premature requests and never consume it.
 */
export const MAX_POT_EMPTY_BODY_RELOADS = 3;

/**
 * First gap between an empty body and the reload it triggers. YouTube mints
 * the `pot` token roughly 150 ms after the player's first timedtext request,
 * so reloading immediately only produces another tokenless miss.
 */
export const EMPTY_BODY_RELOAD_BASE_DELAY_MS = 250;

/**
 * Ceiling for the doubling reload gap; the capture timeout bounds the total.
 */
export const EMPTY_BODY_RELOAD_MAX_DELAY_MS = 2_000;

/**
 * Reason recorded on the single `reload-skipped` line a session emits once
 * {@link MAX_POT_EMPTY_BODY_RELOADS} is spent, so an exhausted budget is
 * visible in the debug log instead of looking like silence.
 */
const RELOAD_BUDGET_SKIP_REASON = 'budget';

const EMPTY_TIMEDTEXT_BODY_STAGE = CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextEmptyBody;
const PAGE_SOURCE = CAPTION_PAGE_BRIDGE_SOURCE.Main;
const PAGE_EVENT = CAPTION_PAGE_BRIDGE_EVENT.PageMessage;
const MAX_RECENT_PAGE_BRIDGE_MESSAGES = 256;
const MAX_PAGE_BRIDGE_MESSAGE_ID_LENGTH = 96;
const EMPTY_TRANSCRIPT_PARSE_ERROR = 'No caption cues found in JSON transcript';
const BRIDGE_UNAVAILABLE_ERROR = 'Caption bridge is unavailable';
const BRIDGE_UNAVAILABLE_RESULT = Object.freeze({
    ok: false,
    reason: CAPTION_CAPTURE_FAILURE_REASON.BridgeInstallFailed,
    error: BRIDGE_UNAVAILABLE_ERROR,
});

/**
 * Optional timing knobs for caption capture tests and runtime calls.
 */
interface CaptureOptions {
    /**
     * Bounded wait in ms for the player-mediated capture request, when set.
     */
    captureTimeoutMs?: number;
}

/**
 * Pending capture promise, timeout and per-session counters, all tied to one
 * session identity. The timeout id stays `null` until activation is accepted,
 * because the capture budget must not run while the player is still refusing
 * to activate — and because an armed timer is what proves the session reached
 * acceptance at all.
 *
 * The counters live here rather than on the class so a late Activate reply or
 * a page diagnostic belonging to a replaced session cannot be charged to its
 * successor: every writer reaches them through the current `activeWait`,
 * which is the same identity every other ownership check uses.
 */
interface ActiveCaptureWait {
    /**
     * Session this waiter belongs to; every ownership check compares identity.
     */
    session: CaptionCaptureSession;

    /**
     * Capture-budget timer id; `null` until activation is accepted.
     */
    timeoutId: ReturnType<typeof setTimeout> | null;

    /**
     * Route-owned cancellation signal for this capture.
     */
    signal: AbortSignal;

    /**
     * Listener removed once the waiter settles.
     */
    abortListener: () => void;

    /**
     * Settles the caller's promise with the terminal capture result.
     */
    resolve: (result: CaptionCaptureResult) => void;

    /**
     * Activate commands sent for this session, reported on the failures that
     * player readiness explains.
     */
    activationAttempts: number;

    /**
     * Empty bodies whose request carried no `pot` token, reported as
     * `emptyNoPot`.
     */
    emptyNoPotCount: number;

    /**
     * Empty bodies whose request already carried a `pot` token, reported as
     * `emptyPot`.
     */
    emptyPotCount: number;

    /**
     * Reloads already spent from {@link MAX_POT_EMPTY_BODY_RELOADS}.
     */
    potEmptyBodyReloads: number;

    /**
     * Pending backoff timer for the next reload. At most one exists at a
     * time: an empty body arriving while it is pending is counted but
     * schedules nothing.
     */
    reloadTimeoutId: ReturnType<typeof setTimeout> | null;

    /**
     * The first matching response hands recovery over to the empty-body policy.
     */
    silenceTimeoutId: ReturnType<typeof setTimeout> | null;

    /**
     * A response can arrive before the previous Activate command acknowledges.
     */
    reloadInFlight: Promise<void>;

    /**
     * Whether the exhausted-budget line was already emitted, so a storm of
     * pot-bearing empties still costs the log exactly one entry.
     */
    reloadBudgetSkipLogged: boolean;
}

/**
 * Local lifecycle commands used by the content orchestrator.
 */
type BridgeCommand = { videoId: string } | typeof CAPTION_PAGE_BRIDGE_COMMAND.Deactivate;

/**
 * Safe diagnostic fields forwarded from page-world capture.
 */
interface PageDiagnosticDetails {
    /**
     * MAIN-bridge diagnostic stage name.
     */
    stage: string;

    /**
     * Video id the page reported, when present.
     */
    videoId?: string | null;

    /**
     * Whether the observed response belongs to the active video.
     */
    videoMatches?: boolean;

    /**
     * Caption track language the page reported, when present.
     */
    languageCode?: string | null;

    /**
     * Transport used for the request (e.g. `fetch`, `xhr`), when reported.
     */
    transport?: string;

    /**
     * HTTP status of the timedtext response, when reported.
     */
    status?: number;

    /**
     * Response body length, when reported.
     */
    bodyLength?: number;

    /**
     * Response `Content-Type` header, when reported.
     */
    contentType?: string | null;

    /**
     * Sanitized request URL metadata, when reported.
     */
    urlShape?: CapturedTimedtextUrlShape;

    /**
     * Whether the page-reported operation succeeded, when reported.
     */
    ok?: boolean;

    /**
     * Page-reported diagnostic reason, when present.
     */
    reason?: string;

    /**
     * Whether captions were on before the page touched the player, when reported.
     */
    wasOn?: boolean | null;

    /**
     * Whether the user changed the caption toggle, when reported.
     */
    userIntervened?: boolean;

    /**
     * Caption-menu button the page pressed, when reported.
     */
    buttonPressed?: string | null;

    /**
     * Whether the page's hide-captions style was present, when reported.
     */
    hideStylePresent?: boolean;

    /**
     * Number of caption tracks the page observed, when reported.
     */
    hasTracks?: number | null;

    /**
     * Page-reported action names, when present.
     */
    actions?: string[];
}

/**
 * Failure payload returned by bridge command handlers.
 */
interface BridgeCommandFailure {
    /**
     * Fixed discriminant marking this as a failure.
     */
    ok: false;

    /**
     * Normalized shared failure reason.
     */
    reason: CaptionCaptureFailureReason;

    /**
     * Bounded, non-sensitive failure text.
     */
    error: string;
}

/**
 * Optional bridge command details used for cleanup diagnostics.
 */
interface BridgeCommandDetails {
    /**
     * Whether the bridge command succeeded, when known.
     */
    ok?: boolean;

    /**
     * Whether captions were on before the command ran, when known.
     */
    wasOn?: boolean | null;

    /**
     * Whether the user changed the caption toggle, when known.
     */
    userIntervened?: boolean;

    /**
     * Number of caption tracks observed, when known.
     */
    hasTracks?: number | null;

    /**
     * Action names the bridge performed, when known.
     */
    actions?: string[];
}

/**
 * Coordinates player-mediated caption capture from the content script.
 */
export class PlayerCaptionCapture {
    /**
     * Last video id scheduled in this document, used to suppress duplicate work.
     */
    private static scheduledVideoId: string | null = null;

    /**
     * Successful or non-retryable scheduled capture suppresses duplicate BYOK work.
     */
    private static completedScheduledVideoId: string | null = null;

    /**
     * Monotonic ownership prevents an older same-video capture from clearing a
     * replacement schedule after cancellation.
     */
    private static nextScheduledCaptureId = 0;

    /**
     * Only the matching scheduled operation may publish dedupe ownership.
     */
    private static activeScheduledCaptureId: number | null = null;

    /**
     * Active per-video capture session for page-world events.
     */
    private static activeSession: CaptionCaptureSession | null = null;

    /**
     * Active waiter resolved by capture, parse failure, or timeout.
     */
    private static activeWait: ActiveCaptureWait | null = null;

    /**
     * Releases activation waiters parked on tab visibility once the wait they
     * belong to settles or is replaced, so a hidden tab cannot leave a
     * `visibilitychange` listener behind.
     */
    private static readonly activationVisibilityReleases = new Set<
        () => void
    >();

    /**
     * Avoids adding duplicate window message listeners after SPA navigation.
     */
    private static listenerInstalled = false;

    /**
     * Stable callback reference allows a replacement bundle to detach the old listener.
     */
    private static windowMessageListener:
        | ((event: MessageEvent<unknown>) => void)
        | null = null;

    /**
     * Chrome world bridging uses a second detachable DOM-event transport.
     */
    private static documentMessageListener: ((event: Event) => void) | null = null;

    /**
     * Shared cleanup promise keeps disposal behind an already-running local
     * Deactivate command.
     */
    private static cleanupPromise: Promise<void> | null = null;

    /**
     * MAIN-bridge diagnostics forwarded during the current capture session.
     * The page can forge them, so the count is bounded per session.
     */
    private static bridgeDiagnosticCount = 0;

    /**
     * Shared bridge readiness probe lets document setup and capture reuse one
     * bounded acknowledgement.
     */
    private static bridgeReadyPromise: Promise<unknown> | null = null;

    /**
     * Bounds document-scoped message identities while both transports race.
     */
    private static readonly recentPageBridgeMessageIds = new Set<string>();

    /**
     * Preserves insertion order so old identities can be evicted deterministically.
     */
    private static readonly recentPageBridgeMessageOrder: string[] = [];

    /**
     * Schedules capture for a stable watch video id and clears state off-watch.
     *
     * @param videoId Current watch video id, or `null` when leaving watch.
     * @param source Diagnostic trigger name for manual smoke logs.
     * @param options Capture timing override used only by focused tests.
     */
    static scheduleForVideoId(
        videoId: string | null,
        source = 'unknown',
        options: CaptureOptions = {},
    ): void {
        if (videoId === null) {
            PlayerCaptionCapture.cancel(source);
            return;
        }
        if (
            PlayerCaptionCapture.scheduledVideoId === videoId
            || PlayerCaptionCapture.completedScheduledVideoId === videoId
        ) {
            PlayerCaptionCapture.log('schedule-duplicate', { videoId, source });
            return;
        }
        if (PlayerCaptionCapture.scheduledVideoId !== null) {
            PlayerCaptionCapture.log('schedule-replace', {
                videoId,
                source,
                previousVideoId: PlayerCaptionCapture.scheduledVideoId,
            });
            PlayerCaptionCapture.cancel('schedule-replaced');
        }
        PlayerCaptionCapture.log('schedule-start', { videoId, source });
        PlayerCaptionCapture.nextScheduledCaptureId += 1;
        const scheduledCaptureId = PlayerCaptionCapture.nextScheduledCaptureId;
        PlayerCaptionCapture.activeScheduledCaptureId = scheduledCaptureId;
        PlayerCaptionCapture.scheduledVideoId = videoId;
        void PlayerCaptionCapture.runScheduledCapture(
            scheduledCaptureId,
            videoId,
            options,
        );
    }

    /**
     * Cancels current route ownership synchronously so late page events and
     * timers cannot publish captions while independent MAIN cleanup settles.
     *
     * @param source Diagnostic trigger for the cancellation.
     */
    static cancel(source = 'route-cancelled'): void {
        PlayerCaptionCapture.log('schedule-clear', { source });
        PlayerCaptionCapture.activeScheduledCaptureId = null;
        PlayerCaptionCapture.scheduledVideoId = null;
        PlayerCaptionCapture.completedScheduledVideoId = null;
        PlayerCaptionCapture.resolveActiveWait({ status: 'cancelled' });
        if (PlayerCaptionCapture.activeSession !== null) {
            void PlayerCaptionCapture.cleanupActiveSession();
        }
    }

    /**
     * Exposes scheduling state to focused unit tests without adding runtime UI.
     *
     * @returns The video id currently scheduled for capture.
     */
    static getScheduledVideoIdForTest(): string | null {
        return (
            PlayerCaptionCapture.scheduledVideoId
            ?? PlayerCaptionCapture.completedScheduledVideoId
        );
    }

    /**
     * Resets document-scoped capture state for isolated unit tests.
     *
     * @returns Resolves after any active page state is restored.
     */
    static async resetForTest(): Promise<void> {
        PlayerCaptionCapture.resolveActiveWait({ status: 'cancelled' });
        if (PlayerCaptionCapture.activeSession !== null) {
            await PlayerCaptionCapture.cleanupActiveSession();
        }
        CaptionPageBridgeClient.dispose();
        PlayerCaptionCapture.removeMessageListeners();
        PlayerCaptionCapture.scheduledVideoId = null;
        PlayerCaptionCapture.completedScheduledVideoId = null;
        PlayerCaptionCapture.activeScheduledCaptureId = null;
        PlayerCaptionCapture.activeSession = null;
        PlayerCaptionCapture.activeWait = null;
        PlayerCaptionCapture.cleanupPromise = null;
        PlayerCaptionCapture.bridgeDiagnosticCount = 0;
        PlayerCaptionCapture.bridgeReadyPromise = null;
        PlayerCaptionCapture.recentPageBridgeMessageIds.clear();
        PlayerCaptionCapture.recentPageBridgeMessageOrder.length = 0;
    }

    /**
     * Stops document-owned work before a replacement context takes ownership.
     *
     * @returns Resolves after bounded page cleanup precedes client disposal.
     */
    static async dispose(): Promise<void> {
        PlayerCaptionCapture.scheduledVideoId = null;
        PlayerCaptionCapture.completedScheduledVideoId = null;
        PlayerCaptionCapture.activeScheduledCaptureId = null;
        PlayerCaptionCapture.resolveActiveWait({ status: 'cancelled' });
        if (PlayerCaptionCapture.activeSession !== null) {
            await PlayerCaptionCapture.cleanupActiveSession().catch(
                () => undefined,
            );
        }
        CaptionPageBridgeClient.dispose();
        PlayerCaptionCapture.activeSession = null;
        PlayerCaptionCapture.activeWait = null;
        PlayerCaptionCapture.bridgeDiagnosticCount = 0;
        PlayerCaptionCapture.bridgeReadyPromise = null;
        PlayerCaptionCapture.removeMessageListeners();
        PlayerCaptionCapture.recentPageBridgeMessageIds.clear();
        PlayerCaptionCapture.recentPageBridgeMessageOrder.length = 0;
    }

    /**
     * Retires the document's MAIN bridge after this ISOLATED context lost its
     * extension runtime. Local capture state is disposed first so the bridge
     * restores caption UI before its wrappers go, and the result listener is
     * released afterwards because nothing in this document will command the
     * bridge again.
     *
     * @returns Resolves after the bridge acknowledged or the bounded command
     *   timeout elapsed.
     */
    static async teardownPageBridge(): Promise<void> {
        await PlayerCaptionCapture.dispose();
        try {
            await CaptionPageBridgeClient.teardown();
        } finally {
            CaptionPageBridgeClient.dispose();
        }
    }

    /**
     * Confirms the document-start MAIN bridge while its wrappers remain
     * dormant until an owned capture begins.
     */
    static prepareBridgeForPage(): void {
        PlayerCaptionCapture.ensureMessageListener();
        PlayerCaptionCapture.log('bridge-readiness-requested');
        try {
            void PlayerCaptionCapture.getOrConfirmBridge().catch(
                () => undefined,
            );
        } catch {
            // A later owned capture retries after the local client is reset.
        }
    }

    /**
     * Preserves the old BYOK delivery path while route owners migrate to the
     * reusable capture result.
     *
     * @param videoId Current YouTube watch video id.
     * @param options Capture timing overrides used by focused tests.
     *
     * @returns Terminal capture result after legacy message delivery.
     */
    static async captureForVideoId(
        videoId: string,
        options: CaptureOptions = {},
    ): Promise<CaptionCaptureResult> {
        const result = await PlayerCaptionCapture.capture({
            videoId,
            signal: new AbortController().signal,
            captureTimeoutMs: options.captureTimeoutMs,
        });
        await PlayerCaptionCapture.deliverCaptureResult(videoId, result);
        return result;
    }

    /**
     * Keeps runtime delivery separate so scheduled ownership can be rechecked
     * after asynchronous capture cleanup.
     *
     * @param videoId Video identity owned by the capture.
     * @param result Terminal capture result to deliver when applicable.
     *
     * @returns Resolves after the existing caption channel settles.
     */
    private static async deliverCaptureResult(
        videoId: string,
        result: CaptionCaptureResult,
    ): Promise<void> {
        if (result.status === 'ready') {
            await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT,
                payload: result.payload,
            });
            return;
        }
        if (result.status === 'failed') {
            await PlayerCaptionCapture.sendFailure(videoId, result.failure);
        }
    }

    /**
     * Releases active dedupe after transient failure so a readiness signal may retry.
     *
     * @param scheduledCaptureId Monotonic ownership for this scheduled run.
     * @param videoId Scheduled watch video.
     * @param options Capture timeout override used by focused tests.
     *
     * @returns Promise settled after dedupe state reflects the terminal result.
     */
    private static async runScheduledCapture(
        scheduledCaptureId: number,
        videoId: string,
        options: CaptureOptions,
    ): Promise<void> {
        if (PlayerCaptionCapture.cleanupPromise !== null) {
            await PlayerCaptionCapture.cleanupPromise;
        }
        if (
            !PlayerCaptionCapture.isScheduledCaptureCurrent(
                scheduledCaptureId,
                videoId,
            )
        ) {
            return;
        }
        try {
            const result = await PlayerCaptionCapture.capture({
                videoId,
                signal: new AbortController().signal,
                captureTimeoutMs: options.captureTimeoutMs,
            });
            if (
                !PlayerCaptionCapture.isScheduledCaptureCurrent(
                    scheduledCaptureId,
                    videoId,
                )
            ) {
                return;
            }
            await PlayerCaptionCapture.deliverCaptureResult(videoId, result);
            const retryable = result.status === 'cancelled'
                || (result.status === 'failed'
                    && (result.failure.reason
                        === CAPTION_CAPTURE_FAILURE_REASON.PlayerNotReady
                        || result.failure.reason
                            === CAPTION_CAPTURE_FAILURE_REASON.CaptureTimeout
                        || result.failure.reason
                            === CAPTION_CAPTURE_FAILURE_REASON.BridgeInstallFailed));
            if (
                !retryable
                && PlayerCaptionCapture.isScheduledCaptureCurrent(
                    scheduledCaptureId,
                    videoId,
                )
            ) {
                PlayerCaptionCapture.completedScheduledVideoId = videoId;
            }
        } catch {
            // A later readiness signal may retry after runtime replacement.
        } finally {
            if (
                PlayerCaptionCapture.isScheduledCaptureCurrent(
                    scheduledCaptureId,
                    videoId,
                )
            ) {
                PlayerCaptionCapture.activeScheduledCaptureId = null;
                PlayerCaptionCapture.scheduledVideoId = null;
            }
        }
    }

    /**
     * Couples video dedupe with operation identity so A→cancel→A cannot let
     * the first operation clear the replacement.
     *
     * @param scheduledCaptureId Operation identity captured at scheduling.
     * @param videoId Video identity captured at scheduling.
     *
     * @returns Whether the operation still owns scheduled delivery.
     */
    private static isScheduledCaptureCurrent(
        scheduledCaptureId: number,
        videoId: string,
    ): boolean {
        return (
            PlayerCaptionCapture.activeScheduledCaptureId
                === scheduledCaptureId
            && PlayerCaptionCapture.scheduledVideoId === videoId
        );
    }

    /**
     * Runs one bounded player-mediated caption acquisition for its caller.
     *
     * @param input Video identity, cancellation signal, and optional test timeout.
     *
     * @returns A ready, failed, or explicitly cancelled terminal result.
     */
    static async capture(
        input: CaptionCaptureInput,
    ): Promise<CaptionCaptureResult> {
        if (input.signal.aborted) {
            return { status: 'cancelled' };
        }
        PlayerCaptionCapture.ensureMessageListener();
        const session = createCaptureSession(
            input.videoId,
            input.captureTimeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS,
        );
        PlayerCaptionCapture.activeSession = session;
        PlayerCaptionCapture.bridgeDiagnosticCount = 0;
        const waitForCapture = PlayerCaptionCapture.waitForCapture(
            session,
            input.signal,
        );
        PlayerCaptionCapture.log('capture-start', {
            videoId: input.videoId,
            captureTimeoutMs: session.captureTimeoutMs,
            activationId: session.activationId,
        });

        try {
            const readinessStage = await Promise.race([
                PlayerCaptionCapture.getOrConfirmBridge().then(
                    (value) => ({
                        kind: 'ready' as const,
                        value,
                    }),
                ),
                waitForCapture.then((result) => ({
                    kind: 'terminal' as const,
                    result,
                })),
            ]);
            if (readinessStage.kind === 'terminal') {
                return readinessStage.result;
            }
            const readyResult: unknown = readinessStage.value;
            if (PlayerCaptionCapture.isBridgeUnavailable(readyResult)) {
                PlayerCaptionCapture.log('bridge-readiness-failed', {
                    videoId: input.videoId,
                    error: readyResult.error,
                });
                return PlayerCaptionCapture.resolveFailure({
                    reason: CAPTION_CAPTURE_FAILURE_REASON.BridgeInstallFailed,
                    message: readyResult.error,
                    diagnostics: { stage: 'confirming-bridge' },
                });
            }
            PlayerCaptionCapture.log('bridge-ready', {
                videoId: input.videoId,
            });
            const activationStage = await Promise.race([
                PlayerCaptionCapture.activateCaptions(
                    session,
                    input.signal,
                ).then((failure) => ({
                    kind: 'activated' as const,
                    failure,
                })),
                waitForCapture.then((result) => ({
                    kind: 'terminal' as const,
                    result,
                })),
            ]);
            if (activationStage.kind === 'terminal') {
                return activationStage.result;
            }
            const activationFailure = activationStage.failure;
            if (activationFailure !== null) {
                const failedWait = PlayerCaptionCapture.getWaitForSession(session);
                return PlayerCaptionCapture.resolveFailure(
                    activationFailure,
                    failedWait === null
                        ? {}
                        : { attempts: failedWait.activationAttempts },
                );
            }
            PlayerCaptionCapture.armCaptureTimeout(session);
            const result = await waitForCapture;
            if (
                result.status === 'failed'
                && result.failure.reason
                    === CAPTION_CAPTURE_FAILURE_REASON.CaptureTimeout
            ) {
                PlayerCaptionCapture.log('capture-timeout', {
                    videoId: input.videoId,
                    captureTimeoutMs: session.captureTimeoutMs,
                });
            }
            return result;
        } finally {
            await PlayerCaptionCapture.cleanupActiveSession();
            if (PlayerCaptionCapture.activeSession === session) {
                PlayerCaptionCapture.activeSession = null;
            }
            PlayerCaptionCapture.clearActiveWaitForSession(session);
        }
    }

    /**
     * Installs the document message listener once per content-script lifetime.
     */
    private static ensureMessageListener(): void {
        if (PlayerCaptionCapture.listenerInstalled) {
            return;
        }
        if (typeof window === 'undefined') {
            return;
        }
        const windowMessageListener = (event: MessageEvent<unknown>): void => {
            PlayerCaptionCapture.onWindowMessage(event);
        };
        PlayerCaptionCapture.windowMessageListener = windowMessageListener;
        PlayerCaptionCapture.listenerInstalled = true;
        window.addEventListener('message', windowMessageListener);
        if (typeof document !== 'undefined') {
            const documentMessageListener = (event: Event): void => {
                PlayerCaptionCapture.onDocumentMessage(event);
            };
            PlayerCaptionCapture.documentMessageListener = documentMessageListener;
            document.addEventListener(PAGE_EVENT, documentMessageListener);
        }
    }

    /**
     * Removes both page-bridge transports without relying on document reload.
     */
    private static removeMessageListeners(): void {
        if (
            typeof window !== 'undefined'
            && PlayerCaptionCapture.windowMessageListener !== null
        ) {
            window.removeEventListener(
                'message',
                PlayerCaptionCapture.windowMessageListener,
            );
        }
        if (
            typeof document !== 'undefined'
            && PlayerCaptionCapture.documentMessageListener !== null
        ) {
            document.removeEventListener(
                PAGE_EVENT,
                PlayerCaptionCapture.documentMessageListener,
            );
        }
        PlayerCaptionCapture.windowMessageListener = null;
        PlayerCaptionCapture.documentMessageListener = null;
        PlayerCaptionCapture.listenerInstalled = false;
    }

    /**
     * Confirms the declarative page bridge once per content-script lifetime.
     *
     * @returns Local MAIN-bridge acknowledgement or bounded failure.
     */
    private static getOrConfirmBridge(): Promise<unknown> {
        if (PlayerCaptionCapture.bridgeReadyPromise !== null) {
            return PlayerCaptionCapture.bridgeReadyPromise;
        }
        const probe = Promise.resolve()
            .then(() => CaptionPageBridgeClient.probe())
            .catch(() => BRIDGE_UNAVAILABLE_RESULT);
        const trackedProbe: Promise<unknown> = probe.then((result) => {
            const normalizedResult = PlayerCaptionCapture.isBridgeReady(result)
                ? result
                : PlayerCaptionCapture.normalizeBridgeUnavailable(result);
            if (
                !PlayerCaptionCapture.isBridgeReady(normalizedResult)
                && PlayerCaptionCapture.bridgeReadyPromise === trackedProbe
            ) {
                PlayerCaptionCapture.bridgeReadyPromise = null;
            }
            return normalizedResult;
        });
        PlayerCaptionCapture.bridgeReadyPromise = trackedProbe;
        return PlayerCaptionCapture.bridgeReadyPromise;
    }

    /**
     * Accepts only the explicit acknowledgement emitted by the Probe command.
     *
     * @param result Untrusted local command result.
     *
     * @returns Whether readiness may be cached for the document lifetime.
     */
    private static isBridgeReady(result: unknown): boolean {
        return (
            result !== null
            && typeof result === 'object'
            && Reflect.get(result, 'ok') === true
        );
    }

    /**
     * Preserves a safe explicit failure while normalizing malformed or
     * rejected probes without exposing runtime error text.
     *
     * @param result Untrusted local probe result.
     *
     * @returns Safe bridge-unavailable result for capture control flow.
     */
    private static normalizeBridgeUnavailable(result: unknown): unknown {
        return PlayerCaptionCapture.isBridgeUnavailable(result)
            ? result
            : BRIDGE_UNAVAILABLE_RESULT;
    }

    /**
     * Handles page bridge events and command replies.
     *
     * @param event Window message from the page bridge.
     */
    private static onWindowMessage(event: MessageEvent<unknown>): void {
        PlayerCaptionCapture.onPageBridgeMessage(event.data);
    }

    /**
     * Handles page bridge events sent through DOM events for Chrome worlds.
     *
     * @param event DOM event from the page bridge.
     */
    private static onDocumentMessage(event: Event): void {
        if (!(event instanceof CustomEvent)) {
            return;
        }
        PlayerCaptionCapture.onPageBridgeMessage(
            PlayerCaptionCapture.parseBridgeEventDetail(event.detail),
        );
    }

    /**
     * Converts event detail back to untrusted bridge data.
     *
     * @param value DOM event detail.
     *
     * @returns Parsed bridge data, or `null` when malformed.
     */
    private static parseBridgeEventDetail(value: unknown): unknown {
        if (typeof value !== 'string') {
            return value;
        }
        try {
            return JSON.parse(value) as unknown;
        } catch {
            return null;
        }
    }

    /**
     * Handles untrusted page bridge data from any supported transport.
     *
     * @param data Raw page bridge data.
     */
    private static onPageBridgeMessage(data: unknown): void {
        if (data === null || typeof data !== 'object') {
            return;
        }
        if (Reflect.get(data, 'source') !== PAGE_SOURCE) {
            return;
        }
        if (!PlayerCaptionCapture.shouldAcceptPageBridgeMessage(data)) {
            return;
        }
        const kind: unknown = Reflect.get(data, 'kind');
        if (kind !== 'timedtext-capture') {
            if (kind === 'diagnostic') {
                PlayerCaptionCapture.logPageDiagnostic(data);
                PlayerCaptionCapture.handleTimedtextDiagnostic(data);
            }
            return;
        }
        PlayerCaptionCapture.handleTimedtextCapture(data);
    }

    /**
     * Accepts each logical bridge message once while retaining both transports.
     *
     * Legacy messages without an identity remain accepted during extension update
     * transitions. The bounded document cache keeps completed ids long enough to
     * suppress an asynchronous window copy after the capture waiter has settled.
     *
     * @param data Untrusted page bridge message.
     *
     * @returns Whether the message should be handled by the content script.
     */
    private static shouldAcceptPageBridgeMessage(data: object): boolean {
        const messageId: unknown = Reflect.get(data, 'messageId');
        if (messageId === undefined) {
            return true;
        }
        if (
            typeof messageId !== 'string'
            || messageId.length === 0
            || messageId.length > MAX_PAGE_BRIDGE_MESSAGE_ID_LENGTH
        ) {
            return false;
        }
        if (PlayerCaptionCapture.recentPageBridgeMessageIds.has(messageId)) {
            return false;
        }
        PlayerCaptionCapture.recentPageBridgeMessageIds.add(messageId);
        PlayerCaptionCapture.recentPageBridgeMessageOrder.push(messageId);
        if (
            PlayerCaptionCapture.recentPageBridgeMessageOrder.length
            <= MAX_RECENT_PAGE_BRIDGE_MESSAGES
        ) {
            return true;
        }
        const expiredMessageId = PlayerCaptionCapture.recentPageBridgeMessageOrder.shift();
        if (expiredMessageId !== undefined) {
            PlayerCaptionCapture.recentPageBridgeMessageIds.delete(
                expiredMessageId,
            );
        }
        return true;
    }

    /**
     * Converts a captured `json3` body into the existing captions payload.
     *
     * @param data Raw page-world timedtext capture message.
     */
    private static handleTimedtextCapture(data: object): void {
        const session = PlayerCaptionCapture.activeSession;
        const { activeWait } = PlayerCaptionCapture;
        if (session === null || activeWait === null) {
            PlayerCaptionCapture.log('capture-event-ignored', {
                reason:
                    session === null ? 'no-active-session' : 'settled-session',
            });
            return;
        }
        const videoId: unknown = Reflect.get(data, 'videoId');
        const languageCode: unknown = Reflect.get(data, 'languageCode');
        const body: unknown = Reflect.get(data, 'body');
        const contentType: unknown = Reflect.get(data, 'contentType');
        const bodyLength: unknown = Reflect.get(data, 'bodyLength');
        const urlShape: unknown = Reflect.get(data, 'urlShape');
        if (
            typeof videoId !== 'string'
            || typeof languageCode !== 'string'
            || typeof body !== 'string'
            || (contentType !== null && typeof contentType !== 'string')
            || typeof bodyLength !== 'number'
            || !CaptureDiagnostics.isUrlShape(urlShape)
        ) {
            PlayerCaptionCapture.log('capture-event-ignored', {
                videoId: session.videoId,
                reason: 'malformed-page-message',
            });
            return;
        }
        const payload: CapturedTimedtextPayload = {
            videoId,
            languageCode,
            body,
            contentType,
            bodyLength,
            urlShape,
        };
        PlayerCaptionCapture.log('capture-event-received', {
            videoId,
            activeVideoId: session.videoId,
            languageCode,
            bodyLength,
            contentType,
            urlShape,
        });
        if (shouldIgnoreCapturedTimedtext(session, payload)) {
            PlayerCaptionCapture.resolveFailure({
                reason: CAPTION_CAPTURE_FAILURE_REASON.StaleVideo,
                message: 'Captured captions belonged to a different video',
                diagnostics: { stage: 'waiting-capture', urlShape },
            });
            return;
        }

        const parsed = parseTranscriptJson3(body);
        if (!parsed.ok) {
            PlayerCaptionCapture.log('capture-parse-failed', {
                videoId,
                languageCode,
                bodyLength,
                urlShape,
                error: parsed.error,
            });
            const reason = parsed.error === EMPTY_TRANSCRIPT_PARSE_ERROR
                ? CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable
                : CAPTION_CAPTURE_FAILURE_REASON.ParseFailed;
            PlayerCaptionCapture.resolveFailure({
                reason,
                message: parsed.error,
                diagnostics: {
                    stage: 'parsing',
                    bodyLength,
                    languageCode,
                    urlShape,
                },
            });
            return;
        }
        PlayerCaptionCapture.log('capture-parsed', {
            videoId,
            languageCode,
            bodyLength,
            segmentCount: parsed.segments.length,
            urlShape,
        });
        PlayerCaptionCapture.resolveActiveWait({
            status: 'ready',
            payload: {
                ok: true,
                videoId,
                languageCode,
                segments: parsed.segments,
                diagnostics: {
                    stage: 'parsed',
                    bodyLength,
                    segmentCount: parsed.segments.length,
                    languageCode,
                    urlShape,
                },
            },
        });
    }

    /**
     * Keeps asking the player to activate captions until it accepts, fails for
     * a reason retrying cannot fix, or the visible budget runs out. A hidden
     * tab parks the loop on `visibilitychange` instead of polling, because
     * YouTube loads no media in a background tab and the player would answer
     * `player-not-ready` for as long as the user stays away.
     *
     * @param session Current bounded capture session.
     * @param signal Route-owned cancellation signal.
     *
     * @returns A bounded failure, or `null` when activation was accepted or
     *   this session no longer owns the capture.
     */
    private static async activateCaptions(
        session: CaptionCaptureSession,
        signal: AbortSignal,
    ): Promise<CaptionCaptureFailure | null> {
        let visibleElapsedMs = 0;
        let tracksPendingSince: number | null = null;
        let visibleSince = Date.now();
        for (;;) {
            const wait = PlayerCaptionCapture.getWaitForSession(session);
            if (signal.aborted || wait === null) {
                return null;
            }
            wait.activationAttempts += 1;
            PlayerCaptionCapture.log('activation-attempt', {
                videoId: session.videoId,
                attempt: wait.activationAttempts,
            });
            const result = await PlayerCaptionCapture.runBridgeCommand(
                { videoId: session.videoId },
                signal,
            );
            if (
                signal.aborted
                || PlayerCaptionCapture.activeWait?.session !== session
            ) {
                return null;
            }
            const failure = PlayerCaptionCapture.getBridgeFailure(result);
            if (failure === null) {
                PlayerCaptionCapture.log('activation-accepted', {
                    videoId: session.videoId,
                    attempt: wait.activationAttempts,
                    ...PlayerCaptionCapture.getBridgeCommandDetails(result),
                });
                return null;
            }
            // Recovery commands share the original deadline and never start a second readiness loop.
            const canRetry = wait.timeoutId === null
                && failure.reason === CAPTION_CAPTURE_FAILURE_REASON.PlayerNotReady;
            const hidden = canRetry && PlayerCaptionCapture.isTabHidden();
            // Charge the round trip that just ended, plus the gap that
            // preceded it, to the visible budget only while the tab is
            // visible right now; a round trip during which the tab went
            // hidden is excluded rather than charged to the visible budget.
            // The clock still resets every iteration so parked time is never
            // counted once the tab comes back.
            const now = Date.now();
            if (!hidden) {
                visibleElapsedMs += now - visibleSince;
            }
            visibleSince = now;
            // Charge only consecutive visible time on a confirmed matching player.
            const tracksPending = canRetry && result !== null && typeof result === 'object'
                && 'tracksPending' in result && result.tracksPending === true;
            tracksPendingSince = tracksPending ? tracksPendingSince ?? visibleElapsedMs : null;
            if (!hidden && tracksPendingSince !== null
                && visibleElapsedMs - tracksPendingSince >= TRACKS_PENDING_BUDGET_MS) {
                return {
                    reason: CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable,
                    message: 'No caption tracks available',
                    diagnostics: { stage: 'activating' },
                };
            }
            const budgetSpent = !hidden && visibleElapsedMs >= ACTIVATION_VISIBLE_BUDGET_MS;
            const retrying = canRetry && !budgetSpent;
            PlayerCaptionCapture.log('activation-failed', {
                videoId: session.videoId,
                attempt: wait.activationAttempts,
                ok: false,
                reason: failure.reason,
                error: failure.error,
                retrying,
            });
            if (!canRetry) {
                return {
                    reason: failure.reason,
                    message: failure.error,
                    diagnostics: { stage: 'activating' },
                };
            }
            if (budgetSpent) {
                return {
                    reason: CAPTION_CAPTURE_FAILURE_REASON.PlayerNotReady,
                    message:
                        'Watch player never became ready for caption capture',
                    diagnostics: { stage: 'activating' },
                };
            }
            if (hidden) {
                PlayerCaptionCapture.log('activation-deferred', {
                    videoId: session.videoId,
                    reason: HIDDEN_DEFERRAL_REASON,
                });
                const resumed = await PlayerCaptionCapture.waitForVisibleTab(
                    session,
                    signal,
                );
                if (!resumed) {
                    return null;
                }
                PlayerCaptionCapture.log('activation-resumed', {
                    videoId: session.videoId,
                });
                visibleSince = Date.now();
            } else {
                await PlayerCaptionCapture.delay(ACTIVATION_RETRY_DELAY_MS);
            }
        }
    }

    /**
     * Resolves the waiter that still belongs to one session, so per-session
     * counters are never read or written through a wait a newer capture owns.
     *
     * @param session Session whose waiter is wanted.
     *
     * @returns The session's own waiter, or `null` once it was replaced.
     */
    private static getWaitForSession(
        session: CaptionCaptureSession,
    ): ActiveCaptureWait | null {
        const { activeWait } = PlayerCaptionCapture;
        return activeWait !== null && activeWait.session === session
            ? activeWait
            : null;
    }

    /**
     * Reads tab visibility, treating a context without `document` as visible
     * so activation keeps its bounded retry behavior everywhere else.
     *
     * @returns Whether the watch tab is currently hidden from the user.
     */
    private static isTabHidden(): boolean {
        if (typeof document === 'undefined') {
            return false;
        }
        return document.visibilityState === HIDDEN_VISIBILITY_STATE;
    }

    /**
     * Parks until the user brings the watch tab forward. The wait also ends
     * when the route cancels or another session takes over the capture, and
     * every exit removes the listeners it added.
     *
     * @param session Session that must still own the capture on resume.
     * @param signal Route-owned cancellation signal.
     *
     * @returns Whether the tab became visible while this session still owns
     *   the capture.
     */
    private static waitForVisibleTab(
        session: CaptionCaptureSession,
        signal: AbortSignal,
    ): Promise<boolean> {
        return new Promise<boolean>((resolve) => {
            const visibilityTarget = typeof document === 'undefined' ? null : document;
            const removals: (() => void)[] = [];
            const settle = (): void => {
                for (const remove of removals) {
                    remove();
                }
                removals.length = 0;
                PlayerCaptionCapture.activationVisibilityReleases.delete(
                    settle,
                );
                resolve(
                    !signal.aborted
                        && PlayerCaptionCapture.activeWait?.session === session,
                );
            };
            const onVisibilityChange = (): void => {
                if (!PlayerCaptionCapture.isTabHidden()) {
                    settle();
                }
            };
            PlayerCaptionCapture.activationVisibilityReleases.add(settle);
            signal.addEventListener('abort', settle, { once: true });
            removals.push(() => {
                signal.removeEventListener('abort', settle);
            });
            if (visibilityTarget !== null) {
                visibilityTarget.addEventListener(
                    VISIBILITY_CHANGE_EVENT,
                    onVisibilityChange,
                );
                removals.push(() => {
                    visibilityTarget.removeEventListener(
                        VISIBILITY_CHANGE_EVENT,
                        onVisibilityChange,
                    );
                });
            }
            if (
                signal.aborted
                || PlayerCaptionCapture.activeWait?.session !== session
                || !PlayerCaptionCapture.isTabHidden()
            ) {
                settle();
            }
        });
    }

    /**
     * Ends every parked visibility wait because the wait it belonged to has
     * settled or been replaced; each waiter then rechecks ownership and
     * reports that it no longer owns the capture.
     */
    private static releaseVisibilityWaits(): void {
        const releases = [
            ...PlayerCaptionCapture.activationVisibilityReleases,
        ];
        PlayerCaptionCapture.activationVisibilityReleases.clear();
        for (const release of releases) {
            release();
        }
    }

    /**
     * Creates the waiter resolved by page capture, cancellation, or the
     * capture timeout. The timer itself stays unarmed until
     * {@link PlayerCaptionCapture.armCaptureTimeout} runs, so waiting for the
     * player to become ready cannot consume the capture budget.
     *
     * @param session Active capture session.
     * @param signal Route-owned cancellation signal.
     *
     * @returns Capture terminal result.
     */
    private static waitForCapture(
        session: CaptionCaptureSession,
        signal: AbortSignal,
    ): Promise<CaptionCaptureResult> {
        return new Promise((resolve) => {
            const abortListener = (): void => {
                PlayerCaptionCapture.resolveActiveWait({
                    status: 'cancelled',
                });
            };
            // A waiter replaced without settling would otherwise leave its
            // armed capture timeout, abort listener and pending reload
            // alive with no owner left to clear them — the stale timeout
            // could later fire and settle the waiter installed below with
            // `capture-timeout`. Cancelling it here settles it immediately,
            // so nothing belonging to it can fire later.
            if (PlayerCaptionCapture.activeWait !== null) {
                PlayerCaptionCapture.resolveActiveWait({
                    status: 'cancelled',
                });
            }
            PlayerCaptionCapture.activeWait = {
                session,
                timeoutId: null,
                signal,
                abortListener,
                resolve,
                activationAttempts: 0,
                emptyNoPotCount: 0,
                emptyPotCount: 0,
                potEmptyBodyReloads: 0,
                reloadTimeoutId: null,
                silenceTimeoutId: null,
                reloadInFlight: Promise.resolve(),
                reloadBudgetSkipLogged: false,
            };
            PlayerCaptionCapture.releaseVisibilityWaits();
            signal.addEventListener('abort', abortListener, { once: true });
            if (signal.aborted) {
                abortListener();
            }
        });
    }

    /**
     * Starts the capture budget once the player accepted activation, so the
     * timeout measures the wait for a timedtext response and nothing else.
     * Reactivations during the same session keep the original deadline.
     *
     * @param session Session whose waiter owns the timer.
     */
    private static armCaptureTimeout(session: CaptionCaptureSession): void {
        const { activeWait } = PlayerCaptionCapture;
        if (
            activeWait === null
            || activeWait.session !== session
            || activeWait.timeoutId !== null
        ) {
            return;
        }
        activeWait.timeoutId = globalThis.setTimeout(() => {
            PlayerCaptionCapture.resolveFailure(
                {
                    reason: CAPTION_CAPTURE_FAILURE_REASON.CaptureTimeout,
                    message: 'Caption capture timed out',
                    diagnostics: { stage: 'waiting-capture' },
                },
                {
                    attempts: activeWait.activationAttempts,
                    ...PlayerCaptionCapture.getEmptyBodyLogFields(activeWait),
                },
            );
        }, session.captureTimeoutMs);
        if (session.captureTimeoutMs > SILENCE_RETRY_DELAY_MS) {
            activeWait.silenceTimeoutId = globalThis.setTimeout(() => {
                activeWait.silenceTimeoutId = null;
                PlayerCaptionCapture.queueReload(session);
            }, SILENCE_RETRY_DELAY_MS);
        }
    }

    /**
     * Serialize recovery commands without rearming either deadline. The activation
     * loop checks the owning session and abort signal on both sides of each command.
     *
     * @param session Capture that scheduled the retry.
     */
    private static queueReload(session: CaptionCaptureSession): void {
        const wait = PlayerCaptionCapture.getWaitForSession(session);
        if (wait === null) {
            return;
        }
        wait.reloadInFlight = wait.reloadInFlight.then(async () => {
            if (PlayerCaptionCapture.activeWait === wait && !wait.signal.aborted) {
                await PlayerCaptionCapture.activateCaptions(wait.session, wait.signal);
            }
        }).catch(() => undefined);
    }

    /**
     * A slow body and the silence retry must never compete with empty-body backoff.
     */
    private static clearSilenceRetry(): void {
        const wait = PlayerCaptionCapture.activeWait;
        if (wait !== null && wait.silenceTimeoutId !== null) {
            globalThis.clearTimeout(wait.silenceTimeoutId);
            wait.silenceTimeoutId = null;
        }
    }

    /**
     * Resolves the active capture waiter exactly once.
     *
     * @param result Capture result to return to the owning route.
     */
    private static resolveActiveWait(result: CaptionCaptureResult): void {
        const { activeWait } = PlayerCaptionCapture;
        if (activeWait === null) {
            return;
        }
        // Every path that settles a wait — capture, parse failure, timeout,
        // `cancel`, `dispose`, `resetForTest` — comes through here, so no
        // empty-body reload can outlive the wait it was scheduled for.
        PlayerCaptionCapture.clearSilenceRetry();
        if (activeWait.reloadTimeoutId !== null) {
            globalThis.clearTimeout(activeWait.reloadTimeoutId);
            activeWait.reloadTimeoutId = null;
        }
        if (activeWait.timeoutId !== null) {
            globalThis.clearTimeout(activeWait.timeoutId);
        }
        activeWait.signal.removeEventListener(
            'abort',
            activeWait.abortListener,
        );
        PlayerCaptionCapture.activeWait = null;
        PlayerCaptionCapture.releaseVisibilityWaits();
        activeWait.resolve(result);
    }

    /**
     * Resolves the active session with one normalized capture failure.
     *
     * @param failure Safe failure returned to the route owner.
     * @param logDetails Extra allow-listed fields for the single
     *   `capture-failed` line, such as the activation `attempts` that explain
     *   a readiness or timeout failure.
     *
     * @returns The same terminal result for immediate control flow.
     */
    private static resolveFailure(
        failure: CaptionCaptureFailure,
        logDetails: Record<string, unknown> = {},
    ): CaptionCaptureResult {
        PlayerCaptionCapture.log('capture-failed', {
            videoId: PlayerCaptionCapture.activeSession?.videoId ?? null,
            reason: failure.reason,
            stage: failure.diagnostics?.stage,
            error: failure.message,
            ...logDetails,
        });
        const result: CaptionCaptureResult = {
            status: 'failed',
            failure,
        };
        PlayerCaptionCapture.resolveActiveWait(result);
        return result;
    }

    /**
     * Clears a waiter left behind by an operation that failed before awaiting it.
     *
     * @param session Session whose timers and abort listener must be released.
     */
    private static clearActiveWaitForSession(
        session: CaptionCaptureSession,
    ): void {
        if (PlayerCaptionCapture.activeWait?.session !== session) {
            return;
        }
        PlayerCaptionCapture.resolveActiveWait({ status: 'cancelled' });
    }

    /**
     * Sends lifecycle commands over the document-local bridge channel.
     *
     * @param command Page bridge command name.
     * @param signal Optional owner cancellation for activation.
     *
     * @returns Bridge command result, or a bounded failure.
     */
    private static async runBridgeCommand(
        command: BridgeCommand,
        signal?: AbortSignal,
    ): Promise<unknown> {
        try {
            if (command !== CAPTION_PAGE_BRIDGE_COMMAND.Deactivate) {
                return await CaptionPageBridgeClient.activate(command.videoId, signal);
            }
            return await CaptionPageBridgeClient.deactivate(signal);
        } catch {
            return {
                ok: false,
                reason: CAPTION_CAPTURE_FAILURE_REASON.BridgeInstallFailed,
                error: BRIDGE_UNAVAILABLE_ERROR,
            };
        }
    }

    /**
     * Extracts bounded bridge failure details from an untrusted reply.
     *
     * @param result Page bridge command reply payload.
     *
     * @returns Normalized bridge failure, or `null` for successful replies.
     */
    private static getBridgeFailure(
        result: unknown,
    ): BridgeCommandFailure | null {
        if (result === null || typeof result !== 'object') {
            return null;
        }
        if (Reflect.get(result, 'ok') !== false) {
            return null;
        }
        return {
            ok: false,
            reason: PlayerCaptionCapture.normalizeFailureReason(
                Reflect.get(result, 'reason'),
            ),
            error: PlayerCaptionCapture.getFailureError(result),
        };
    }

    /**
     * Detects local bridge-unavailable failures without trusting extra fields.
     *
     * @param result Local command response.
     *
     * @returns Whether bridge readiness failed with a safe message.
     */
    private static isBridgeUnavailable(
        result: unknown,
    ): result is { ok: false; error: string } {
        if (result === null || typeof result !== 'object') {
            return false;
        }
        return (
            Reflect.get(result, 'ok') === false
            && typeof Reflect.get(result, 'error') === 'string'
        );
    }

    /**
     * Converts page bridge reason strings to the shared safe reason enum.
     *
     * @param reason Untrusted page bridge reason.
     *
     * @returns Shared caption capture failure reason.
     */
    private static normalizeFailureReason(
        reason: unknown,
    ): CaptionCaptureFailureReason {
        if (reason === CAPTION_CAPTURE_FAILURE_REASON.PlayerNotReady) {
            return CAPTION_CAPTURE_FAILURE_REASON.PlayerNotReady;
        }
        if (reason === CAPTION_CAPTURE_FAILURE_REASON.ActivationUnavailable) {
            return CAPTION_CAPTURE_FAILURE_REASON.ActivationUnavailable;
        }
        if (reason === CAPTION_CAPTURE_FAILURE_REASON.CaptureTimeout) {
            return CAPTION_CAPTURE_FAILURE_REASON.CaptureTimeout;
        }
        if (reason === CAPTION_CAPTURE_FAILURE_REASON.ParseFailed) {
            return CAPTION_CAPTURE_FAILURE_REASON.ParseFailed;
        }
        if (reason === CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable) {
            return CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable;
        }
        if (reason === CAPTION_CAPTURE_FAILURE_REASON.StaleVideo) {
            return CAPTION_CAPTURE_FAILURE_REASON.StaleVideo;
        }
        if (reason === CAPTION_CAPTURE_FAILURE_REASON.BridgeInstallFailed) {
            return CAPTION_CAPTURE_FAILURE_REASON.BridgeInstallFailed;
        }
        return CAPTION_CAPTURE_FAILURE_REASON.ActivationUnavailable;
    }

    /**
     * Keeps page bridge error text bounded and non-sensitive.
     *
     * @param result Untrusted page bridge result.
     *
     * @returns Human-readable failure text.
     */
    private static getFailureError(result: object): string {
        const error: unknown = Reflect.get(result, 'error');
        if (typeof error === 'string' && error.length > 0) {
            return error;
        }
        return 'Caption capture activation failed';
    }

    /**
     * Waits between bounded activation attempts.
     *
     * @param delayMs Delay duration in milliseconds.
     *
     * @returns Resolves after the timer fires.
     */
    private static delay(delayMs: number): Promise<void> {
        return new Promise((resolve) => {
            globalThis.setTimeout(resolve, delayMs);
        });
    }

    /**
     * Sends a bounded failure reason through the existing captions channel.
     *
     * @param videoId Current YouTube watch video id.
     * @param failure Safe failure returned by the reusable capture API.
     *
     * @returns Resolves after the message send settles.
     */
    private static async sendFailure(
        videoId: string,
        failure: CaptionCaptureFailure,
    ): Promise<void> {
        await browser.runtime.sendMessage({
            type: TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT,
            payload: {
                ok: false,
                videoId,
                reason: failure.reason,
                error: failure.message,
                diagnostics: failure.diagnostics,
            },
        });
        PlayerCaptionCapture.log('failure-sent', {
            videoId,
            reason: failure.reason,
            error: failure.message,
            diagnostics: failure.diagnostics,
        });
    }

    /**
     * Best-effort cleanup for temporary page caption state.
     *
     * @returns Resolves after cleanup command is posted.
     */
    private static cleanupActiveSession(): Promise<void> {
        if (PlayerCaptionCapture.cleanupPromise !== null) {
            return PlayerCaptionCapture.cleanupPromise;
        }
        const operation = PlayerCaptionCapture.runCleanupCommand();
        const trackedOperation: Promise<void> = operation.finally(() => {
            if (PlayerCaptionCapture.cleanupPromise === trackedOperation) {
                PlayerCaptionCapture.cleanupPromise = null;
            }
        });
        PlayerCaptionCapture.cleanupPromise = trackedOperation;
        return trackedOperation;
    }

    /**
     * Uses a fresh signal because route cancellation must not suppress caption
     * restoration.
     *
     * @returns Resolves after a bounded local Deactivate acknowledgement.
     */
    private static async runCleanupCommand(): Promise<void> {
        PlayerCaptionCapture.log('cleanup-start', {
            videoId: PlayerCaptionCapture.activeSession?.videoId ?? null,
        });
        const cleanupController = new AbortController();
        const cleanupTimeoutId = globalThis.setTimeout(() => {
            cleanupController.abort();
        }, CAPTION_PAGE_BRIDGE_COMMAND_TIMEOUT_MS);
        const result = await PlayerCaptionCapture.runBridgeCommand(
            CAPTION_PAGE_BRIDGE_COMMAND.Deactivate,
            cleanupController.signal,
        );
        globalThis.clearTimeout(cleanupTimeoutId);
        const failure = PlayerCaptionCapture.getBridgeFailure(result);
        if (failure === null) {
            PlayerCaptionCapture.log('cleanup-finished', {
                videoId: PlayerCaptionCapture.activeSession?.videoId ?? null,
                ...PlayerCaptionCapture.getBridgeCommandDetails(result),
            });
            return;
        }
        PlayerCaptionCapture.log('cleanup-failed', {
            videoId: PlayerCaptionCapture.activeSession?.videoId ?? null,
            reason: failure.reason,
            error: failure.error,
        });
    }

    /**
     * Reloads the player caption module after a 200 json3 response with no
     * body. That empty fetch is premature, not evidence that captions are
     * missing; a later tracklist or reload can still produce cues.
     *
     * The `pot` (proof-of-origin) token decides how much the empty body is
     * worth. YouTube answers a tokenless request with 200 and no payload, and
     * the player fires its first request before the token exists, so a burst
     * of `hasPot=false` empties says only "too early": those schedule a reload
     * without consuming the budget. An empty body that *did* carry a token is
     * a real "nothing to send" answer and spends one of
     * {@link MAX_POT_EMPTY_BODY_RELOADS}. A malformed or missing URL shape is
     * treated as token-bearing, so a forged diagnostic cannot buy unlimited
     * reloads.
     *
     * Reloads are spaced by a doubling backoff and only one may be pending: an
     * empty body arriving inside that window still counts toward the reported
     * totals and the backoff — a burst is exactly the storm being backed off
     * from — but schedules nothing and spends no budget.
     *
     * Nothing is scheduled before the session's capture timeout is armed,
     * which happens exactly when the bridge accepted activation. A genuine
     * empty body can never precede that: the MAIN bridge forwards timedtext
     * only while `activeCaptureGeneration !== null`, which the Activate
     * handler sets synchronously before replying. So an empty body arriving
     * earlier — while activation is still parked on a hidden tab, say — was
     * forged by a page script, and honouring it would start an untimed reload
     * loop whose detached activations park again, leaking Activate commands
     * and `visibilitychange` listeners with no deadline in force.
     *
     * @param data Untrusted page bridge diagnostic message.
     */
    private static handleTimedtextDiagnostic(data: object): void {
        const wait = PlayerCaptionCapture.activeWait;
        if (wait === null || wait.timeoutId === null) {
            return;
        }
        if (!('videoId' in data) || data.videoId !== wait.session.videoId) {
            return;
        }
        const stage: unknown = Reflect.get(data, 'stage');
        const isObservation = stage === CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextObserved
            || stage === CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextTranslated;
        if (isObservation || stage === EMPTY_TIMEDTEXT_BODY_STAGE) {
            PlayerCaptionCapture.clearSilenceRetry();
        }
        if (stage !== EMPTY_TIMEDTEXT_BODY_STAGE) {
            return;
        }
        const { session } = wait;
        const urlShape: unknown = Reflect.get(data, 'urlShape');
        const hasPot = !CaptureDiagnostics.isUrlShape(urlShape) || urlShape.hasPot;
        if (hasPot) {
            wait.emptyPotCount += 1;
        } else {
            wait.emptyNoPotCount += 1;
        }
        if (wait.reloadTimeoutId !== null) {
            return;
        }
        const budgetLeft = MAX_POT_EMPTY_BODY_RELOADS - wait.potEmptyBodyReloads;
        if (hasPot) {
            if (budgetLeft <= 0) {
                // Reported once per session so a capture that goes quiet
                // after three reloads is distinguishable in the log from one
                // that never saw an empty body at all.
                if (!wait.reloadBudgetSkipLogged) {
                    wait.reloadBudgetSkipLogged = true;
                    PlayerCaptionCapture.log('reload-skipped', {
                        videoId: wait.session.videoId,
                        reason: RELOAD_BUDGET_SKIP_REASON,
                    });
                }
                return;
            }
            wait.potEmptyBodyReloads += 1;
        }
        const delayMs = PlayerCaptionCapture.getEmptyBodyReloadDelayMs(wait);
        PlayerCaptionCapture.log('reload-scheduled', {
            videoId: session.videoId,
            delayMs,
            hasPot,
            budgetLeft: hasPot ? budgetLeft - 1 : budgetLeft,
        });
        wait.reloadTimeoutId = globalThis.setTimeout(() => {
            wait.reloadTimeoutId = null;
            PlayerCaptionCapture.queueReload(session);
        }, delayMs);
    }

    /**
     * Widens the gap before each reload: the base delay doubles per empty body
     * seen in the session, capped at {@link EMPTY_BODY_RELOAD_MAX_DELAY_MS}.
     * Every empty body a session sees is consecutive by definition — a parsed
     * body settles the capture — so their total is the exponent.
     *
     * @param wait Waiter holding the session's empty-body counts.
     *
     * @returns Delay in milliseconds for the reload being scheduled.
     */
    private static getEmptyBodyReloadDelayMs(wait: ActiveCaptureWait): number {
        const emptyBodies = wait.emptyNoPotCount + wait.emptyPotCount;
        const growth = 2 ** (emptyBodies - 1);
        return Math.min(
            EMPTY_BODY_RELOAD_BASE_DELAY_MS * growth,
            EMPTY_BODY_RELOAD_MAX_DELAY_MS,
        );
    }

    /**
     * Reports how the session's empty bodies split by `pot` presence, so one
     * timeout line separates "the player kept asking too early" from "YouTube
     * had the token and still sent nothing". Zero counts are omitted.
     *
     * @param wait Waiter holding the session's empty-body counts.
     *
     * @returns Allow-listed log fields for the `capture-failed` line.
     */
    private static getEmptyBodyLogFields(
        wait: ActiveCaptureWait,
    ): Record<string, number> {
        const fields: Record<string, number> = {};
        if (wait.emptyNoPotCount > 0) {
            fields.emptyNoPot = wait.emptyNoPotCount;
        }
        if (wait.emptyPotCount > 0) {
            fields.emptyPot = wait.emptyPotCount;
        }
        return fields;
    }

    /**
     * Relays safe page-world bridge diagnostics to the dev console and, under
     * the ISOLATED gate, to the debug log. The page can forge these messages,
     * so nothing is forwarded unless this context owns a capture session, the
     * switch is on, the stage is allow-listed, strings are bounded, and the
     * per-session budget is not spent; the video id comes from the owned
     * session, never from the page.
     *
     * @param data Untrusted page bridge diagnostic message.
     */
    private static logPageDiagnostic(data: object): void {
        const details = PlayerCaptionCapture.getPageDiagnosticDetails(data);
        if (details === null) {
            return;
        }
        // The event name already carries the page stage, so it is not
        // repeated inside the inline fields.
        const { stage: pageStage, ...fields } = details;
        const stage = `${PAGE_DIAGNOSTIC_STAGE_PREFIX}${pageStage}`;
        if (CAPTION_CAPTURE_VERBOSE_LOGS) {
            contentLog.info('caption-capture', ...formatLogStage(stage, fields));
        }
        const session = PlayerCaptionCapture.activeSession;
        if (
            session === null
            || DebugLogClient.isEnabled() !== true
            || !CaptureDiagnostics.acceptBridgeDiagnostic(
                { ...details },
                PlayerCaptionCapture.bridgeDiagnosticCount,
            )
        ) {
            return;
        }
        PlayerCaptionCapture.bridgeDiagnosticCount += 1;
        const mapped = CaptureDiagnostics.toDebugLogEvent(stage, fields);
        if (mapped === null) {
            return;
        }
        DebugLogClient.log(mapped.event, mapped.fields, {
            video: session.videoId,
        });
    }

    /**
     * Whitelists page diagnostic fields so raw URLs and caption bodies stay out.
     *
     * @param data Untrusted page bridge diagnostic message.
     *
     * @returns Safe diagnostic fields, or `null` for malformed messages.
     */
    private static getPageDiagnosticDetails(
        data: object,
    ): PageDiagnosticDetails | null {
        const stage: unknown = Reflect.get(data, 'stage');
        if (typeof stage !== 'string' || stage.length === 0) {
            return null;
        }
        const details: PageDiagnosticDetails = { stage };
        PlayerCaptionCapture.copyOptionalString(data, details, 'transport');
        PlayerCaptionCapture.copyOptionalString(data, details, 'reason');
        PlayerCaptionCapture.copyOptionalString(data, details, 'contentType');
        PlayerCaptionCapture.copyOptionalString(data, details, 'buttonPressed');
        PlayerCaptionCapture.copyOptionalNullableString(
            data,
            details,
            'videoId',
        );
        PlayerCaptionCapture.copyOptionalNullableString(
            data,
            details,
            'languageCode',
        );
        PlayerCaptionCapture.copyOptionalNumber(data, details, 'status');
        PlayerCaptionCapture.copyOptionalNumber(data, details, 'bodyLength');
        PlayerCaptionCapture.copyOptionalNullableNumber(
            data,
            details,
            'hasTracks',
        );
        if (stage === CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextObserved) {
            PlayerCaptionCapture.copyOptionalBoolean(data, details, 'videoMatches');
        }
        PlayerCaptionCapture.copyOptionalBoolean(data, details, 'ok');
        PlayerCaptionCapture.copyOptionalBoolean(
            data,
            details,
            'userIntervened',
        );
        PlayerCaptionCapture.copyOptionalBoolean(
            data,
            details,
            'hideStylePresent',
        );
        PlayerCaptionCapture.copyOptionalNullableBoolean(
            data,
            details,
            'wasOn',
        );
        const urlShape: unknown = Reflect.get(data, 'urlShape');
        if (CaptureDiagnostics.isUrlShape(urlShape)) {
            details.urlShape = urlShape;
        }
        const actions: unknown = Reflect.get(data, 'actions');
        if (
            Array.isArray(actions)
            && actions.every((item) => typeof item === 'string')
        ) {
            details.actions = actions;
        }
        return details;
    }

    /**
     * Whitelists safe result fields returned by page bridge commands.
     *
     * @param result Untrusted page bridge command result.
     *
     * @returns Safe fields that help prove manual activation behavior.
     */
    private static getBridgeCommandDetails(
        result: unknown,
    ): BridgeCommandDetails {
        const details: BridgeCommandDetails = {};
        if (result === null || typeof result !== 'object') {
            return details;
        }
        const ok: unknown = Reflect.get(result, 'ok');
        if (typeof ok === 'boolean') {
            details.ok = ok;
        }
        const wasOn: unknown = Reflect.get(result, 'wasOn');
        if (wasOn === null || typeof wasOn === 'boolean') {
            details.wasOn = wasOn;
        }
        const userIntervened: unknown = Reflect.get(result, 'userIntervened');
        if (typeof userIntervened === 'boolean') {
            details.userIntervened = userIntervened;
        }
        const hasTracks: unknown = Reflect.get(result, 'hasTracks');
        if (hasTracks === null || typeof hasTracks === 'number') {
            details.hasTracks = hasTracks;
        }
        const actions: unknown = Reflect.get(result, 'actions');
        if (
            Array.isArray(actions)
            && actions.every((item) => typeof item === 'string')
        ) {
            details.actions = actions;
        }
        return details;
    }

    /**
     * Copies an optional string diagnostic field.
     *
     * @param data Untrusted source object.
     * @param details Safe destination object.
     * @param key Field to copy.
     */
    private static copyOptionalString(
        data: object,
        details: PageDiagnosticDetails,
        key: keyof PageDiagnosticDetails,
    ): void {
        const value: unknown = Reflect.get(data, key);
        if (typeof value === 'string') {
            Reflect.set(details, key, value);
        }
    }

    /**
     * Copies an optional nullable string diagnostic field.
     *
     * @param data Untrusted source object.
     * @param details Safe destination object.
     * @param key Field to copy.
     */
    private static copyOptionalNullableString(
        data: object,
        details: PageDiagnosticDetails,
        key: keyof PageDiagnosticDetails,
    ): void {
        const value: unknown = Reflect.get(data, key);
        if (value === null || typeof value === 'string') {
            Reflect.set(details, key, value);
        }
    }

    /**
     * Copies an optional number diagnostic field.
     *
     * @param data Untrusted source object.
     * @param details Safe destination object.
     * @param key Field to copy.
     */
    private static copyOptionalNumber(
        data: object,
        details: PageDiagnosticDetails,
        key: keyof PageDiagnosticDetails,
    ): void {
        const value: unknown = Reflect.get(data, key);
        if (typeof value === 'number') {
            Reflect.set(details, key, value);
        }
    }

    /**
     * Copies an optional nullable number diagnostic field.
     *
     * @param data Untrusted source object.
     * @param details Safe destination object.
     * @param key Field to copy.
     */
    private static copyOptionalNullableNumber(
        data: object,
        details: PageDiagnosticDetails,
        key: keyof PageDiagnosticDetails,
    ): void {
        const value: unknown = Reflect.get(data, key);
        if (value === null || typeof value === 'number') {
            Reflect.set(details, key, value);
        }
    }

    /**
     * Copies an optional boolean diagnostic field.
     *
     * @param data Untrusted source object.
     * @param details Safe destination object.
     * @param key Field to copy.
     */
    private static copyOptionalBoolean(
        data: object,
        details: PageDiagnosticDetails,
        key: keyof PageDiagnosticDetails,
    ): void {
        const value: unknown = Reflect.get(data, key);
        if (typeof value === 'boolean') {
            Reflect.set(details, key, value);
        }
    }

    /**
     * Copies an optional nullable boolean diagnostic field.
     *
     * @param data Untrusted source object.
     * @param details Safe destination object.
     * @param key Field to copy.
     */
    private static copyOptionalNullableBoolean(
        data: object,
        details: PageDiagnosticDetails,
        key: keyof PageDiagnosticDetails,
    ): void {
        const value: unknown = Reflect.get(data, key);
        if (value === null || typeof value === 'boolean') {
            Reflect.set(details, key, value);
        }
    }

    /**
     * Emits one capture stage once: verbose builds keep the exact dev console
     * line, and the allow-listed subset reaches the debug log with sanitized
     * scalar fields (the client drops it while the switch is off).
     *
     * @param stage Capture stage name.
     * @param details Structured metadata; free-form text never reaches the log.
     */
    private static log(
        stage: string,
        details: Record<string, unknown> = {},
    ): void {
        if (CAPTION_CAPTURE_VERBOSE_LOGS) {
            contentLog.info(
                'caption-capture',
                ...formatLogStage(stage, details),
            );
        }
        const mapped = CaptureDiagnostics.toDebugLogEvent(stage, details);
        if (mapped === null) {
            return;
        }
        const videoId: unknown = details.videoId;
        DebugLogClient.log(
            mapped.event,
            mapped.fields,
            typeof videoId === 'string' ? { video: videoId } : {},
        );
    }
}
