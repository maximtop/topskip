/**
 * @file Wire contract for every `runtime.sendMessage`/port message the
 * extension bundles exchange: message type strings, request/response types,
 * and the Valibot schemas that validate them at the trust boundary.
 */

import { captionSegmentSchema } from '@topskip/common/caption-types';
import { MAX_TRANSCRIPT_TIMELINE_SEC } from '@topskip/common/captions/canonical-transcript';
import {
    extensionVersionSchema,
    serverTranscriptIdentitySchema,
    youtubeVideoIdSchema,
    type ServerAnalysisFailureCode,
} from '@topskip/common/server-analysis-contract';
import * as v from 'valibot';

import {
    analysisModeSchema,
    type AnalysisMode,
    type ThemePreference,
    userPreferencesSchema,
    type UserPreferences,
} from '@/shared/constants';
import {
    DEBUG_LOG_APPEND_MAX_EVENTS,
    DEBUG_LOG_CAP_BYTES,
    DEBUG_LOG_MAX_FIELD_KEY_LENGTH,
    DEBUG_LOG_MAX_FIELD_STRING_LENGTH,
} from '@/shared/debug-log-constants';
import {
    DEBUG_LOG_DROP_REASON,
    JOB_ID_PATTERN,
    debugLogEventNameSchema,
    type DebugLogDropReason,
} from '@/shared/debug-log-events';
import { PROVIDER_ID, type ProviderId } from '@/shared/providers';

import type { PROVIDER_AVAILABILITY } from './chrome-prompt-api';
import type {
    ConnectionProviderId,
    ProviderHostAccessStatus,
} from './provider-host-permissions';
import type {
    PromoBlock,
    PromoDetectionStatus,
    PROMO_DETECTION_STATUS,
} from '@topskip/common/promo-types';

export type { ConnectionProviderId } from './provider-host-permissions';

/**
 * Runtime message `type` strings (popup/content → background; background →
 * content/popup).
 */
export const TOPSKIP_MESSAGE = {
    GET_PREFS: 'TOPSKIP_GET_PREFS',
    SET_PREFS: 'TOPSKIP_SET_PREFS',
    SET_ANALYSIS_MODE: 'TOPSKIP_SET_ANALYSIS_MODE',

    /**
     * Popup/options → background: persist the shared interface theme.
     */
    SET_THEME: 'TOPSKIP_SET_THEME',
    GET_ACTIVE_PROVIDER: 'TOPSKIP_GET_ACTIVE_PROVIDER',
    SET_ACTIVE_PROVIDER: 'TOPSKIP_SET_ACTIVE_PROVIDER',
    GET_PROVIDER_LIST: 'TOPSKIP_GET_PROVIDER_LIST',
    GET_MODEL_SETTINGS: 'TOPSKIP_GET_MODEL_SETTINGS',
    SET_ACTIVE_MODEL: 'TOPSKIP_SET_ACTIVE_MODEL',
    SAVE_CONNECTION_KEY: 'TOPSKIP_SAVE_CONNECTION_KEY',
    TEST_CONNECTION_KEY: 'TOPSKIP_TEST_CONNECTION_KEY',
    PREFS_UPDATED: 'TOPSKIP_PREFS_UPDATED',

    /**
     * Watch content forwards validated captions to the background-owned
     * analysis pipeline.
     */
    CAPTIONS_FROM_CONTENT: 'TOPSKIP_CAPTIONS_FROM_CONTENT',
    GET_OPENROUTER_CONFIG: 'TOPSKIP_GET_OPENROUTER_CONFIG',
    SET_OPENROUTER_CONFIG: 'TOPSKIP_SET_OPENROUTER_CONFIG',
    ADD_OPENROUTER_CUSTOM_MODEL: 'TOPSKIP_ADD_OPENROUTER_CUSTOM_MODEL',
    REMOVE_OPENROUTER_CUSTOM_MODEL: 'TOPSKIP_REMOVE_OPENROUTER_CUSTOM_MODEL',
    VALIDATE_OPENROUTER_MODEL: 'TOPSKIP_VALIDATE_OPENROUTER_MODEL',
    GET_DETECTION_STATUS: 'TOPSKIP_GET_DETECTION_STATUS',
    PREFLIGHT_BYOK_SETUP: 'TOPSKIP_PREFLIGHT_BYOK_SETUP',
    SERVER_ANALYSIS_SESSION_EVENT: 'TOPSKIP_SERVER_ANALYSIS_SESSION_EVENT',
    REQUEST_SERVER_ANALYSIS: 'TOPSKIP_REQUEST_SERVER_ANALYSIS',
    REFRESH_SERVER_ANALYSIS_STATUS: 'TOPSKIP_REFRESH_SERVER_ANALYSIS_STATUS',
    OPEN_SERVER_ANALYSIS_ISSUE: 'TOPSKIP_OPEN_SERVER_ANALYSIS_ISSUE',
    PROMO_DETECTION_UPDATED: 'TOPSKIP_PROMO_DETECTION_UPDATED',
    PROMO_BLOCKS_DETECTED: 'TOPSKIP_PROMO_BLOCKS_DETECTED',
    DEV_SET_DETECTION_STATUS: 'TOPSKIP_DEV_SET_DETECTION_STATUS',
    GET_CHROME_PROMPT_API_STATUS: 'TOPSKIP_GET_CHROME_PROMPT_API_STATUS',
    TRIGGER_CHROME_MODEL_DOWNLOAD: 'TOPSKIP_TRIGGER_CHROME_MODEL_DOWNLOAD',

    /**
     * Content → background: bounded batch of allow-listed debug events.
     */
    DEBUG_LOG_APPEND: 'TOPSKIP_DEBUG_LOG_APPEND',

    /**
     * Options/popup → background: switch state and store counters.
     */
    GET_DEBUG_LOG_STATUS: 'TOPSKIP_GET_DEBUG_LOG_STATUS',

    /**
     * Options → background: bounded tail of the stored log for the preview.
     */
    GET_DEBUG_LOG_PREVIEW: 'TOPSKIP_GET_DEBUG_LOG_PREVIEW',

    /**
     * Options → background: full plain-text bundle for Copy/Download.
     */
    GET_DEBUG_LOG_BUNDLE: 'TOPSKIP_GET_DEBUG_LOG_BUNDLE',

    /**
     * Options → background: turn the Debug logging switch on or off.
     */
    SET_DEBUG_LOGGING: 'TOPSKIP_SET_DEBUG_LOGGING',

    /**
     * Background → content tabs and extension pages: the switch changed.
     */
    DEBUG_LOG_STATE_UPDATED: 'TOPSKIP_DEBUG_LOG_STATE_UPDATED',

    /**
     * Dev-only: seed the store into a known state for E2E.
     */
    DEV_SEED_DEBUG_LOG: 'TOPSKIP_DEV_SEED_DEBUG_LOG',

    /**
     * Worker-start wake that lets a live watch script resume pending delivery.
     */
    CONTENT_SCRIPT_READY: 'TOPSKIP_CONTENT_SCRIPT_READY',

    /**
     * Background asks the live isolated bundle to prove current route ownership.
     */
    CONTENT_ROUTE_STATUS: 'TOPSKIP_CONTENT_ROUTE_STATUS',

    /**
     * Popup → watch content: current player position for the popup timeline.
     */
    GET_PLAYBACK_POSITION: 'TOPSKIP_GET_PLAYBACK_POSITION',

    /**
     * Popup → watch content: restart analysis of the current video after a
     * failure the user chose to retry.
     */
    RETRY_ANALYSIS: 'TOPSKIP_RETRY_ANALYSIS',

    /**
     * Content script forwards a log line to the background
     * service worker console for easier debugging.
     */
    CONTENT_LOG: 'TOPSKIP_CONTENT_LOG',

    /**
     * Popup asks the background to re-inject the watch bundles into the active
     * tab when an install/update/reload left it without a live content context.
     */
    REATTACH_CONTENT_SCRIPT: 'TOPSKIP_REATTACH_CONTENT_SCRIPT',
} as const;

