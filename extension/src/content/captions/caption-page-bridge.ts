/**
 * @file MAIN-world declarative caption page bridge: wraps `fetch`/XHR to
 * observe timedtext responses, drives player caption activation, and answers
 * ISOLATED lifecycle commands over the page bridge contract.
 */

import {
    CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS,
    CAPTION_PAGE_BRIDGE_COMMAND,
    CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE,
    CAPTION_PAGE_BRIDGE_EVENT,
    CAPTION_PAGE_BRIDGE_KIND,
    CAPTION_PAGE_BRIDGE_PROTOCOL_VERSION,
    CAPTION_PAGE_BRIDGE_SOURCE,
    type CaptionPageBridgeCommand,
    parseCaptionPageBridgeCommandRequest,
    TIMEDTEXT_TRANSLATION_PARAM,
} from '@/content/captions/caption-page-bridge-contract';
import { readProperty, selectPreferredCaptionTrack } from '@/content/captions/caption-track-selection';
import {
    CAPTION_PAGE_BRIDGE_INSTALL_FLAG,
    CAPTION_PAGE_BRIDGE_TEARDOWN_FLAG,
} from '@/shared/caption-page-bridge-flags';

const INSTALL_FLAG = CAPTION_PAGE_BRIDGE_INSTALL_FLAG;
const TEARDOWN_FLAG = CAPTION_PAGE_BRIDGE_TEARDOWN_FLAG;
const TIMEDTEXT_PATH = '/api/timedtext';
const PLAYER_NOT_READY_REASON = 'player-not-ready';
const ACTIVATION_UNAVAILABLE_REASON = 'activation-unavailable';
const CAPTIONS_UNAVAILABLE_REASON = 'captions-unavailable';
const CAPTIONS_BUTTON_SELECTOR = '.ytp-subtitles-button[aria-pressed]';
const HIDE_STYLE_ID = 'topskip-caption-hide-style';
const CAPTION_HIDE_CSS = '#movie_player .ytp-caption-window-container,'
    + '#movie_player .caption-window{visibility:hidden!important;}';
const CAPTION_MODULE = 'captions';
const TRACKLIST_OPTION = 'tracklist';
const CAPTION_RELOAD_OPTION = 'reload';
const CAPTION_TRACK_OPTION = 'track';
const REFETCH_TRANSPORT = 'refetch';
const REFETCH_CREDENTIALS: RequestCredentials = 'same-origin';
const HTTP_SUCCESS_MIN = 200;
const HTTP_SUCCESS_MAX_EXCLUSIVE = 300;
const VERBOSE_CAPTURE_LOGS = typeof TOPSKIP_CAPTION_CAPTURE_VERBOSE_LOGS !== 'undefined'
    && TOPSKIP_CAPTION_CAPTURE_VERBOSE_LOGS;
const AD_STATE_SELECTORS = [
    '.ytp-ad-player-overlay',
    '.ytp-ad-preview-container',
    '.ytp-ad-skip-button-container',
] as const;

/**
 * How a timedtext body reached the bridge: the player's own `fetch` or XHR,
 * or the bridge's untranslated refetch of a translated player request.
 */
type TimedtextTransport = 'fetch' | 'xhr' | typeof REFETCH_TRANSPORT;

/**
 * Sanitized timedtext URL metadata emitted from page-world capture.
 */
interface PageBridgeUrlShape {
    /**
     * Timedtext request path, without query string.
     */
    pathname: string;

    /**
     * Query parameter names present on the request; values are never included.
     */
    paramNames: string[];

    /**
     * Timedtext response format (`fmt` query param), or `null` when absent.
     */
    fmt: string | null;

    /**
     * Whether the request carried a `pot` (proof-of-origin token) parameter.
     */
    hasPot: boolean;
}

/**
 * Page-world message carrying a captured json3 timedtext response.
 */
interface PageBridgeCaptureMessage {
    /**
     * Fixed world tag identifying this message as MAIN-originated.
     */
    source: typeof CAPTION_PAGE_BRIDGE_SOURCE.Main;

    /**
     * Fixed message kind distinguishing this from a diagnostic message.
     */
    kind: 'timedtext-capture';

    /**
     * Video id parsed from the timedtext request's `v` parameter.
     */
    videoId: string | null;

    /**
     * Caption track language parsed from the `lang` parameter.
     */
    languageCode: string | null;

    /**
     * Raw timedtext response body.
     */
    body: string;

    /**
     * Response `Content-Type` header value, or `null` when absent.
     */
    contentType: string | null;

    /**
     * Length of `body` in characters.
     */
    bodyLength: number;

    /**
     * Sanitized request URL metadata for diagnostics.
     */
    urlShape: PageBridgeUrlShape;
}

/**
 * Page-world diagnostic message for bridge activation/capture stages.
 */
interface PageBridgeDiagnosticMessage {
    /**
     * Fixed world tag identifying this message as MAIN-originated.
     */
    source: typeof CAPTION_PAGE_BRIDGE_SOURCE.Main;

    /**
     * Fixed message kind distinguishing this from a capture message.
     */
    kind: 'diagnostic';