/**
 * Versioned readiness rejects stale bundles; replacement requires page reload.
 */
export const CONTENT_SCRIPT_PROTOCOL_VERSION = 1;

/**
 * Safe local reasons distinguish worker transport loss from an analysis
 * session that exceeded its bounded lifetime.
 */
export const SERVER_ANALYSIS_INTERRUPTION_REASON = {
    RuntimeUnavailable: 'runtime_unavailable',
    AnalysisDeadlineExceeded: 'analysis_deadline_exceeded',
} as const;

/**
 * Bounded caption acquisition failure reasons safe to surface in diagnostics.
 * The retained `BridgeInstallFailed` wire literal means that the declarative
 * MAIN bridge is unavailable or unresponsive; runtime installation no longer
 * exists.
 */
export const CAPTION_CAPTURE_FAILURE_REASON = {
    PlayerNotReady: 'player-not-ready',
    ActivationUnavailable: 'activation-unavailable',
    CaptureTimeout: 'capture-timeout',
    ParseFailed: 'parse-failed',
    CaptionsUnavailable: 'captions-unavailable',
    StaleVideo: 'stale-video',
    BridgeInstallFailed: 'bridge-install-failed',
} as const;

/**
 * Failure reason literals accepted in caption capture diagnostics.
 */
export type CaptionCaptureFailureReason = (typeof CAPTION_CAPTURE_FAILURE_REASON)[
    keyof typeof CAPTION_CAPTURE_FAILURE_REASON
];

const captionCaptureFailureReasonSchema = v.picklist([
    CAPTION_CAPTURE_FAILURE_REASON.PlayerNotReady,
    CAPTION_CAPTURE_FAILURE_REASON.ActivationUnavailable,
    CAPTION_CAPTURE_FAILURE_REASON.CaptureTimeout,
    CAPTION_CAPTURE_FAILURE_REASON.ParseFailed,
    CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable,
    CAPTION_CAPTURE_FAILURE_REASON.StaleVideo,
    CAPTION_CAPTURE_FAILURE_REASON.BridgeInstallFailed,
] as const);

const captionCaptureDiagnosticsSchema = v.strictObject({
    stage: v.string(),
    bodyLength: v.optional(v.number()),
    segmentCount: v.optional(v.number()),
    languageCode: v.optional(v.string()),
    urlShape: v.optional(
        v.strictObject({
            pathname: v.string(),
            paramNames: v.array(v.string()),
            fmt: v.nullable(v.string()),
            hasPot: v.boolean(),
        }),
    ),
});

const captionsFromContentPayloadOkSchema = v.object({
    ok: v.literal(true),
    videoId: v.pipe(v.string(), v.minLength(1)),
    languageCode: v.string(),
    segments: v.array(captionSegmentSchema),
    diagnostics: v.optional(captionCaptureDiagnosticsSchema),
});

/**
 * Validated timed captions returned by one successful player capture.
 */
export type CaptionsFromContentSuccessPayload = v.InferOutput<
    typeof captionsFromContentPayloadOkSchema
>;

const captionsFromContentPayloadErrSchema = v.strictObject({
    ok: v.literal(false),
    videoId: v.pipe(v.string(), v.minLength(1)),
    error: v.string(),
    reason: v.optional(captionCaptureFailureReasonSchema),
    diagnostics: v.optional(captionCaptureDiagnosticsSchema),
});

/**
 * Valibot schema for the watch script captions payload (page → background).
 */
export const captionsFromContentPayloadSchema = v.union([
    captionsFromContentPayloadOkSchema,
    captionsFromContentPayloadErrSchema,
]);

/**
 * Payload from the watch content script after a transcript fetch in the page
 * context.
 */
export type CaptionsFromContentPayload = v.InferOutput<
    typeof captionsFromContentPayloadSchema
>;

/**
 * Full `runtime.sendMessage` body for
 * {@link TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT} (watch content script →
 * background).
 */
export const captionsFromContentRuntimeMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT),
    payload: captionsFromContentPayloadSchema,
});

/**
 * Runtime message body for validated content-script caption payloads.
 */
export type CaptionsFromContentRuntimeMessage = v.InferOutput<
    typeof captionsFromContentRuntimeMessageSchema
>;

/**
 * Result of interpreting an unknown runtime message in the captions handler.
 */
export type CaptionsFromContentIncomingOutcome = | { kind: 'ignore' }
    | { kind: 'invalid_captions' }
    | { kind: 'ok'; payload: CaptionsFromContentPayload };

/**
 * Single Valibot parse for the captions handler: classifies unknown input into
 * ignore (wrong / missing `type`), invalid captions payload, or success.
 * `payload` is optional on the outer object so non-captions messages (e.g.
 * `{}`) still parse before the transform runs.
 */
export const captionsFromContentIncomingMessageSchema = v.pipe(
    v.object({
        type: v.optional(v.string()),
        payload: v.optional(v.unknown()),
    }),
    v.transform((input): CaptionsFromContentIncomingOutcome => {
        if (input.type !== TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT) {
            return { kind: 'ignore' };
        }
        const parsed = v.safeParse(
            captionsFromContentPayloadSchema,
            input.payload,
        );
        if (!parsed.success || !parsed.typed) {
            return { kind: 'invalid_captions' };
        }
        return { kind: 'ok', payload: parsed.output };
    }),
);

/**
 * Sanitized OpenRouter settings for the options page (never raw API key).
 */
export type GetOpenRouterConfigResponse = | {
    ok: true;
    model: string;
    apiKeyMasked: string | null;
    customModels: string[];
}
    | { ok: false; error: string };

/**
 * Result of saving OpenRouter API key and selected model.
 */
export type SetOpenRouterConfigResponse = | { ok: true }
    | { ok: false; error: string };

/**
 * Response for add/remove custom OpenRouter model slug (options page).
 */
export type MutateOpenRouterCustomModelResponse = | { ok: true; customModels: string[] }
    | { ok: false; error: string };

/**
 * Stable origins for promo-detection state crossing extension bundles.
 */
export const PROMO_DETECTION_SOURCE = {
    Server: 'server',
    LocalProvider: 'local_provider',
    LocalCache: 'local_cache',
    ServerCache: 'server_cache',
} as const;

/**
 * Origin of the latest promo detection state shown in the popup.
 */
export type PromoDetectionSource = (typeof PROMO_DETECTION_SOURCE)[keyof typeof PROMO_DETECTION_SOURCE];

/**
 * Server and exact-cache paths exclude the private local provider source.
 */
export type ServerPromoDetectionSource = Exclude<
    PromoDetectionSource,
    typeof PROMO_DETECTION_SOURCE.LocalProvider
>;

/**
 * Message-free server context used for localized popup copy and safe issue
 * reporting.
 */
export interface ServerAnalysisFailureContext {
    /**
     * Stable server failure code driving popup copy and category.
     */
    code: ServerAnalysisFailureCode;

    /**
     * Opaque id for correlating a user issue report with server logs, when
     * the server attached one.
     */
    supportId?: string;

    /**
     * Seconds to wait before retrying, when the server requested a delay.
     */
    retryAfterSec?: number;

    /**
     * Server API version that produced the failure.
     */
    apiVersion: number;

    /**
     * Detection algorithm version in effect, when the server reported one.
     */
    algorithmVersion?: string;

    /**
     * Extension version that submitted the failed request.
     */
    extensionVersion: string;

    /**
     * Base URL for filing a support issue, when the server allows reporting.
     */
    supportIssueBaseUrl?: string;
}

/**
 * Explicit progress phase for one Server-mode caption session.
 */
export const SERVER_ANALYSIS_PHASE = {
    CaptionAcquisition: 'caption_acquisition',
    ServerAnalysis: 'server_analysis',
} as const;

/**
 * Terminal ordering sentinel is never serialized as a pending phase field.
 */
export const SERVER_ANALYSIS_TERMINAL_PHASE = 'terminal';

/**
 * Serializable Server progress phases accepted across extension bundles.
 */
export type ServerAnalysisPhase = (typeof SERVER_ANALYSIS_PHASE)[keyof typeof SERVER_ANALYSIS_PHASE];

/**
 * Fields shared by every detection snapshot shown for the active tab.
 */
interface PromoDetectionStateBase {
    /**
     * YouTube video id the snapshot describes.
     */
    videoId: string;

    /**
     * Detected promo blocks, when analysis has produced results.
     */
    promoBlocks?: PromoBlock[];

    /**
     * Video duration in seconds, when known.
     */
    durationSec?: number;

    /**
     * User-facing error message, when the latest attempt failed.
     */
    error?: string;

    /**
     * Structured server failure context, when the failure came from Server
     * mode.
     */
    serverFailure?: ServerAnalysisFailureContext;

    /**
     * True when some transcript regions were not analyzed or a chunk failed
     * (multi-chunk pipeline).
     */
    partialCoverage?: boolean;
}

/**
 * Pending Server work must identify both its session and visible phase.
 */
type PendingServerDetectionState = PromoDetectionStateBase & {
    status: typeof PROMO_DETECTION_STATUS.Analyzing;
    source: typeof PROMO_DETECTION_SOURCE.Server;
    sessionId: string;
    serverAnalysisPhase: ServerAnalysisPhase;
};

/**
 * Terminal Server-route results retain their session but cannot carry a phase.
 */
type TerminalServerDetectionState = PromoDetectionStateBase & {
    status: Exclude<
        PromoDetectionStatus,
        typeof PROMO_DETECTION_STATUS.Analyzing
    >;
    source: Exclude<
        PromoDetectionSource,
        typeof PROMO_DETECTION_SOURCE.LocalProvider
    >;
    sessionId: string;
    serverAnalysisPhase?: never;
};

/**
 * Private BYOK and legacy source-less states cannot impersonate Server sessions.
 */
export type LocalDetectionState = PromoDetectionStateBase & {
    status: PromoDetectionStatus;
    source?: typeof PROMO_DETECTION_SOURCE.LocalProvider;

    /**
     * Local capture failures need a safe reason without a Server session or raw page error.
     */
    captureFailureReason?: CaptionCaptureFailureReason;
    sessionId?: never;
    serverAnalysisPhase?: never;
};

/**
 * Detection snapshot for the active tab’s current video (popup).
 */
export type PromoDetectionStatePayload = | PendingServerDetectionState
    | TerminalServerDetectionState
    | LocalDetectionState;

/**
 * Popup response containing the latest detection state for the active tab.
 */
export type GetDetectionStatusResponse = | {
    ok: true;
    tabId: number | null;
    state: PromoDetectionStatePayload | null;

    /**
     * Whether the Debug logging switch is currently on (popup indicator).
     */
    debugLoggingEnabled: boolean;
}
    | { ok: false; error: string };

/**
 * Why a popup-driven re-attach did or did not inject the watch bundles.
 *
 * `UrlUnavailable` means Chrome hid the active tab's URL (no `activeTab`
 * grant for it), so the background refuses to inject blind; `UnsupportedPage`
 * means the URL is visible but outside the declarative content-script origins.
 */
export const CONTENT_SCRIPT_REATTACH_OUTCOME = {
    NoActiveTab: 'no_active_tab',
    UrlUnavailable: 'url_unavailable',
    UnsupportedPage: 'unsupported_page',
    AlreadyAttached: 'already_attached',
    Reattached: 'reattached',
} as const;

/**
 * Outcome reported for one re-attach request.
 */
export type ContentScriptReattachOutcome = (typeof CONTENT_SCRIPT_REATTACH_OUTCOME)[
    keyof typeof CONTENT_SCRIPT_REATTACH_OUTCOME
];

/**
 * Popup response describing what the background did for the active tab.
 */
export const reattachContentScriptResponseSchema = v.variant('ok', [
    v.strictObject({
        ok: v.literal(true),
        tabId: v.nullable(v.number()),
        outcome: v.picklist(Object.values(CONTENT_SCRIPT_REATTACH_OUTCOME)),
    }),
    v.strictObject({
        ok: v.literal(false),
        error: v.string(),
    }),
]);

/**
 * Re-attach outcome returned to the popup.
 */
export type ReattachContentScriptResponse = v.InferOutput<
    typeof reattachContentScriptResponseSchema
>;

/**
 * Live player position the watch content script reports to the popup. Times
 * are `null` while no main video is bound, during ads, or before YouTube
 * exposes a finite duration (live streams never do).
 */
export interface PlaybackPositionResponse {
    /**
     * Distinguishes an acknowledgement from a lost request.
     */
    ok: true;

    /**
     * Null when the tab has left the watch page.
     */
    videoId: string | null;

    /**
     * Unknown until the main player reports a position.
     */
    currentTimeSec: number | null;

    /**
     * Live streams may never report a finite duration.
     */
    durationSec: number | null;
}

/**
 * A disabled or off-route page acknowledges retry without restarting.
 */
export interface RetryAnalysisResponse {
    /**
     * Distinguishes an acknowledgement from a lost request.
     */
    ok: true;

    /**
     * False keeps an inactive page inert.
     */
    restarted: boolean;
}

/**
 * Tab-scoped detection push sent over the extension-global runtime channel.
 */
export interface PromoDetectionUpdatedMessage {
    /**
     * Discriminant identifying this message.
     */
    type: typeof TOPSKIP_MESSAGE.PROMO_DETECTION_UPDATED;

    /**
     * Tab the detection state belongs to.
     */
    tabId: number;

    /**
     * Latest detection snapshot for the tab, or `null` when cleared.
     */
    payload: PromoDetectionStatePayload | null;
}

/**
 * Bounded UUID schema used to reject stale or malformed Server session events.
 */
export const serverAnalysisSessionIdSchema = v.pipe(
    v.string(),
    v.uuid(),
    v.maxLength(36),
);

/**
 * Local session events update extension state without becoming backend codes.
 */