    /**
     * Diagnostic stage name.
     */
    stage: string;

    /**
     * Video id involved in this stage, when known.
     */
    videoId?: string | null;

    /**
     * Whether the observed response belongs to the active video.
     */
    videoMatches?: boolean;

    /**
     * Caption track language involved in this stage, when known.
     */
    languageCode?: string | null;

    /**
     * How the timedtext body reached the bridge, when applicable.
     */
    transport?: TimedtextTransport;

    /**
     * HTTP status of the timedtext response, when applicable.
     */
    status?: number | undefined;

    /**
     * Response body length, when applicable.
     */
    bodyLength?: number | undefined;

    /**
     * Response `Content-Type` header, when applicable.
     */
    contentType?: string | null;

    /**
     * Sanitized request URL metadata, when applicable.
     */
    urlShape?: PageBridgeUrlShape;

    /**
     * Whether the stage's operation succeeded, when applicable.
     */
    ok?: boolean;

    /**
     * Stable diagnostic reason, when applicable.
     */
    reason?: string;

    /**
     * Human-readable failure text, when the stage reports a failure.
     */
    error?: string;

    /**
     * Whether captions were on before the bridge touched the player, when known.
     */
    wasOn?: boolean | null;

    /**
     * Whether the user changed the caption toggle, when known.
     */
    userIntervened?: boolean;

    /**
     * Caption-menu button pressed, when applicable.
     */
    buttonPressed?: string | null;

    /**
     * Whether the caption-hide style is currently present, when applicable.
     */
    hideStylePresent?: boolean;

    /**
     * Number of caption tracks observed, when known.
     */
    hasTracks?: number | null;

    /**
     * Action names performed by the bridge, when applicable.
     */
    actions?: string[];
}

/**
 * Union of page-world messages accepted by the content script listener.
 */
type PageBridgeMessage = PageBridgeCaptureMessage | PageBridgeDiagnosticMessage;

/**
 * Logical message shared by both page-to-content transports.
 */
type IdentifiedPageBridgeMessage = PageBridgeMessage & {
    messageId: string;
};

/**
 * The first caption state is retained until the entire active period ends.
 */
type CaptionRestoreSnapshot = Readonly<{
    wasOn: boolean;
}>;

/**
 * URL metadata stays outside page-owned XHR objects and disappears with them.
 */
interface XhrRequestMetadata {
    /**
     * Request URL captured from `XMLHttpRequest.open`, read back on `send`.
     */
    url: string;
}

/**
 * Installs the MAIN-world declarative bridge exactly once per document:
 * retires any previous bridge left by an old bundle, wraps `fetch`/XHR to
 * observe timedtext responses, and answers ISOLATED lifecycle commands.
 */