export const SERVER_ANALYSIS_SESSION_EVENT = {
    AcquisitionStarted: 'acquisition_started',
    Cancelled: 'cancelled',
    CaptionsUnavailable: 'captions_unavailable',
    CaptionExtractionFailed: 'caption_extraction_failed',
    AnalysisInterrupted: 'analysis_interrupted',
} as const;

const serverAnalysisSessionEventNameSchema = v.picklist([
    SERVER_ANALYSIS_SESSION_EVENT.AcquisitionStarted,
    SERVER_ANALYSIS_SESSION_EVENT.Cancelled,
    SERVER_ANALYSIS_SESSION_EVENT.CaptionsUnavailable,
    SERVER_ANALYSIS_SESSION_EVENT.CaptionExtractionFailed,
] as const);

const serverAnalysisInterruptionReasonSchema = v.picklist(
    Object.values(SERVER_ANALYSIS_INTERRUPTION_REASON),
);

/**
 * Strict local session event that updates detection state without making HTTP.
 */
export const serverAnalysisSessionEventPayloadSchema = v.union([
    v.strictObject({
        event: serverAnalysisSessionEventNameSchema,
        sessionId: serverAnalysisSessionIdSchema,
        videoId: youtubeVideoIdSchema,
    }),
    v.strictObject({
        event: v.literal(SERVER_ANALYSIS_SESSION_EVENT.AnalysisInterrupted),
        reason: serverAnalysisInterruptionReasonSchema,
        sessionId: serverAnalysisSessionIdSchema,
        videoId: youtubeVideoIdSchema,
    }),
]);

/**
 * Session event payload emitted before submission or after local cancellation.
 */
export type ServerAnalysisSessionEventPayload = v.InferOutput<
    typeof serverAnalysisSessionEventPayloadSchema
>;

/**
 * Strict runtime envelope for a local Server-analysis session event.
 */
export const serverAnalysisSessionEventRuntimeMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.SERVER_ANALYSIS_SESSION_EVENT),
    payload: serverAnalysisSessionEventPayloadSchema,
});

const runtimeCaptionSegmentSchema = v.strictObject({
    startSec: v.pipe(v.number(), v.finite(), v.minValue(0)),
    durationSec: v.pipe(v.number(), v.finite(), v.minValue(0)),
    text: v.string(),
});

/**
 * Strict transcript submission owned by one content capture session.
 */
export const requestServerAnalysisPayloadSchema = v.strictObject({
    sessionId: serverAnalysisSessionIdSchema,
    videoId: youtubeVideoIdSchema,
    durationSec: v.optional(
        v.pipe(
            v.number(),
            v.finite(),
            v.minValue(0),
            v.maxValue(MAX_TRANSCRIPT_TIMELINE_SEC),
        ),
    ),
    languageCode: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
    segments: v.array(runtimeCaptionSegmentSchema),
});

/**
 * Content-to-background payload requesting analysis of captured captions.
 */
export type RequestServerAnalysisPayload = v.InferOutput<
    typeof requestServerAnalysisPayloadSchema
>;

/**
 * Strict runtime envelope for an initial Server transcript submission.
 */
export const requestServerAnalysisRuntimeMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.REQUEST_SERVER_ANALYSIS),
    payload: requestServerAnalysisPayloadSchema,
});

/**
 * Watch-open readiness probe for a video assigned to the Private BYOK route.
 */
export interface PreflightByokSetupPayload {
    /**
     * Video the readiness probe is scoped to.
     */
    videoId: string;
}

/**
 * Ack for a caption-independent Private BYOK readiness probe.
 */
export type PreflightByokSetupResponse = | { ok: true; status: 'inactive' | 'ready' | 'setup_required' }
    | { ok: false; error: string };

/**
 * Typed readiness acknowledgement lets background distinguish the current
 * content protocol from an invalidated or older content bundle.
 */
export const contentScriptReadyResponseSchema = v.strictObject({
    ok: v.literal(true),
    protocolVersion: v.literal(CONTENT_SCRIPT_PROTOCOL_VERSION),
    extensionVersion: extensionVersionSchema,
});

/**
 * Readiness acknowledgement returned by the active watch content script.
 */
export type ContentScriptReadyResponse = v.InferOutput<
    typeof contentScriptReadyResponseSchema
>;

/**
 * Strict route probe prevents background from trusting stale asynchronous work.
 */
export const contentRouteStatusRequestSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.CONTENT_ROUTE_STATUS),
});

/**
 * Live content-owned route proof replaces privileged reads of `Tab.url`.
 */
export const contentRouteStatusResponseSchema = v.strictObject({
    ok: v.literal(true),
    protocolVersion: v.literal(CONTENT_SCRIPT_PROTOCOL_VERSION),
    extensionVersion: extensionVersionSchema,
    videoId: v.nullable(youtubeVideoIdSchema),
    enabled: v.boolean(),
    analysisMode: v.nullable(analysisModeSchema),
    serverSessionId: v.nullable(serverAnalysisSessionIdSchema),
});

/**
 * Request used only between background and the isolated watch bundle.
 */
export type ContentRouteStatusRequest = v.InferOutput<
    typeof contentRouteStatusRequestSchema
>;

/**
 * Current content route identity returned to background ownership checks.
 */
export type ContentRouteStatusResponse = v.InferOutput<
    typeof contentRouteStatusResponseSchema
>;

/**
 * Strict identity-bearing poll payload that survives worker suspension.
 */
export const refreshServerAnalysisStatusPayloadSchema = v.strictObject({
    sessionId: serverAnalysisSessionIdSchema,
    videoId: youtubeVideoIdSchema,
    jobId: v.pipe(v.string(), v.minLength(1), v.maxLength(160)),
    identity: serverTranscriptIdentitySchema,
});

/**
 * Content-to-background payload requesting a pollable server job status.
 */
export type RefreshServerAnalysisStatusPayload = v.InferOutput<
    typeof refreshServerAnalysisStatusPayloadSchema
>;

/**
 * Strict runtime envelope for polling one authoritative transcript identity.
 */
export const refreshServerAnalysisStatusRuntimeMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.REFRESH_SERVER_ANALYSIS_STATUS),
    payload: refreshServerAnalysisStatusPayloadSchema,
});

/**
 * Terminal server-analysis statuses acknowledged by background polling.
 */
export type ServerAnalysisTerminalStatus = | 'ready'
    | 'no_promo'
    | 'unavailable'
    | 'error'
    | 'rate_limited';

const serverProcessingAckSchema = v.strictObject({
    ok: v.literal(true),
    status: v.literal('processing'),
    jobId: v.pipe(v.string(), v.minLength(1), v.maxLength(160)),
    pollAfterSec: v.pipe(v.number(), v.integer(), v.minValue(1)),
    identity: serverTranscriptIdentitySchema,
});

/**
 * Processing acknowledgement carrying the server-authoritative identity.
 */
export type ServerProcessingAck = v.InferOutput<
    typeof serverProcessingAckSchema
>;

/**
 * Strict acknowledgement returned after background handles a Server request.
 */
export const requestServerAnalysisResponseSchema = v.union([
    serverProcessingAckSchema,
    v.strictObject({ ok: v.literal(true), status: v.literal('inactive') }),
    v.strictObject({
        ok: v.literal(true),
        status: v.literal('resubmit_required'),
    }),
    v.strictObject({
        ok: v.literal(true),
        status: v.picklist([
            'ready',
            'no_promo',
            'unavailable',
            'error',
            'rate_limited',
        ] as const),
    }),
    v.strictObject({ ok: v.literal(false), error: v.string() }),
]);

/**
 * Ack returned after the background updates server detection state.
 */
export type RequestServerAnalysisResponse = v.InferOutput<
    typeof requestServerAnalysisResponseSchema
>;

/**
 * Ack returned after the background refreshes a pollable server job status.
 */
export type RefreshServerAnalysisStatusResponse = RequestServerAnalysisResponse;

/**
 * Result of opening a sanitized GitHub server-analysis report.
 */
export type OpenServerAnalysisIssueResponse = | { ok: true }
    | { ok: false; error: string };

/**
 * Serialized provider availability state sent over runtime messages.
 */
export type ProviderAvailabilityMessage = (typeof PROVIDER_AVAILABILITY)[keyof typeof PROVIDER_AVAILABILITY];

/**
 * Provider registry item exposed to extension UI.
 */
export interface ProviderListItem {
    /**
     * Provider identifier.
     */
    id: string;

    /**
     * User-facing provider name.
     */
    displayName: string;

    /**
     * Current serialized availability of this provider.
     */
    availability: ProviderAvailabilityMessage;
}

/**
 * Active provider metadata used by legacy provider-first UI paths.
 */
export type GetActiveProviderResponse = | { ok: true; providerId: string; displayName: string; modelName: string }
    | { ok: false; error: string };

/**
 * Result of changing the active provider through legacy provider messages.
 */
export type SetActiveProviderResponse = | { ok: true }
    | { ok: false; error: string };

/**
 * Provider list response returned to extension UI.
 */
export type GetProviderListResponse = | { ok: true; providers: ProviderListItem[] }
    | { ok: false; error: string };

/**
 * Chrome Prompt API readiness and download progress response.
 */
export type GetChromePromptApiStatusResponse = | {
    ok: true;
    availability: ProviderAvailabilityMessage;
    downloadProgress: number | null;
}
    | { ok: false; error: string };

/**
 * Result of requesting Chrome Prompt API model download.
 */
export type TriggerChromeModelDownloadResponse = | { ok: true }
    | { ok: false; error: string };

/**
 * Response from slug validation: format check + optional API check.
 */
export type ValidateOpenRouterModelResponse = | { ok: true; valid: true; unverified?: boolean }
    | { ok: true; valid: false; reason: 'invalid_format' | 'not_found' }
    | { ok: false; error: string };

/**
 * User-facing model option serialized for options and popup UI.
 */
export interface DetectionModelMessage {
    /**
     * Stable provider-prefixed identifier persisted as the active model.
     */
    id: string;

    /**
     * User-facing model name shown in selection UI.
     */
    label: string;

    /**
     * Provider this model routes through.
     */
    providerId: ProviderId;

    /**
     * User-facing name of the provider this model routes through.
     */
    providerLabel: string;

    /**
     * Provider-native model name (not the prefixed id) sent in requests.
     */
    modelName: string;

    /**
     * Whether using this model requires a configured provider connection.
     */
    requiresConnection: boolean;

    /**
     * Current serialized availability of this model's provider.
     */
    availability: ProviderAvailabilityMessage;
}

export const CONNECTION_STATUS = {
    Missing: 'missing',
    Saved: 'saved',
} as const;

/**
 * Saved/missing key state for a provider connection row.
 */
export type ConnectionStatus = (typeof CONNECTION_STATUS)[keyof typeof CONNECTION_STATUS];

/**
 * Provider connection row sent to the model-first settings UI.
 */
export interface ConnectionEntryMessage {
    /**
     * Provider this connection row configures.
     */
    providerId: ConnectionProviderId;

    /**
     * User-facing name of the provider this connection row configures.
     */
    providerLabel: string;

    /**
     * Whether the currently active model needs this connection to work.
     */
    requiredForActiveModel: boolean;

    /**
     * Masked form of the saved API key for display, or `null` when unset.
     */
    apiKeyMasked: string | null;

    /**
     * Whether a key is currently saved for this provider.
     */
    status: ConnectionStatus;

    /**
     * Whether the optional host permission for this provider is granted.
     */
    hostAccessStatus: ProviderHostAccessStatus;
}

/**
 * Complete model-first settings snapshot for options and popup.
 */
export type GetModelSettingsResponse = | {
    ok: true;
    activeModelId: string;
    models: DetectionModelMessage[];
    connections: ConnectionEntryMessage[];
    customOpenRouterModels: string[];
}
    | { ok: false; error: string };

/**
 * Result of persisting a new active detection model.
 */
export type SetActiveModelResponse = | { ok: true }
    | { ok: false; error: string };

/**
 * Result of saving a provider connection key.
 */
export type SaveConnectionKeyResponse = | { ok: true; apiKeyMasked: string | null }
    | { ok: false; error: string };

/**
 * Extension-only connection failures remain separate from provider errors.
 */
export const PROVIDER_CONNECTION_FAILURE_CODE = {
    HostAccessRequired: 'host_access_required',
} as const;

/**
 * A revoked optional grant tells options to restore an explicit access action.
 */
export interface ProviderHostAccessRequiredFailure {
    /**
     * Discriminates this failure from a successful result.
     */
    ok: false;

    /**
     * Marks the failure as a revoked optional host permission.
     */
    code: typeof PROVIDER_CONNECTION_FAILURE_CODE.HostAccessRequired;

    /**
     * Provider whose host permission was revoked.
     */
    providerId: ConnectionProviderId;
}

/**
 * Result of validating a draft or saved provider connection key.
 */
export type TestConnectionKeyResponse = | { ok: true; valid: true }
    | { ok: true; valid: false; error: string }
    | { ok: false; error: string; retryable?: boolean | undefined }
    | ProviderHostAccessRequiredFailure;

/**
 * Connection provider validation excludes non-network built-in providers.
 */
const connectionProviderIdSchema = v.union([
    v.literal(PROVIDER_ID.OpenRouter),
    v.literal(PROVIDER_ID.OpenAI),
]);

/**
 * Strict response parsing prevents provider or runtime text from bypassing UI
 * classification through unrecognized fields.
 */
const testConnectionKeyResponseSchema = v.union([
    v.strictObject({
        ok: v.literal(true),
        valid: v.literal(true),
    }),
    v.strictObject({
        ok: v.literal(true),
        valid: v.literal(false),
        error: v.string(),
    }),
    v.strictObject({
        ok: v.literal(false),
        error: v.string(),
        retryable: v.optional(v.boolean()),
    }),
    v.strictObject({
        ok: v.literal(false),
        code: v.literal(
            PROVIDER_CONNECTION_FAILURE_CODE.HostAccessRequired,
        ),
        providerId: connectionProviderIdSchema,
    }),
]);

/**
 * Narrows an untrusted runtime reply before options may classify it.
 *
 * @param value - Unknown response returned through runtime messaging.
 *
 * @returns Parsed documented response, or `null` for malformed data.
 */
export function parseTestConnectionKeyResponse(
    value: unknown,
): TestConnectionKeyResponse | null {
    const parsed = v.safeParse(testConnectionKeyResponseSchema, value);
    return parsed.success ? parsed.output : null;
}

/**
 * Log level for content-to-background log forwarding.
 */