const installCaptionPageBridge = (): void => {
    const previousTeardown: unknown = Reflect.get(globalThis, TEARDOWN_FLAG);
    if (typeof previousTeardown === 'function') {
        try {
            Reflect.apply(previousTeardown, globalThis, []);
        } catch {
            // Page navigation may invalidate nodes while the old bridge retires.
        }
    }
    Reflect.set(globalThis, INSTALL_FLAG, true);

    const bridgeInstanceId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    let nextBridgeMessageSequence = 0;
    let nextCaptureGeneration = 0;
    let activeCaptureGeneration: number | null = null;
    let targetVideoId: string | null = null;
    let restoreSnapshot: CaptionRestoreSnapshot | null = null;
    let userIntervened = false;
    let trackedButton: Element | null = null;
    let activeLeaseTimer: ReturnType<typeof setTimeout> | null = null;
    let tornDown = false;
    // Tracks every untranslated refetch currently downloading its body, so a
    // capture that ends mid-download (Deactivate or teardown) can cancel it
    // instead of reading a multi-megabyte body to completion for nothing.
    const inFlightRefetchControllers = new Set<AbortController>();
    // Captured unbound on purpose: every call site re-supplies the receiver.
    // Captured before the wrapper is installed so the untranslated refetch
    // never passes through, and is never observed by, the bridge itself.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalFetch = window.fetch;

    const isCurrentGeneration = (generation: number): boolean => {
        return generation === activeCaptureGeneration;
    };

    const isJson3Timedtext = (rawUrl: string): URL | null => {
        try {
            const parsed = new URL(rawUrl, window.location.href);
            if (parsed.pathname !== TIMEDTEXT_PATH) {
                return null;
            }
            if (parsed.searchParams.get('fmt') !== 'json3') {
                return null;
            }
            return parsed;
        } catch {
            return null;
        }
    };

    const getSanitizedUrlShape = (parsed: URL): PageBridgeUrlShape => {
        return {
            pathname: parsed.pathname,
            paramNames: Array.from(parsed.searchParams.keys()).sort(),
            fmt: parsed.searchParams.get('fmt'),
            hasPot: parsed.searchParams.has('pot'),
        };
    };

    const postPageBridgeMessage = (
        message: PageBridgeMessage,
        generation?: number,
    ): void => {
        if (
            generation !== undefined
            && !isCurrentGeneration(generation)
        ) {
            return;
        }
        nextBridgeMessageSequence += 1;
        const identifiedMessage: IdentifiedPageBridgeMessage = {
            ...message,
            messageId: `${bridgeInstanceId}:${nextBridgeMessageSequence}`,
        };
        try {
            window.postMessage(identifiedMessage, window.location.origin);
        } catch {
            // The DOM event below remains available when cross-world messaging fails.
        }
        if (
            generation !== undefined
            && !isCurrentGeneration(generation)
        ) {
            return;
        }
        try {
            document.dispatchEvent(
                new CustomEvent(CAPTION_PAGE_BRIDGE_EVENT.PageMessage, {
                    detail: JSON.stringify(identifiedMessage),
                }),
            );
        } catch {
            // Capture must not interfere with YouTube when neither transport works.
        }
    };

    const postPageDiagnostic = (
        message: Omit<PageBridgeDiagnosticMessage, 'source' | 'kind'>,
        generation?: number,
    ): void => {
        // Generation-bound stages always post (the ISOLATED side applies the
        // switch, allow-list, caps and rate limit — the switch is never sent
        // here); stages outside a capture generation stay dev-only so the
        // bridge is observably dormant whenever no capture is active.
        if (generation === undefined && !VERBOSE_CAPTURE_LOGS) {
            return;
        }
        postPageBridgeMessage(
            {
                source: CAPTION_PAGE_BRIDGE_SOURCE.Main,
                kind: 'diagnostic',
                ...message,
            },
            generation,
        );
    };

    const postTimedtextCapture = (
        generation: number,
        transport: TimedtextTransport,
        parsed: URL,
        body: string,
        contentType: string | null,
        status: number,
    ): void => {
        if (!isCurrentGeneration(generation)) {
            return;
        }
        const videoMatches = parsed.searchParams.get('v') === targetVideoId;
        const urlShape = getSanitizedUrlShape(parsed);
        postPageDiagnostic(
            {
                stage: CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextObserved,
                videoMatches,
                transport,
                status,
                bodyLength: body.length,
                contentType,
                videoId: parsed.searchParams.get('v'),
                languageCode: parsed.searchParams.get('lang'),
                urlShape,
            },
            generation,
        );
        if (!videoMatches || !isCurrentGeneration(generation)) {
            return;
        }
        if (body.length === 0) {
            postPageBridgeMessage(
                {
                    source: CAPTION_PAGE_BRIDGE_SOURCE.Main,
                    kind: 'diagnostic',
                    stage: CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextEmptyBody,
                    transport,
                    status,
                    bodyLength: body.length,
                    videoId: parsed.searchParams.get('v'),
                    languageCode: parsed.searchParams.get('lang'),
                    urlShape,
                },
                generation,
            );
            return;
        }
        if (!body.trimStart().startsWith('{')) {
            postPageDiagnostic(
                {
                    stage: 'timedtext-non-json',
                    transport,
                    status,
                    bodyLength: body.length,
                    contentType,
                    videoId: parsed.searchParams.get('v'),
                    languageCode: parsed.searchParams.get('lang'),
                    urlShape,
                },
                generation,
            );
            return;
        }
        if (!isCurrentGeneration(generation)) {
            return;
        }
        postPageBridgeMessage(
            {
                source: CAPTION_PAGE_BRIDGE_SOURCE.Main,
                kind: 'timedtext-capture',
                videoId: parsed.searchParams.get('v'),
                languageCode: parsed.searchParams.get('lang'),
                body,
                contentType,
                bodyLength: body.length,
                urlShape,
            },
            generation,
        );
        postPageDiagnostic(
            {
                stage: 'timedtext-forwarded',
                transport,
                status,
                bodyLength: body.length,
                contentType,
                videoId: parsed.searchParams.get('v'),
                languageCode: parsed.searchParams.get('lang'),
                urlShape,
            },
            generation,
        );
    };

    /**
     * Rebuilds a translated timedtext URL with every `tlang` pair removed and
     * every other pair kept byte for byte, `pot` and the signature included.
     * Each pair is decoded the way `URLSearchParams` decodes it, so an
     * encoded parameter name cannot slip past the filter.
     *
     * @param translated - Parsed player request that carried `tlang`.
     *
     * @returns The same request asking for the source-language track.
     */
    const withoutTranslation = (translated: URL): URL => {
        const original = new URL(translated.href);
        original.search = translated.search
            .slice(1)
            .split('&')
            .filter(
                (pair) => !new URLSearchParams(pair).has(TIMEDTEXT_TRANSLATION_PARAM),
            )
            .join('&');
        return original;
    };

    /**
     * Fetches the source-language track the player would have requested had
     * the viewer not enabled YouTube's caption auto-translate, and hands the
     * body to the ordinary capture path.
     *
     * This stays a repeat of the player's own request rather than a new kind
     * of request: `tlang` is not listed in the URL's `sparams`, so it is not
     * covered by the signature and dropping it leaves the URL valid, and the
     * result is the exact request the player sends for the untranslated
     * track. It goes through the fetch captured at install, so the bridge
     * never observes its own request, with same-origin credentials like the
     * player's request. It runs only for an observed non-empty json3
     * response inside the current capture generation, once per such
     * response, and drops its result when the generation moved on; the
     * empty-body and non-JSON handling of the capture path apply to what it
     * gets back. Its own `AbortController` is aborted (see
     * `abortInFlightRefetches`) whenever the generation it started in ends,
     * so a still-downloading multi-megabyte body is not read to completion
     * for a capture nothing is waiting on any more; an abort surfaces here as
     * an ordinary fetch/read failure and is swallowed the same way.
     *
     * @param generation - Capture generation that observed the translation.
     * @param translated - Parsed translated player request.
     *
     * @returns Resolves after the refetch settled; never rejects.
     */
    const refetchUntranslated = async (
        generation: number,
        translated: URL,
    ): Promise<void> => {
        const original = withoutTranslation(translated);
        const controller = new AbortController();
        inFlightRefetchControllers.add(controller);
        const postRefetched = (
            ok: boolean,
            status?: number,
            bodyLength?: number,
        ): void => {
            postPageDiagnostic(
                {
                    stage: CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextOriginalRefetched,
                    transport: REFETCH_TRANSPORT,
                    ok,
                    status,
                    bodyLength,
                    videoId: original.searchParams.get('v'),
                    languageCode: original.searchParams.get('lang'),
                    urlShape: getSanitizedUrlShape(original),
                },
                generation,
            );
        };
        try {
            let response: Response;
            let body: string;
            try {
                response = await originalFetch.call(window, original.href, {
                    credentials: REFETCH_CREDENTIALS,
                    signal: controller.signal,
                });
                if (!isCurrentGeneration(generation)) {
                    controller.abort();
                    return;
                }
                if (!response.ok) {
                    postRefetched(false, response.status);
                    return;
                }
                body = await response.text();
            } catch {
                postRefetched(false);
                return;
            }
            if (!isCurrentGeneration(generation)) {
                return;
            }
            const resolved = isJson3Timedtext(response.url || original.href);
            if (resolved === null || resolved.searchParams.has(TIMEDTEXT_TRANSLATION_PARAM)) {
                postRefetched(false, response.status);
                return;
            }
            postRefetched(true, response.status, body.length);
            postTimedtextCapture(
                generation,
                REFETCH_TRANSPORT,
                resolved,
                body,
                response.headers.get('content-type'),
                response.status,
            );
        } finally {
            inFlightRefetchControllers.delete(controller);
        }
    };

    /**
     * Routes one successful player timedtext response: an untranslated json3
     * body goes to the capture path, while a non-empty machine-translated one
     * is only reported and replaced by its source-language refetch. The
     * translated body is never forwarded because its text is not what the
     * video says — translation mangles sponsor names — yet `lang` would
     * label it as the source language. An empty translated body carries no
     * translated text to replace, so it skips the refetch entirely and goes
     * straight to the capture path, the same as any other empty response.
     *
     * @param generation - Capture generation stamped on the request.
     * @param transport - Player transport that carried the response.
     * @param rawUrl - Final response URL, or the requested URL.
     * @param body - Response text.
     * @param contentType - Response content type, if any.
     * @param status - HTTP status.
     */
    const onTimedtextResponse = (
        generation: number,
        transport: TimedtextTransport,
        rawUrl: string,
        body: string,
        contentType: string | null,
        status: number,
    ): void => {
        if (!isCurrentGeneration(generation)) {
            return;
        }
        const parsed = isJson3Timedtext(rawUrl);
        if (parsed === null) {
            return;
        }
        const isTranslated = parsed.searchParams.has(
            TIMEDTEXT_TRANSLATION_PARAM,
        );
        // A stale translation must never trigger a second request for the previous video.
        if (!isTranslated || body.length === 0 || parsed.searchParams.get('v') !== targetVideoId) {
            postTimedtextCapture(
                generation,
                transport,
                parsed,
                body,
                contentType,
                status,
            );
            return;
        }
        postPageDiagnostic(
            {
                stage: CAPTION_PAGE_BRIDGE_DIAGNOSTIC_STAGE.TimedtextTranslated,
                transport,
                status,
                bodyLength: body.length,
                contentType,
                videoId: parsed.searchParams.get('v'),
                languageCode: parsed.searchParams.get('lang'),
                urlShape: getSanitizedUrlShape(parsed),
            },
            generation,
        );
        void refetchUntranslated(generation, parsed);
    };

    const getMoviePlayer = (): Element | null => {
        return document.getElementById('movie_player');
    };

    const getMainVideo = (): HTMLVideoElement | null => {
        return document.querySelector('#movie_player video.html5-main-video')
        ?? document.querySelector('video.html5-main-video');
    };

    const isVisibleElement = (element: Element): boolean => {
        return element instanceof HTMLElement && element.offsetParent !== null;
    };

    const isAdLikelyActive = (): boolean => {
        const player = getMoviePlayer();
        if (player?.classList.contains('ad-showing') === true) {
            return true;
        }
        return AD_STATE_SELECTORS.some((selector) => {
            const element = document.querySelector(selector);
            return element !== null && isVisibleElement(element);
        });
    };

    const isWatchPlayerStable = (): boolean => {
        const player = getMoviePlayer();
        const video = getMainVideo();
        if (player === null || video === null || isAdLikelyActive()) {
            return false;
        }
        return video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    };

    const callPlayerMethod = (
        methodName: string,
        args: unknown[] = [],
    ): boolean => {
        const player = getMoviePlayer();
        if (player === null) {
            return false;
        }
        const method: unknown = Reflect.get(player, methodName);
        if (typeof method !== 'function') {
            return false;
        }
        try {
            Reflect.apply(method, player, args);
            return true;
        } catch {
            return false;
        }
    };

    const getPlayerOption = (optionName: string): unknown => {
        const player = getMoviePlayer();
        if (player === null) {
            return null;
        }
        const method: unknown = Reflect.get(player, 'getOption');
        if (typeof method !== 'function') {
            return null;
        }
        try {
            return Reflect.apply(method, player, [CAPTION_MODULE, optionName]);
        } catch {
            return null;
        }
    };

    const readPlayer = (name: string): unknown => {
        const player = getMoviePlayer();
        if (player === null) {
            return null;
        }
        const method: unknown = Reflect.get(player, name);
        if (typeof method !== 'function') {
            return null;
        }
        try {
            return Reflect.apply(method, player, []);
        } catch {
            return null;
        }
    };

    const getPlayerResponse = (): unknown => {
        return readPlayer('getPlayerResponse');
    };

    const hasTrack = (tracks: unknown): boolean => {
        return Array.isArray(tracks) && tracks.some((track: unknown) => {
            const language = readProperty(track, 'languageCode');
            return typeof language === 'string' && language.trim().length > 0;
        });
    };

    // During SPA transitions the media element can still hold the previous video's frames.
    // The response advertises tracks even while the unloaded captions module reports [].
    const checkReadiness = (videoId: string): { tracksPending: boolean; ready: boolean } => {
        const waiting = { tracksPending: false, ready: false };
        if (!isWatchPlayerStable() || (targetVideoId !== null && targetVideoId !== videoId)) {
            return waiting;
        }
        const dataId = readProperty(readPlayer('getVideoData'), 'video_id');
        const response = getPlayerResponse();
        const responseId = readProperty(readProperty(response, 'videoDetails'), 'videoId');
        const ids = [dataId, responseId].filter((id) => id !== undefined && id !== null);
        if (ids.length === 0 || ids.some((id) => id !== videoId)) {
            return waiting;
        }
        if (!response || typeof response !== 'object') {
            return { ready: hasTrack(getPlayerOption(TRACKLIST_OPTION)), tracksPending: false };
        }
        if (responseId !== videoId) {
            return waiting;
        }
        const renderer = readProperty(readProperty(response, 'captions'), 'playerCaptionsTracklistRenderer');
        const ready = hasTrack(readProperty(renderer, 'captionTracks'));
        return { ready, tracksPending: !ready };
    };

    const setPlayerOption = (optionName: string, value: unknown): boolean => {
        const player = getMoviePlayer();
        if (player === null) {
            return false;
        }
        const method: unknown = Reflect.get(player, 'setOption');
        if (typeof method !== 'function') {
            return false;
        }
        try {
            Reflect.apply(method, player, [CAPTION_MODULE, optionName, value]);
            return true;
        } catch {
            return false;
        }
    };

    const hasPlayerMethod = (methodName: string): boolean => {
        const player = getMoviePlayer();
        return (
            player !== null
            && typeof Reflect.get(player, methodName) === 'function'
        );
    };

    const ensureHideStyle = (): void => {
        if (document.getElementById(HIDE_STYLE_ID) !== null) {
            return;
        }
        const style = document.createElement('style');
        style.id = HIDE_STYLE_ID;
        style.textContent = CAPTION_HIDE_CSS;
        document.documentElement.append(style);
    };

    const removeHideStyle = (): void => {
        document.getElementById(HIDE_STYLE_ID)?.remove();
    };

    const markUserIntervened = (): void => {
        userIntervened = true;
    };

    const trackUserIntervention = (button: Element): void => {
        if (trackedButton === button) {
            return;
        }
        trackedButton?.removeEventListener('pointerdown', markUserIntervened);
        trackedButton?.removeEventListener('keydown', markUserIntervened);
        trackedButton = button;
        button.addEventListener('pointerdown', markUserIntervened);
        button.addEventListener('keydown', markUserIntervened);
    };

    const untrackUserIntervention = (): void => {
        trackedButton?.removeEventListener('pointerdown', markUserIntervened);
        trackedButton?.removeEventListener('keydown', markUserIntervened);
        trackedButton = null;
    };

    const clearActiveLease = (): void => {
        if (activeLeaseTimer === null) {
            return;
        }
        clearTimeout(activeLeaseTimer);
        activeLeaseTimer = null;
    };

    const abortInFlightRefetches = (): void => {
        for (const controller of inFlightRefetchControllers) {
            controller.abort();
        }
        inFlightRefetchControllers.clear();
    };

    const restoreCaptionState = (): Record<string, unknown> => {
        const snapshot = restoreSnapshot;
        restoreSnapshot = null;
        const intervened = userIntervened;
        const actions: string[] = [];
        if (snapshot?.wasOn === false && !intervened) {
            if (callPlayerMethod('toggleSubtitlesOff')) {
                actions.push('toggleSubtitlesOff');
            }
            if (setPlayerOption(CAPTION_TRACK_OPTION, {})) {
                actions.push('setOption:track-empty');
            }
            if (callPlayerMethod('unloadModule', [CAPTION_MODULE])) {
                actions.push('unloadModule:captions');
            }
        }
        removeHideStyle();
        actions.push('hide-style-removed');
        untrackUserIntervention();
        userIntervened = false;
        postPageDiagnostic({
            stage: 'cleanup-finished',
            ok: true,
            wasOn: snapshot?.wasOn ?? null,
            userIntervened: intervened,
            hideStylePresent: document.getElementById(HIDE_STYLE_ID) !== null,
            actions,
        });
        return {
            ok: true,
            wasOn: snapshot?.wasOn ?? null,
            userIntervened: intervened,
            actions,
        };
    };

    const deactivateCaptions = (): Record<string, unknown> => {
        activeCaptureGeneration = null;
        targetVideoId = null;
        abortInFlightRefetches();
        clearActiveLease();
        return restoreCaptionState();
    };

    const refreshActiveLease = (): void => {
        clearActiveLease();
        activeLeaseTimer = setTimeout(() => {
            deactivateCaptions();
        }, CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS);
    };

    const failActivation = (
        reason: string,
        error: string,
        actions: string[],
    ): Record<string, unknown> => {
        deactivateCaptions();
        postPageDiagnostic({
            stage: 'activation-blocked',
            ok: false,
            reason,
            error,
            actions,
        });
        return {

            ok: false,
            reason,
            error,
            actions,
        };
    };

    const finishActivation = (
        generation: number,
        button: Element | null,
        hasTracks: number | null,
        actions: string[],
    ): Record<string, unknown> => {
        if (!isCurrentGeneration(generation)) {
            return {
                ok: false,
                reason: ACTIVATION_UNAVAILABLE_REASON,
                error: 'Caption activation was interrupted',
                actions,
            };
        }
        const wasOn = restoreSnapshot?.wasOn ?? null;
        postPageDiagnostic(
            {
                stage: 'activation-finished',
                ok: true,
                wasOn,
                userIntervened,
                buttonPressed: button?.getAttribute('aria-pressed') ?? null,
                hideStylePresent:
                    document.getElementById(HIDE_STYLE_ID) !== null,
                hasTracks,
                actions,
            },
            generation,
        );
        return {

            ok: true,
            wasOn,
            userIntervened,
            hasTracks,
            actions,
        };
    };

    /**
     * Activates the video-language caption track so a translated subtitle
     * track that omits the sponsor read is not the transcript we upload.
     *
     * @param tracks - Untrusted player tracklist.
     * @param actions - Activation action log to extend.
     *
     * @returns Whether the tracklist offered any track at all.
     */
    const selectTrack = (tracks: unknown, actions: string[]): boolean => {
        const selection = selectPreferredCaptionTrack(
            tracks,
            getPlayerResponse(),
        );
        if (selection === null) {
            return false;
        }
        if (setPlayerOption(CAPTION_TRACK_OPTION, selection.track)) {
            actions.push(`setOption:track:${selection.source}`);
        }
        return true;
    };

    const activateCaptions = (videoId: string): Record<string, unknown> => {
        const actions: string[] = [];
        const { ready, tracksPending } = checkReadiness(videoId);
        if (!ready) {
            // A deferred reload must leave any in-flight response and restore snapshot intact.
            return {
                ok: false,
                reason: PLAYER_NOT_READY_REASON,
                error: 'Watch player is not ready for caption capture',
                tracksPending,
                actions,
            };
        }
        if (activeCaptureGeneration !== null && userIntervened) {
            return { ok: true, userIntervened, actions };
        }
        const button = document.querySelector(CAPTIONS_BUTTON_SELECTOR);
        if (button === null && !hasPlayerMethod('toggleSubtitlesOn')) {
            return failActivation(
                CAPTIONS_UNAVAILABLE_REASON,
                'Caption controls are unavailable',
                actions,
            );
        }

        // A reactivation keeps the generation it found. The wrappers stamp a
        // request with the generation current when it started and drop any
        // body whose generation has moved on, so bumping here would silently
        // discard a timedtext response the player fired on its own between an
        // empty body and the reload that follows it — the very response the
        // reload is waiting for, now that reloads wait out a backoff. Only a
        // fresh activation (Deactivate or teardown nulled the generation)
        // takes a new number, which is what keeps a previous session's
        // responses out.
        const previousGeneration = activeCaptureGeneration;
        const isReactivation = previousGeneration !== null;
        if (previousGeneration === null) {
            restoreSnapshot = Object.freeze({
                wasOn: button?.getAttribute('aria-pressed') === 'true',
            });
            userIntervened = false;
            nextCaptureGeneration += 1;
        }
        const generation = previousGeneration ?? nextCaptureGeneration;
        targetVideoId = videoId;
        activeCaptureGeneration = generation;
        refreshActiveLease();

        if (button !== null) {
            trackUserIntervention(button);
        }
        if (restoreSnapshot?.wasOn === false) {
            ensureHideStyle();
            actions.push('hide-style-added');
        }
        if (callPlayerMethod('loadModule', [CAPTION_MODULE])) {
            actions.push('loadModule:captions');
        }
        const tracks = getPlayerOption(TRACKLIST_OPTION);
        const hasTracks = Array.isArray(tracks) ? tracks.length : null;
        const captionsCurrentlyOn = button?.getAttribute('aria-pressed') === 'true';

        if (isReactivation) {
            if (setPlayerOption(CAPTION_RELOAD_OPTION, true)) {
                actions.push('setOption:reload');
            }
            selectTrack(tracks, actions);
            if (captionsCurrentlyOn) {
                actions.push('reactivated:already-on');
                return finishActivation(
                    generation,
                    button,
                    hasTracks,
                    actions,
                );
            }
        } else if (restoreSnapshot?.wasOn === true) {
            actions.push('skipped:already-on');
            return finishActivation(
                generation,
                button,
                hasTracks,
                actions,
            );
        }

        if (!isReactivation) {
            if (
                !selectTrack(tracks, actions)
                && setPlayerOption(CAPTION_RELOAD_OPTION, true)
            ) {
                actions.push('setOption:reload');
            }
        }

        let activated = false;
        if (callPlayerMethod('toggleSubtitlesOn')) {
            actions.push('toggleSubtitlesOn');
            activated = true;
        } else if (button instanceof HTMLElement) {
            button.click();
            actions.push('button:click');
            activated = true;
        }
        if (!activated) {
            return failActivation(
                ACTIVATION_UNAVAILABLE_REASON,
                'Caption activation is unavailable',
                actions,
            );
        }
        return finishActivation(generation, button, hasTracks, actions);
    };

    // Forward-declared: `commandHandlers` below must call the eventual
    // teardown closure, which itself is only defined once the fetch/XHR
    // wrappers it restores exist — so the two cannot be declared in
    // reference order.
    let teardown: () => void;

    const commandHandlers = {
        [CAPTION_PAGE_BRIDGE_COMMAND.Probe]: () => ({ ok: true }),
        [CAPTION_PAGE_BRIDGE_COMMAND.Deactivate]: deactivateCaptions,
        // The acknowledgement still goes out because `onCommand` only checks
        // `tornDown` before dispatching a handler, so an orphaned ISOLATED
        // caller learns the wrappers are gone instead of waiting for timeout.
        [CAPTION_PAGE_BRIDGE_COMMAND.Teardown]: () => {
            teardown();
            return { ok: true };
        },
    } satisfies Record<Exclude<CaptionPageBridgeCommand, typeof CAPTION_PAGE_BRIDGE_COMMAND.Activate>, () => unknown>;

    const onCommand = (event: Event): void => {
        if (tornDown) {
            return;
        }
        if (!(event instanceof CustomEvent)) {
            return;
        }
        const request = parseCaptionPageBridgeCommandRequest(event.detail);
        if (request === null) {
            return;
        }
        let result: unknown;
        try {
            result = request.command === CAPTION_PAGE_BRIDGE_COMMAND.Activate
                ? activateCaptions(request.videoId)
                : commandHandlers[request.command]();
        } catch {
            deactivateCaptions();
            result = {
                ok: false,
                reason: ACTIVATION_UNAVAILABLE_REASON,
                error: 'Caption bridge command failed',
            };
        }
        try {
            document.dispatchEvent(
                new CustomEvent(CAPTION_PAGE_BRIDGE_EVENT.CommandResult, {
                    detail: JSON.stringify({
                        source: CAPTION_PAGE_BRIDGE_SOURCE.Main,
                        kind: CAPTION_PAGE_BRIDGE_KIND.CommandResult,
                        protocolVersion:
                            CAPTION_PAGE_BRIDGE_PROTOCOL_VERSION,
                        requestId: request.requestId,
                        result,
                    }),
                }),
            );
        } catch {
            // A broken page event target must not affect ordinary playback.
        }
    };

    const wrappedFetch: typeof window.fetch = (
        input: RequestInfo | URL,
        init?: RequestInit,
    ): Promise<Response> => {
        const callOriginalFetch = (): Promise<Response> => {
            return (init === undefined
                ? originalFetch.call(window, input)
                : originalFetch.call(window, input, init));
        };
        const generation = activeCaptureGeneration;
        if (generation === null) {
            return callOriginalFetch();
        }
        let requestUrl = '';
        try {
            requestUrl = input instanceof Request ? input.url : String(input);
        } catch {
            return callOriginalFetch();
        }
        if (isJson3Timedtext(requestUrl) === null) {
            return callOriginalFetch();
        }
        return callOriginalFetch().then((response) => {
            if (!response.ok || !isCurrentGeneration(generation)) {
                return response;
            }
            let clonedResponse: Response;
            try {
                clonedResponse = response.clone();
            } catch {
                return response;
            }
            if (!isCurrentGeneration(generation)) {
                return response;
            }
            void clonedResponse
                .text()
                .then((body) => {
                    if (!isCurrentGeneration(generation)) {
                        return;
                    }
                    onTimedtextResponse(
                        generation,
                        'fetch',
                        response.url || requestUrl,
                        body,
                        response.headers.get('content-type'),
                        response.status,
                    );
                })
                .catch(() => undefined);
            return response;
        });
    };
    window.fetch = wrappedFetch;

    const xhrRequestMetadata = new WeakMap<XMLHttpRequest, XhrRequestMetadata>();
    const originalOpen: unknown = Reflect.get(XMLHttpRequest.prototype, 'open');
    const originalSend: unknown = Reflect.get(XMLHttpRequest.prototype, 'send');
    let wrappedOpen: unknown = null;
    let wrappedSend: unknown = null;

    if (
        typeof originalOpen === 'function'
        && typeof originalSend === 'function'
    ) {
        wrappedOpen = function wrappedOpenImpl(
            this: XMLHttpRequest,
            method: string,
            url: string | URL,
            async = true,
            username?: string | null,
            password?: string | null,
        ): void {
            let requestUrl: string;
            try {
                requestUrl = String(url);
                xhrRequestMetadata.set(this, { url: requestUrl });
            } catch {
                Reflect.apply(originalOpen, this, [method, url, async]);
                return;
            }
            if (username !== undefined || password !== undefined) {
                Reflect.apply(originalOpen, this, [
                    method,
                    requestUrl,
                    async,
                    username ?? null,
                    password ?? null,
                ]);
                return;
            }
            Reflect.apply(originalOpen, this, [method, requestUrl, async]);
        };
        Reflect.set(XMLHttpRequest.prototype, 'open', wrappedOpen);

        wrappedSend = function wrappedSendImpl(
            this: XMLHttpRequest,
            body?: Document | XMLHttpRequestBodyInit | null,
        ): void {
            const generation = activeCaptureGeneration;
            const requestUrl = xhrRequestMetadata.get(this)?.url ?? '';
            const shouldObserve = generation !== null
                && isJson3Timedtext(requestUrl) !== null;
            if (shouldObserve) {
                this.addEventListener(
                    'loadend',
                    () => {
                        if (
                            !isCurrentGeneration(generation)
                            || this.status < HTTP_SUCCESS_MIN
                            || this.status >= HTTP_SUCCESS_MAX_EXCLUSIVE
                        ) {
                            return;
                        }
                        let text: string;
                        try {
                            const responseBody: unknown = this.response;
                            if (typeof responseBody === 'string') {
                                text = responseBody;
                            } else if (
                                responseBody !== null
                                && typeof responseBody === 'object'
                            ) {
                                text = JSON.stringify(responseBody);
                            } else {
                                text = this.responseText;
                            }
                        } catch {
                            return;
                        }
                        if (!isCurrentGeneration(generation)) {
                            return;
                        }
                        onTimedtextResponse(
                            generation,
                            'xhr',
                            this.responseURL || requestUrl,
                            text,
                            this.getResponseHeader('content-type'),
                            this.status,
                        );
                    },
                    { once: true },
                );
            }
            const args = body === undefined ? [] : [body];
            Reflect.apply(originalSend, this, args);
        };
        Reflect.set(XMLHttpRequest.prototype, 'send', wrappedSend);
    }

    document.addEventListener(CAPTION_PAGE_BRIDGE_EVENT.Command, onCommand);

    teardown = (): void => {
        if (tornDown) {
            return;
        }
        tornDown = true;
        activeCaptureGeneration = null;
        targetVideoId = null;
        abortInFlightRefetches();
        clearActiveLease();
        restoreCaptionState();
        document.removeEventListener(
            CAPTION_PAGE_BRIDGE_EVENT.Command,
            onCommand,
        );
        if (window.fetch === wrappedFetch) {
            window.fetch = originalFetch;
        }
        if (
            typeof wrappedOpen === 'function'
            && Reflect.get(XMLHttpRequest.prototype, 'open') === wrappedOpen
        ) {
            Reflect.set(XMLHttpRequest.prototype, 'open', originalOpen);
        }
        if (
            typeof wrappedSend === 'function'
            && Reflect.get(XMLHttpRequest.prototype, 'send') === wrappedSend
        ) {
            Reflect.set(XMLHttpRequest.prototype, 'send', originalSend);
        }
        Reflect.set(globalThis, INSTALL_FLAG, false);
        if (Reflect.get(globalThis, TEARDOWN_FLAG) === teardown) {
            Reflect.deleteProperty(globalThis, TEARDOWN_FLAG);
        }
    };

    Reflect.set(globalThis, TEARDOWN_FLAG, teardown);
    postPageDiagnostic({ stage: 'bridge-installed', ok: true });
};

installCaptionPageBridge();