export type ContentLogLevel = 'info' | 'warn' | 'error';

/**
 * Union of all runtime messages routed through the background service worker.
 */
export type TopSkipRuntimeMessage = | { type: typeof TOPSKIP_MESSAGE.CONTENT_SCRIPT_READY }
    | { type: typeof TOPSKIP_MESSAGE.CONTENT_ROUTE_STATUS }
    | { type: typeof TOPSKIP_MESSAGE.GET_PREFS }
    | { type: typeof TOPSKIP_MESSAGE.SET_PREFS; enabled: boolean }
    | {
        type: typeof TOPSKIP_MESSAGE.SET_ANALYSIS_MODE;
        analysisMode: AnalysisMode;
    }
    | { type: typeof TOPSKIP_MESSAGE.SET_THEME; theme: ThemePreference }
    | { type: typeof TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER }
    | {
        type: typeof TOPSKIP_MESSAGE.SET_ACTIVE_PROVIDER;
        providerId: string;
    }
    | { type: typeof TOPSKIP_MESSAGE.GET_PROVIDER_LIST }
    | { type: typeof TOPSKIP_MESSAGE.GET_MODEL_SETTINGS }
    | {
        type: typeof TOPSKIP_MESSAGE.SET_ACTIVE_MODEL;
        modelId: string;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.SAVE_CONNECTION_KEY;
        providerId: ConnectionProviderId;
        apiKey: string;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.TEST_CONNECTION_KEY;
        providerId: ConnectionProviderId;
        apiKey?: string;
    }
    | { type: typeof TOPSKIP_MESSAGE.PREFS_UPDATED; prefs: UserPreferences }
    | {
        type: typeof TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT;
        payload: CaptionsFromContentPayload;
    }
    | { type: typeof TOPSKIP_MESSAGE.GET_OPENROUTER_CONFIG }
    | {
        type: typeof TOPSKIP_MESSAGE.SET_OPENROUTER_CONFIG;
        apiKey: string;
        model: string;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.ADD_OPENROUTER_CUSTOM_MODEL;
        slug: string;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.REMOVE_OPENROUTER_CUSTOM_MODEL;
        slug: string;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.VALIDATE_OPENROUTER_MODEL;
        slug: string;
        apiKey: string;
    }
    | { type: typeof TOPSKIP_MESSAGE.GET_DETECTION_STATUS }
    | { type: typeof TOPSKIP_MESSAGE.REATTACH_CONTENT_SCRIPT }
    | {
        type: typeof TOPSKIP_MESSAGE.PREFLIGHT_BYOK_SETUP;
        payload: PreflightByokSetupPayload;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.SERVER_ANALYSIS_SESSION_EVENT;
        payload: ServerAnalysisSessionEventPayload;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.REQUEST_SERVER_ANALYSIS;
        payload: RequestServerAnalysisPayload;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.REFRESH_SERVER_ANALYSIS_STATUS;
        payload: RefreshServerAnalysisStatusPayload;
    }
    | { type: typeof TOPSKIP_MESSAGE.OPEN_SERVER_ANALYSIS_ISSUE }
    | {
        type: typeof TOPSKIP_MESSAGE.DEV_SET_DETECTION_STATUS;
        state: PromoDetectionStatePayload | null;
    }
    | PromoDetectionUpdatedMessage
    | {
        type: typeof TOPSKIP_MESSAGE.PROMO_BLOCKS_DETECTED;
        source: ServerPromoDetectionSource;
        sessionId: string;
        videoId: string;
        promoBlocks: PromoBlock[];

        /**
         * True when the chunk plan was capped, a chunk failed, or the merged
         * transcript hit the global safety cap (same meaning as detection
         * status payload).
         */
        partialCoverage?: boolean;
    }
    | {
        type: typeof TOPSKIP_MESSAGE.PROMO_BLOCKS_DETECTED;
        source: typeof PROMO_DETECTION_SOURCE.LocalProvider;
        videoId: string;
        promoBlocks: PromoBlock[];
        partialCoverage?: boolean;
    }
    | { type: typeof TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS }
    | { type: typeof TOPSKIP_MESSAGE.TRIGGER_CHROME_MODEL_DOWNLOAD }
    | {
        type: typeof TOPSKIP_MESSAGE.CONTENT_LOG;
        level: ContentLogLevel;
        args: unknown[];
    }
    | {
        type: typeof TOPSKIP_MESSAGE.DEBUG_LOG_APPEND;
        payload: DebugLogAppendPayload;
    }
    | { type: typeof TOPSKIP_MESSAGE.GET_DEBUG_LOG_STATUS }
    | { type: typeof TOPSKIP_MESSAGE.GET_DEBUG_LOG_PREVIEW }
    | { type: typeof TOPSKIP_MESSAGE.GET_DEBUG_LOG_BUNDLE }
    | { type: typeof TOPSKIP_MESSAGE.SET_DEBUG_LOGGING; enabled: boolean }
    | DebugLogStateUpdatedMessage
    | {
        type: typeof TOPSKIP_MESSAGE.DEV_SEED_DEBUG_LOG;
        payload: DevSeedDebugLogPayload;
    };

/**
 * Narrows an opaque runtime `message` to the specific member of
 * {@link TopSkipRuntimeMessage} whose `type` equals `T['type']`.
 *
 * Checks only the `type` discriminant — no schema traversal — so callers can
 * rely on the TypeScript-typed payload without runtime schema boilerplate.
 *
 * @param type - The expected `type` literal (from `TOPSKIP_MESSAGE.*`).
 * @param message - Opaque value from `runtime.onMessage`.
 *
 * @returns The narrowed message, or `undefined` when the type does not match.
 */
export function pickMessage<K extends TopSkipRuntimeMessage['type']>(
    type: K,
    message: unknown,
): Extract<TopSkipRuntimeMessage, { type: K }> | undefined {
    if (
        message === null
        || typeof message !== 'object'
        || Reflect.get(message, 'type') !== type
    ) {
        return undefined;
    }
    return message as Extract<TopSkipRuntimeMessage, { type: K }>;
}

/**
 * Response from reading stored user preferences.
 */
export type GetPrefsResponse = | {
    ok: true;
    prefs: UserPreferences;

    /**
     * Whether the Debug logging switch is on; sibling of `prefs`, never
     * part of the preferences schema.
     */
    debugLogEnabled: boolean;
}
    | { ok: false; error: string };

/**
 * Result of saving user preferences.
 */
export type SetPrefsResponse = { ok: true } | { ok: false; error: string };

/**
 * Result of changing the selected analysis route without replacing BYOK setup.
 */
export type SetAnalysisModeResponse = | { ok: true; prefs: UserPreferences }
    | { ok: false; error: string };

/**
 * Result of saving the shared interface theme.
 */
export type SetThemeResponse = | { ok: true; prefs: UserPreferences }
    | { ok: false; error: string };

/**
 * Ack for {@link TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT}.
 */
export type CaptionsFromContentAck = | { ok: true }
    | { ok: false; error: string };

/**
 * Message sent over the long-lived prefs port from the background to
 * connected extension pages.
 */
export interface PrefsPortMessage {
    /**
     * Discriminant identifying this message.
     */
    type: typeof TOPSKIP_MESSAGE.PREFS_UPDATED;

    /**
     * Full updated preferences broadcast to connected pages.
     */
    prefs: UserPreferences;
}

/**
 * Valibot schema for {@link PrefsPortMessage} and the equivalent
 * `runtime.sendMessage` broadcast. Exported so both the background
 * broadcast path and content-script receivers can parse it without
 * duplicating the definition.
 */
export const prefsUpdatedMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.PREFS_UPDATED),
    prefs: userPreferencesSchema,
});

/**
 * Type guard for messages received on a prefs port.
 *
 * @param msg Unknown value from `port.onMessage`.
 *
 * @returns Whether `msg` is a valid {@link PrefsPortMessage}.
 */
export function isPrefsPortMessage(msg: unknown): msg is PrefsPortMessage {
    return v.safeParse(prefsUpdatedMessageSchema, msg).success;
}

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_PREFS}.
 */
export const getPrefsMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.GET_PREFS),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.SET_PREFS}.
 */
export const setPrefsMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.SET_PREFS),
    enabled: v.boolean(),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_OPENROUTER_CONFIG}.
 */
export const getOpenRouterConfigMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.GET_OPENROUTER_CONFIG),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.SET_OPENROUTER_CONFIG}.
 */
export const setOpenRouterConfigMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.SET_OPENROUTER_CONFIG),
    apiKey: v.string(),
    model: v.string(),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.ADD_OPENROUTER_CUSTOM_MODEL}.
 */
export const addOpenRouterCustomModelMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.ADD_OPENROUTER_CUSTOM_MODEL),
    slug: v.string(),
});

/**
 * Valibot schema for
 * {@link TOPSKIP_MESSAGE.REMOVE_OPENROUTER_CUSTOM_MODEL}.
 */
export const removeOpenRouterCustomModelMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.REMOVE_OPENROUTER_CUSTOM_MODEL),
    slug: v.string(),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.VALIDATE_OPENROUTER_MODEL}.
 */
export const validateOpenRouterModelMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.VALIDATE_OPENROUTER_MODEL),
    slug: v.string(),
    apiKey: v.string(),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_DETECTION_STATUS}.
 */
export const getDetectionStatusMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.GET_DETECTION_STATUS),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.REATTACH_CONTENT_SCRIPT}.
 */
export const reattachContentScriptMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.REATTACH_CONTENT_SCRIPT),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER}.
 */
export const getActiveProviderMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_PROVIDER_LIST}.
 */
export const getProviderListMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.GET_PROVIDER_LIST),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.SET_ACTIVE_PROVIDER}.
 */
export const setActiveProviderMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.SET_ACTIVE_PROVIDER),
    providerId: v.pipe(v.string(), v.minLength(1)),
});

/**
 * Valibot schema for
 * {@link TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS}.
 */
export const getChromePromptApiStatusMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS),
});

/**
 * Valibot schema for
 * {@link TOPSKIP_MESSAGE.TRIGGER_CHROME_MODEL_DOWNLOAD}.
 */
export const triggerChromeModelDownloadMessageSchema = v.object({
    type: v.literal(TOPSKIP_MESSAGE.TRIGGER_CHROME_MODEL_DOWNLOAD),
});

/**
 * Structural schema for a single promo block.
 */
const promoBlockSchema = v.strictObject({
    startSec: v.number(),
    endSec: v.optional(v.number()),
    confidence: v.optional(v.picklist(['low', 'medium', 'high'] as const)),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.PROMO_BLOCKS_DETECTED}.
 */
export const promoBlocksDetectedMessageSchema = v.union([
    v.strictObject({
        type: v.literal(TOPSKIP_MESSAGE.PROMO_BLOCKS_DETECTED),
        source: v.picklist([
            PROMO_DETECTION_SOURCE.Server,
            PROMO_DETECTION_SOURCE.LocalCache,
            PROMO_DETECTION_SOURCE.ServerCache,
        ] as const),
        sessionId: serverAnalysisSessionIdSchema,
        videoId: youtubeVideoIdSchema,
        promoBlocks: v.array(promoBlockSchema),
        partialCoverage: v.optional(v.boolean()),
    }),
    v.strictObject({
        type: v.literal(TOPSKIP_MESSAGE.PROMO_BLOCKS_DETECTED),
        source: v.literal(PROMO_DETECTION_SOURCE.LocalProvider),
        videoId: youtubeVideoIdSchema,
        promoBlocks: v.array(promoBlockSchema),
        partialCoverage: v.optional(v.boolean()),
    }),
]);

/**
 * Session-discriminated promo blocks delivered to playback logic.
 */
export type PromoBlocksDetectedMessage = v.InferOutput<
    typeof promoBlocksDetectedMessageSchema
>;

// ───────────────────────────────────────── Debug logging ──────────────────

/**
 * Refusal for control/read messages from non-extension senders and for
 * append messages from extension pages.
 */
export const UNTRUSTED_SENDER_ERROR = 'Untrusted sender.';

/**
 * Refusal returned by the seeding hook in beta/release builds.
 */
export const DEV_SEED_DISABLED_ERROR = 'Dev debug log seeding is disabled.';

/**
 * Non-negative integer counter (drop counts, event counts, byte sizes).
 */
const nonNegativeIntegerSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

/**
 * Bounded scalar a content event field may carry on the wire.
 */
const debugLogFieldValueSchema = v.union([
    v.pipe(v.string(), v.maxLength(DEBUG_LOG_MAX_FIELD_STRING_LENGTH)),
    v.pipe(v.number(), v.finite()),
    v.boolean(),
    v.null(),
]);

/**
 * Backend job id as logged: an opaque URL-safe token (`job-<uuid>` or a
 * fixture token), never free text.
 */
const debugLogJobIdSchema = v.pipe(v.string(), v.regex(JOB_ID_PATTERN));

/**
 * One content-originated event. Timestamps, tab id, source and sequence are
 * assigned by the background; `ageMs` lets it back-date batched events so
 * they keep their relative order.
 */
export const debugLogContentEventSchema = v.strictObject({
    event: debugLogEventNameSchema,
    ageMs: nonNegativeIntegerSchema,
    video: v.optional(youtubeVideoIdSchema),
    session: v.optional(serverAnalysisSessionIdSchema),
    job: v.optional(debugLogJobIdSchema),
    fields: v.record(
        v.pipe(v.string(), v.maxLength(DEBUG_LOG_MAX_FIELD_KEY_LENGTH)),
        debugLogFieldValueSchema,
    ),
});

/**
 * Validated content event.
 */
export type DebugLogContentEvent = v.InferOutput<
    typeof debugLogContentEventSchema
>;

/**
 * Bounded batch plus the client's drop counters since its last batch.
 */
export const debugLogAppendPayloadSchema = v.strictObject({
    events: v.pipe(
        v.array(debugLogContentEventSchema),
        v.maxLength(DEBUG_LOG_APPEND_MAX_EVENTS),
    ),
    dropped: v.optional(
        v.strictObject({
            [DEBUG_LOG_DROP_REASON.Coalesced]: nonNegativeIntegerSchema,
            [DEBUG_LOG_DROP_REASON.Ceiling]: nonNegativeIntegerSchema,
            [DEBUG_LOG_DROP_REASON.Unreachable]: nonNegativeIntegerSchema,
        }),
    ),
});

/**
 * Validated append payload.
 */
export type DebugLogAppendPayload = v.InferOutput<
    typeof debugLogAppendPayloadSchema
>;

/**
 * Strict runtime envelope for {@link TOPSKIP_MESSAGE.DEBUG_LOG_APPEND}.
 */
export const debugLogAppendRuntimeMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.DEBUG_LOG_APPEND),
    payload: debugLogAppendPayloadSchema,
});

/**
 * Reply to an append: the current switch state so the client can stop
 * batching once logging is off.
 */
export type DebugLogAppendResponse = | { ok: true; enabled: boolean }
    | { ok: false; error: string };

/**
 * Dropped-event counters by reason.
 */
export type DebugLogDroppedCounters = Record<DebugLogDropReason, number>;

/**
 * Switch state and store counters shared by Options, popup and the export
 * header; `revision` changes on every persisted mutation so the preview is
 * re-read only when needed.
 */
export const debugLogStatusPayloadSchema = v.strictObject({
    enabled: v.boolean(),
    hasLog: v.boolean(),
    enabledAtMs: v.nullable(v.number()),
    disabledAtMs: v.nullable(v.number()),
    eventCount: nonNegativeIntegerSchema,
    sizeBytes: nonNegativeIntegerSchema,
    capBytes: nonNegativeIntegerSchema,
    evictedCount: nonNegativeIntegerSchema,
    oldestRetainedMs: v.nullable(v.number()),
    dropped: v.strictObject({
        [DEBUG_LOG_DROP_REASON.Incognito]: nonNegativeIntegerSchema,
        [DEBUG_LOG_DROP_REASON.Coalesced]: nonNegativeIntegerSchema,
        [DEBUG_LOG_DROP_REASON.Ceiling]: nonNegativeIntegerSchema,
        [DEBUG_LOG_DROP_REASON.Unreachable]: nonNegativeIntegerSchema,
        [DEBUG_LOG_DROP_REASON.Lost]: nonNegativeIntegerSchema,
    }),
    revision: nonNegativeIntegerSchema,
});

/**
 * Validated status payload.
 */
export type DebugLogStatusPayload = v.InferOutput<
    typeof debugLogStatusPayloadSchema
>;

/**
 * Reply to {@link TOPSKIP_MESSAGE.GET_DEBUG_LOG_STATUS}.
 */
export const getDebugLogStatusResponseSchema = v.variant('ok', [
    v.strictObject({ ok: v.literal(true), status: debugLogStatusPayloadSchema }),
    v.strictObject({ ok: v.literal(false), error: v.string() }),
]);

/**
 * Status reply type.
 */
export type GetDebugLogStatusResponse = v.InferOutput<
    typeof getDebugLogStatusResponseSchema
>;

/**
 * Reply to {@link TOPSKIP_MESSAGE.GET_DEBUG_LOG_PREVIEW}: the bounded tail
 * of the log plus the revision it was read at.
 */
export const getDebugLogPreviewResponseSchema = v.variant('ok', [
    v.strictObject({
        ok: v.literal(true),
        text: v.string(),
        shownBytes: nonNegativeIntegerSchema,
        totalBytes: nonNegativeIntegerSchema,
        revision: nonNegativeIntegerSchema,
    }),
    v.strictObject({ ok: v.literal(false), error: v.string() }),
]);

/**
 * Preview reply type.
 */
export type GetDebugLogPreviewResponse = v.InferOutput<
    typeof getDebugLogPreviewResponseSchema
>;

/**
 * Reply to {@link TOPSKIP_MESSAGE.GET_DEBUG_LOG_BUNDLE}: the full plain-text
 * bundle built from an immutable snapshot and its snapshot instant.
 */
export const getDebugLogBundleResponseSchema = v.variant('ok', [
    v.strictObject({
        ok: v.literal(true),
        text: v.string(),
        exportedAtMs: v.number(),
    }),
    v.strictObject({ ok: v.literal(false), error: v.string() }),
]);

/**
 * Bundle reply type.
 */
export type GetDebugLogBundleResponse = v.InferOutput<
    typeof getDebugLogBundleResponseSchema
>;

/**
 * Reply to {@link TOPSKIP_MESSAGE.SET_DEBUG_LOGGING}.
 */
export const setDebugLoggingResponseSchema = v.variant('ok', [
    v.strictObject({ ok: v.literal(true), status: debugLogStatusPayloadSchema }),
    v.strictObject({ ok: v.literal(false), error: v.string() }),
]);

/**
 * Switch reply type.
 */
export type SetDebugLoggingResponse = v.InferOutput<
    typeof setDebugLoggingResponseSchema
>;

/**
 * Minimal on/off push to content tabs and extension pages.
 */
export const debugLogStateUpdatedMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.DEBUG_LOG_STATE_UPDATED),
    enabled: v.boolean(),
});

/**
 * Push message type.
 */
export type DebugLogStateUpdatedMessage = v.InferOutput<
    typeof debugLogStateUpdatedMessageSchema
>;

/**
 * Type guard for the switch-state push received by content and UI pages.
 *
 * @param msg - Unknown value from `runtime.onMessage`.
 *
 * @returns Whether `msg` is a valid {@link DebugLogStateUpdatedMessage}.
 */
export function isDebugLogStateUpdatedMessage(
    msg: unknown,
): msg is DebugLogStateUpdatedMessage {
    return v.safeParse(debugLogStateUpdatedMessageSchema, msg).success;
}

/**
 * Store states the dev-only seeding hook can install.
 */
export const DEV_DEBUG_LOG_SEED_STATE = {
    OffEmpty: 'off-empty',
    OffStored: 'off-stored',
    On: 'on',
} as const;

/**
 * Seed state literal.
 */
export type DevDebugLogSeedState = (typeof DEV_DEBUG_LOG_SEED_STATE)[keyof typeof DEV_DEBUG_LOG_SEED_STATE];

/**
 * Dev-only seeding payload; `approxBytes` fills the store to a near-cap size.
 */
export const devSeedDebugLogPayloadSchema = v.strictObject({
    state: v.picklist(Object.values(DEV_DEBUG_LOG_SEED_STATE)),
    approxBytes: v.optional(
        v.pipe(nonNegativeIntegerSchema, v.maxValue(DEBUG_LOG_CAP_BYTES)),
    ),
});

/**
 * Seeding payload type.
 */
export type DevSeedDebugLogPayload = v.InferOutput<
    typeof devSeedDebugLogPayloadSchema
>;

/**
 * Strict envelope for {@link TOPSKIP_MESSAGE.DEV_SEED_DEBUG_LOG}.
 */
export const devSeedDebugLogRuntimeMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.DEV_SEED_DEBUG_LOG),
    payload: devSeedDebugLogPayloadSchema,
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_DEBUG_LOG_STATUS}.
 */
export const getDebugLogStatusMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.GET_DEBUG_LOG_STATUS),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_DEBUG_LOG_PREVIEW}.
 */
export const getDebugLogPreviewMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.GET_DEBUG_LOG_PREVIEW),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.GET_DEBUG_LOG_BUNDLE}.
 */
export const getDebugLogBundleMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.GET_DEBUG_LOG_BUNDLE),
});

/**
 * Valibot schema for {@link TOPSKIP_MESSAGE.SET_DEBUG_LOGGING}.
 */
export const setDebugLoggingMessageSchema = v.strictObject({
    type: v.literal(TOPSKIP_MESSAGE.SET_DEBUG_LOGGING),
    enabled: v.boolean(),
});
