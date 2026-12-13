import { readFileSync } from 'node:fs';

import {

    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    vi,
} from 'vitest';

import {
    CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS,
    CAPTION_PAGE_BRIDGE_COMMAND,
    CAPTION_PAGE_BRIDGE_EVENT,
    CAPTION_PAGE_BRIDGE_KIND,
    CAPTION_PAGE_BRIDGE_PROTOCOL_VERSION,
    CAPTION_PAGE_BRIDGE_SOURCE,
    type CaptionPageBridgeCommand,
    parseCaptionPageBridgeCommandResult,
} from '@/content/captions/caption-page-bridge-contract';

import { TestCustomEvent } from '../../helpers/test-custom-event';
import { TestDocument } from '../../helpers/test-document';
import { TestElement } from '../../helpers/test-element';
import { TestMediaElement } from '../../helpers/test-media-element';
import { TestXmlHttpRequest } from '../../helpers/test-xml-http-request';

// `expect.stringMatching` is typed `any`; widening it to `unknown` keeps the
// expected diagnostic literal free of unsafe-assignment errors.
const MESSAGE_ID_SHAPE: unknown = expect.stringMatching(/^[^:]+:\d+$/u);
const INSTALL_FLAG = '__topskipCaptionCaptureInstalled';
const TEARDOWN_FLAG = '__topskipCaptionCaptureTeardown';
const VIDEO_ID = '1Dj7ns_U7Xc';
const TIMEDTEXT_URL = `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=en&fmt=json3`;
const TIMEDTEXT_BODY = '{"events":[]}';
// Mirrors the player's auto-translate request: `tlang` sits between signed
// parameters and is not listed in `sparams`.
const TRANSLATED_URL = `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=ru&pot=POT-TOKEN&tlang=en&fmt=json3&sparams=ip%2Cexpire&signature=SIG-VALUE`;
const UNTRANSLATED_URL = `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=ru&pot=POT-TOKEN&fmt=json3&sparams=ip%2Cexpire&signature=SIG-VALUE`;
// No `pot` at all: the player's first, tokenless request for an
// auto-translated track.
const TRANSLATED_URL_NO_POT = `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=ru&tlang=en&fmt=json3`;
// `tlang` first, repeated, and percent-encoded (`%74lang` decodes to
// `tlang`); an empty pair (`&&`) and a percent-encoded comma in `sparams`
// exercise that everything else survives byte for byte.
const MESSY_TRANSLATED_URL = `https://www.youtube.com/api/timedtext?tlang=en&v=${VIDEO_ID}&lang=ru&pot=POT-TOKEN&tlang=de&%74lang=fr&&sparams=ip%2Cexpire&fmt=json3&signature=SIG-VALUE`;
const MESSY_UNTRANSLATED_URL = `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=ru&pot=POT-TOKEN&&sparams=ip%2Cexpire&fmt=json3&signature=SIG-VALUE`;
const TRANSLATED_BODY = '{"events":[{"segs":[{"utf8":"EASSV Payol"}]}]}';
const ORIGINAL_BODY = '{"events":[{"segs":[{"utf8":"Easystaff"}]}]}';
// The refetch carries its own AbortController (item 3). `expect.any` is
// typed `any`; widening it to `unknown` first, like `MESSAGE_ID_SHAPE`
// above, before it goes into the object literal keeps the literal's own
// property assignment unsafe-assignment free.
const REFETCH_SIGNAL_SHAPE: unknown = expect.any(AbortSignal);
const REFETCH_INIT: unknown = {
    credentials: 'same-origin',
    signal: REFETCH_SIGNAL_SHAPE,
};
const OTHER_ID = 'YzKesQof-Rk';

function playerResponse(videoId = VIDEO_ID, captionTracks: unknown[] = [{ languageCode: 'ru' }]) {
    return {
        videoDetails: { videoId },
        captions: { playerCaptionsTracklistRenderer: { captionTracks } },
    };
}

const MOVIE_PLAYER_ID = 'movie_player';
const HIDE_STYLE_ID = 'topskip-caption-hide-style';

interface FetchResponseHarness {
    response: Response;
    clone: ReturnType<typeof vi.fn>;
    text: ReturnType<typeof vi.fn>;
}

/**
 * Signature of the page fetch the bridge wraps and refetches through.
 */
type PageFetch = (input: unknown, init?: unknown) => Promise<Response>;

interface BridgeHarness {
    button: TestElement;
    originalFetch: Mock<PageFetch>;
    captures: unknown[];
    diagnostics: unknown[];
    commandResults: unknown[];
    toggleOn: ReturnType<typeof vi.fn>;
    toggleOff: ReturnType<typeof vi.fn>;
    setOption: ReturnType<typeof vi.fn>;
    originalXhrOpen: unknown;
    originalXhrSend: unknown;
}

function createResponse(
    body: string | Promise<string> = TIMEDTEXT_BODY,
    url = TIMEDTEXT_URL,
): FetchResponseHarness {
    const text = vi.fn(() => Promise.resolve(body));
    const clone = vi.fn(() => ({ text }));
    const response = new Response(null, {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
    Object.defineProperty(response, 'url', { value: url });
    Object.defineProperty(response, 'clone', { value: clone });
    return { response, clone, text };
}

function installHarness(captionsInitiallyOn = false): BridgeHarness {
    const button = new TestElement();
    button.setAttribute(
        'aria-pressed',
        captionsInitiallyOn ? 'true' : 'false',
    );
    const toggleOn = vi.fn(() => {
        button.setAttribute('aria-pressed', 'true');
    });
    const toggleOff = vi.fn(() => {
        button.setAttribute('aria-pressed', 'false');
    });
    const setOption = vi.fn();
    const player = Object.assign(new TestElement(), {
        getVideoData: () => ({ video_id: VIDEO_ID }),
        getPlayerResponse: () => playerResponse(),
        loadModule: vi.fn(),
        unloadModule: vi.fn(),
        getOption: vi.fn(() => []),
        setOption,
        toggleSubtitlesOn: toggleOn,
        toggleSubtitlesOff: toggleOff,
    });
    const documentHarness = new TestDocument(player, button);
    documentHarness.video.readyState = 4;
    const originalFetch = vi.fn<PageFetch>();
    const windowHarness = Object.assign(new EventTarget(), {
        location: {
            origin: 'https://www.youtube.com',
            href: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
        },
        fetch: originalFetch,
        postMessage: vi.fn(),
    });
    const captures: unknown[] = [];
    const diagnostics: unknown[] = [];
    const commandResults: unknown[] = [];
    documentHarness.addEventListener(
        CAPTION_PAGE_BRIDGE_EVENT.PageMessage,
        (event) => {
            if (!(event instanceof CustomEvent)) {
                return;
            }
            const message = JSON.parse(String(event.detail)) as unknown;
            const kind: unknown = message !== null && typeof message === 'object'
                ? Reflect.get(message, 'kind')
                : undefined;
            if (kind === 'diagnostic') {
                diagnostics.push(message);
                return;
            }
            captures.push(message);
        },
    );
    documentHarness.addEventListener(
        CAPTION_PAGE_BRIDGE_EVENT.CommandResult,
        (event) => {
            if (event instanceof CustomEvent) {
                commandResults.push(event.detail);
            }
        },
    );

    Object.defineProperty(globalThis, 'CustomEvent', {
        configurable: true,
        value: TestCustomEvent,
    });
    Object.defineProperty(globalThis, 'Element', {
        configurable: true,
        value: TestElement,
    });
    Object.defineProperty(globalThis, 'HTMLElement', {
        configurable: true,
        value: TestElement,
    });
    Object.defineProperty(globalThis, 'HTMLMediaElement', {
        configurable: true,
        value: TestMediaElement,
    });
    Object.defineProperty(globalThis, 'XMLHttpRequest', {
        configurable: true,
        value: TestXmlHttpRequest,
    });
    Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: documentHarness,
    });
    Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: windowHarness,
    });
    Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: windowHarness.location,
    });

    return {
        button,
        originalFetch,
        captures,
        diagnostics,
        commandResults,
        toggleOn,
        toggleOff,
        setOption,
        originalXhrOpen: Reflect.get(TestXmlHttpRequest.prototype, 'open'),
        originalXhrSend: Reflect.get(TestXmlHttpRequest.prototype, 'send'),
    };
}

async function installBridge(): Promise<void> {
    vi.resetModules();
    await import('@/content/captions/caption-page-bridge');
}

function sendCommand(
    command: CaptionPageBridgeCommand,
    requestId = `${command}-request`,
): void {
    document.dispatchEvent(
        new CustomEvent(CAPTION_PAGE_BRIDGE_EVENT.Command, {
            detail: JSON.stringify({
                source: CAPTION_PAGE_BRIDGE_SOURCE.Isolated,
                kind: CAPTION_PAGE_BRIDGE_KIND.Command,
                protocolVersion: CAPTION_PAGE_BRIDGE_PROTOCOL_VERSION,
                requestId,
                command,
                ...(command === CAPTION_PAGE_BRIDGE_COMMAND.Activate ? { videoId: VIDEO_ID } : {}),
            }),
        }),
    );
}

function readLastCommandResult(harness: BridgeHarness): unknown {
    const detail = harness.commandResults.at(-1);
    const result = parseCaptionPageBridgeCommandResult(detail);
    if (result === null) {
        throw new Error('Expected a valid caption bridge result');
    }
    return result.result;
}

function teardownBridge(): void {
    const teardown: unknown = Reflect.get(globalThis, TEARDOWN_FLAG);
    if (typeof teardown === 'function') {
        Reflect.apply(teardown, undefined, []);
    }
}

async function flushCapture(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
}

/**
 * Builds the response the bridge's own untranslated refetch receives; it
 * reads the body directly instead of through a clone.
 *
 * @param body Response body text.
 * @param status HTTP status code for the response.
 * @param url Final URL after redirects.
 */
function createRefetchResponse(body: string, status = 200, url = UNTRANSLATED_URL): Response {
    const response = new Response(body, {
        status,
        headers: { 'content-type': 'application/json' },
    });
    Object.defineProperty(response, 'url', { value: url });
    return response;
}

/**
 * A successful refetch response whose body read stays pending until the
 * caller resolves it, so a test can act while the generation is between the
 * response resolving and `response.text()` settling.
 *
 * @throws {Error} When the Promise executor did not run synchronously.
 */
function createControllableRefetchResponse(): {
    response: Response;
    resolveText: (body: string) => void;
} {
    let resolveText: ((body: string) => void) | undefined;
    const pendingText = new Promise<string>((resolve) => {
        resolveText = resolve;
    });
    if (resolveText === undefined) {
        throw new Error('Promise executor must run synchronously');
    }
    const response = new Response(null, {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
    Object.defineProperty(response, 'url', { value: UNTRANSLATED_URL });
    Object.defineProperty(response, 'text', { value: () => pendingText });
    return { response, resolveText };
}

/**
 * Lets the player response, the refetch round trip and its body read settle.
 */
async function flushRefetch(): Promise<void> {
    await flushCapture();
    await flushCapture();
    await flushCapture();
}

function findDiagnostic(harness: BridgeHarness, stage: string): unknown {
    return harness.diagnostics.find(
        (message) => message !== null
            && typeof message === 'object'
            && Reflect.get(message, 'stage') === stage,
    );
}

function diagnosticStages(harness: BridgeHarness): unknown[] {
    return harness.diagnostics.map((message): unknown => (message !== null && typeof message === 'object'
        ? Reflect.get(message, 'stage')
        : undefined));
}

describe('caption page bridge', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        TestXmlHttpRequest.originalOpen.mockReset();
        TestXmlHttpRequest.originalSend.mockReset();
    });

    afterEach(() => {
        teardownBridge();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('keeps matching fetches untouched while dormant', async () => {
        const harness = installHarness();
        const response = createResponse();
        harness.originalFetch.mockResolvedValue(response.response);
        await installBridge();

        const returned = await window.fetch(TIMEDTEXT_URL);
        await flushCapture();

        expect(returned).toBe(response.response);
        expect(response.clone).not.toHaveBeenCalled();
        expect(response.text).not.toHaveBeenCalled();
        expect(harness.captures).toEqual([]);
    });

    it('captures only in the active generation and returns dormant on deactivate', async () => {
        const harness = installHarness();
        const first = createResponse();
        const second = createResponse();
        harness.originalFetch
            .mockResolvedValueOnce(first.response)
            .mockResolvedValueOnce(second.response);
        await installBridge();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        expect(readLastCommandResult(harness)).toMatchObject({ ok: true });
        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();
        expect(harness.captures).toHaveLength(1);

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);
        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();

        expect(second.clone).not.toHaveBeenCalled();
        expect(harness.captures).toHaveLength(1);
    });

    it('does not read a response that settles after deactivation', async () => {
        const harness = installHarness();
        const response = createResponse();
        let resolveFetch: ((value: Response) => void) | undefined;
        const pendingFetch = new Promise<Response>((resolve) => {
            resolveFetch = resolve;
        });
        harness.originalFetch.mockReturnValue(pendingFetch);
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        const request = window.fetch(TIMEDTEXT_URL);
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);
        resolveFetch?.(response.response);
        await request;
        await flushCapture();

        expect(response.clone).not.toHaveBeenCalled();
        expect(response.text).not.toHaveBeenCalled();
        expect(harness.captures).toEqual([]);
    });

    it('discards a body read from an earlier activation generation', async () => {
        const harness = installHarness();
        let resolveBody: ((value: string) => void) | undefined;
        const body = new Promise<string>((resolve) => {
            resolveBody = resolve;
        });
        const stale = createResponse(body);
        const fresh = createResponse();
        harness.originalFetch
            .mockResolvedValueOnce(stale.response)
            .mockResolvedValueOnce(fresh.response);
        await installBridge();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'first');
        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();
        expect(stale.text).toHaveBeenCalledOnce();

        // Only a fresh activation takes a new generation, so the previous
        // session's in-flight body has to be dropped across Deactivate.
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate, 'between');
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'second');
        resolveBody?.(TIMEDTEXT_BODY);
        await flushCapture();
        expect(harness.captures).toEqual([]);

        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();
        expect(harness.captures).toHaveLength(1);
    });

    it('forwards a body that was started before a reactivation', async () => {
        const harness = installHarness();
        let resolveBody: ((value: string) => void) | undefined;
        const body = new Promise<string>((resolve) => {
            resolveBody = resolve;
        });
        const inFlight = createResponse(body);
        harness.originalFetch.mockResolvedValueOnce(inFlight.response);
        await installBridge();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'first');
        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();

        // The reload the ISOLATED side sends after an empty body must not
        // invalidate the response the player already had in flight.
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'reactivate');
        resolveBody?.(TIMEDTEXT_BODY);
        await flushCapture();

        expect(harness.captures).toHaveLength(1);
        expect(harness.captures[0]).toMatchObject({
            kind: 'timedtext-capture',
            body: TIMEDTEXT_BODY,
        });
        expect(diagnosticStages(harness)).toContain('timedtext-observed');
    });

    it('keeps XHR dormant and rejects completion from a stale generation', async () => {
        const harness = installHarness();
        await installBridge();
        const dormantResponseRead = vi.fn(() => TIMEDTEXT_BODY);
        const dormant = new TestXmlHttpRequest();
        Object.defineProperty(dormant, 'response', {
            configurable: true,
            get: dormantResponseRead,
        });
        dormant.status = 200;
        dormant.responseURL = TIMEDTEXT_URL;
        dormant.open('GET', TIMEDTEXT_URL);
        dormant.send();
        dormant.dispatchEvent(new Event('loadend'));
        expect(dormantResponseRead).not.toHaveBeenCalled();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'xhr-first');
        const staleResponseRead = vi.fn(() => TIMEDTEXT_BODY);
        const stale = new TestXmlHttpRequest();
        Object.defineProperty(stale, 'response', {
            configurable: true,
            get: staleResponseRead,
        });
        stale.status = 200;
        stale.responseURL = TIMEDTEXT_URL;
        stale.open('GET', TIMEDTEXT_URL);
        stale.send();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate, 'xhr-between');
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'xhr-second');
        stale.dispatchEvent(new Event('loadend'));
        expect(staleResponseRead).not.toHaveBeenCalled();
        expect(harness.captures).toEqual([]);

        const fresh = new TestXmlHttpRequest();
        fresh.response = TIMEDTEXT_BODY;
        fresh.status = 200;
        fresh.responseURL = TIMEDTEXT_URL;
        fresh.open('GET', TIMEDTEXT_URL);
        fresh.send();
        fresh.dispatchEvent(new Event('loadend'));
        expect(harness.captures).toHaveLength(1);
    });

    it.each([
        [false, 1],
        [true, 0],
    ] as const)(
        'preserves the first caption snapshot across repeated activation when initially %s',
        async (initiallyOn, expectedToggleOffCalls) => {
            const harness = installHarness(initiallyOn);
            await installBridge();

            sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'first');
            sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'second');
            await vi.advanceTimersByTimeAsync(
                CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS,
            );

            expect(harness.button.getAttribute('aria-pressed')).toBe(
                initiallyOn ? 'true' : 'false',
            );
            expect(harness.toggleOff).toHaveBeenCalledTimes(
                expectedToggleOffCalls,
            );
            expect(harness.setOption).toHaveBeenCalledWith(
                'captions',
                'reload',
                true,
            );
            expect(document.getElementById(HIDE_STYLE_ID)).toBeNull();
        },
    );

    it.each([
        [OTHER_ID, OTHER_ID, 4, false],
        [VIDEO_ID, OTHER_ID, 4, false],
        [OTHER_ID, VIDEO_ID, 4, false],
        [VIDEO_ID, VIDEO_ID, 1, false],
        [VIDEO_ID, VIDEO_ID, 4, true],
    ] as const)(
        'waits without mutations for data %s, response %s, media %i, pending %s',
        async (dataId, responseId, ready, pending) => {
            const harness = installHarness();
            const loadModule = vi.fn();
            const player = document.getElementById(MOVIE_PLAYER_ID) ?? {};
            const video = document.querySelector('video.html5-main-video');
            Object.assign(video ?? {}, { readyState: ready });
            Object.assign(player, {
                loadModule,
                getVideoData: () => ({ video_id: dataId }),
                getPlayerResponse: () => playerResponse(responseId, pending ? [] : undefined),
            });
            await installBridge();
            sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
            expect(readLastCommandResult(harness)).toMatchObject({
                ok: false,
                reason: 'player-not-ready',
                tracksPending: pending,
            });
            expect(loadModule).not.toHaveBeenCalled();
            expect(harness.toggleOn).not.toHaveBeenCalled();
            expect(harness.setOption).not.toHaveBeenCalled();
            expect(document.getElementById(HIDE_STYLE_ID)).toBeNull();
            Object.assign(video ?? {}, { readyState: 4 });
            Object.assign(player, {
                getVideoData: () => ({ video_id: VIDEO_ID }),
                getPlayerResponse: () => playerResponse(),
            });
            sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
            expect(readLastCommandResult(harness)).toMatchObject({ ok: true, hasTracks: 0 });
            expect(harness.toggleOn).toHaveBeenCalledOnce();
        },
    );

    it('respects manual caption changes on reactivation and cleanup', async () => {
        const harness = installHarness();
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        harness.button.dispatchEvent(new Event('pointerdown'));
        harness.button.setAttribute('aria-pressed', 'false');
        harness.setOption.mockClear();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);
        expect(harness.toggleOn).toHaveBeenCalledOnce();
        expect(harness.toggleOff).not.toHaveBeenCalled();
        expect(harness.setOption).not.toHaveBeenCalled();
    });

    it('activates the track YouTube flags as default instead of the first one', async () => {
        const harness = installHarness();
        const translated = { languageCode: 'en', vss_id: '.en' };
        const original = {
            languageCode: 'ru',
            vss_id: 'a.ru',
            is_default: true,
        };
        Object.assign(document.getElementById(MOVIE_PLAYER_ID) ?? {}, {
            getOption: vi.fn(() => [translated, original]),
        });
        await installBridge();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        expect(harness.setOption).toHaveBeenCalledWith(
            'captions',
            'track',
            original,
        );
        expect(harness.setOption).not.toHaveBeenCalledWith(
            'captions',
            'track',
            translated,
        );
        expect(readLastCommandResult(harness)).toMatchObject({
            ok: true,
            hasTracks: 2,
            actions: expect.arrayContaining([
                'setOption:track:default-flag',
            ]) as string[],
        });
    });

    it('resolves the default track from the player response when the tracklist has no flag', async () => {
        const harness = installHarness();
        const translated = { languageCode: 'en', vss_id: '.en' };
        const original = { languageCode: 'ru', vss_id: 'a.ru' };
        Object.assign(document.getElementById(MOVIE_PLAYER_ID) ?? {}, {
            getOption: vi.fn(() => [translated, original]),
            getPlayerResponse: vi.fn(() => ({
                videoDetails: { videoId: VIDEO_ID },
                captions: {
                    playerCaptionsTracklistRenderer: {
                        captionTracks: [
                            { languageCode: 'en', vssId: '.en' },
                            { languageCode: 'ru', vssId: 'a.ru', kind: 'asr' },
                        ],
                        defaultCaptionTrackIndex: 1,
                    },
                },
            })),
        });
        await installBridge();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        expect(harness.setOption).toHaveBeenCalledWith(
            'captions',
            'track',
            original,
        );
        expect(readLastCommandResult(harness)).toMatchObject({
            actions: expect.arrayContaining([
                'setOption:track:player-response',
            ]) as string[],
        });
    });

    it('falls back to the first track and survives a throwing getPlayerResponse', async () => {
        const harness = installHarness();
        const first = { languageCode: 'en', vss_id: '.en' };
        Object.assign(document.getElementById(MOVIE_PLAYER_ID) ?? {}, {
            getOption: vi.fn(() => [first, { languageCode: 'ru' }]),
            getPlayerResponse: vi.fn(() => {
                throw new Error('player not ready');
            }),
        });
        await installBridge();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        expect(harness.setOption).toHaveBeenCalledWith(
            'captions',
            'track',
            first,
        );
        expect(readLastCommandResult(harness)).toMatchObject({
            actions: expect.arrayContaining([
                'setOption:track:first',
            ]) as string[],
        });
    });

    it('restores wrappers and removes its command listener on teardown', async () => {
        const harness = installHarness();
        await installBridge();
        expect(Reflect.get(window, 'fetch')).not.toBe(harness.originalFetch);
        expect(Reflect.get(XMLHttpRequest.prototype, 'open')).not.toBe(
            harness.originalXhrOpen,
        );
        expect(Reflect.get(XMLHttpRequest.prototype, 'send')).not.toBe(
            harness.originalXhrSend,
        );

        teardownBridge();
        const resultCount = harness.commandResults.length;
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Probe, 'after-teardown');

        expect(Reflect.get(window, 'fetch')).toBe(harness.originalFetch);
        expect(Reflect.get(XMLHttpRequest.prototype, 'open')).toBe(
            harness.originalXhrOpen,
        );
        expect(Reflect.get(XMLHttpRequest.prototype, 'send')).toBe(
            harness.originalXhrSend,
        );
        expect(harness.commandResults).toHaveLength(resultCount);
    });

    it('retires itself and acknowledges the teardown command', async () => {
        const harness = installHarness();
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        expect(harness.button.getAttribute('aria-pressed')).toBe('true');

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Teardown, 'orphan-teardown');

        expect(readLastCommandResult(harness)).toEqual({ ok: true });
        expect(harness.button.getAttribute('aria-pressed')).toBe('false');
        expect(document.getElementById(HIDE_STYLE_ID)).toBeNull();
        expect(Reflect.get(window, 'fetch')).toBe(harness.originalFetch);
        expect(Reflect.get(XMLHttpRequest.prototype, 'open')).toBe(
            harness.originalXhrOpen,
        );
        expect(Reflect.get(XMLHttpRequest.prototype, 'send')).toBe(
            harness.originalXhrSend,
        );
        expect(Reflect.get(globalThis, INSTALL_FLAG)).toBe(false);
        expect(Reflect.get(globalThis, TEARDOWN_FLAG)).toBeUndefined();

        const resultCount = harness.commandResults.length;
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Probe, 'after-orphan-teardown');
        expect(harness.commandResults).toHaveLength(resultCount);
    });

    it('clears an active generation and restores its first snapshot once on teardown', async () => {
        const harness = installHarness();
        const response = createResponse();
        let resolveFetch: ((value: Response) => void) | undefined;
        const pendingFetch = new Promise<Response>((resolve) => {
            resolveFetch = resolve;
        });
        harness.originalFetch.mockReturnValue(pendingFetch);
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        const pendingRequest = window.fetch(TIMEDTEXT_URL);
        expect(harness.button.getAttribute('aria-pressed')).toBe('true');
        expect(document.getElementById(HIDE_STYLE_ID)).not.toBeNull();

        teardownBridge();
        teardownBridge();
        resolveFetch?.(response.response);
        await pendingRequest;
        await flushCapture();

        expect(harness.button.getAttribute('aria-pressed')).toBe('false');
        expect(harness.toggleOff).toHaveBeenCalledOnce();
        expect(document.getElementById(HIDE_STYLE_ID)).toBeNull();
        expect(response.clone).not.toHaveBeenCalled();
        expect(harness.captures).toEqual([]);
    });

    it('bounds a page-authored activation to the local lease', async () => {
        const harness = installHarness();
        await installBridge();

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate, 'page-authored');
        expect(harness.captures).toEqual([]);
        expect(harness.button.getAttribute('aria-pressed')).toBe('true');

        await vi.advanceTimersByTimeAsync(
            CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS,
        );
        expect(harness.button.getAttribute('aria-pressed')).toBe('false');
        expect(harness.captures).toEqual([]);
    });

    it('posts timedtext diagnostics only inside the active generation, without the verbose define', async () => {
        const harness = installHarness();
        const dormant = createResponse();
        const active = createResponse();
        const afterDeactivate = createResponse();
        harness.originalFetch
            .mockResolvedValueOnce(dormant.response)
            .mockResolvedValueOnce(active.response)
            .mockResolvedValueOnce(afterDeactivate.response);
        await installBridge();
        expect(harness.diagnostics).toEqual([]);

        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();
        expect(harness.diagnostics).toEqual([]);

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();
        expect(diagnosticStages(harness)).toEqual([
            'activation-finished',
            'timedtext-observed',
            'timedtext-forwarded',
        ]);
        for (const message of harness.diagnostics) {
            expect(message).toMatchObject({
                source: CAPTION_PAGE_BRIDGE_SOURCE.Main,
                kind: 'diagnostic',
                messageId: MESSAGE_ID_SHAPE,
            });
            expect(message).not.toHaveProperty('body');
            expect(JSON.stringify(message)).not.toContain('lang=en');
        }
        expect(harness.diagnostics[1]).toMatchObject({
            videoMatches: true,
            transport: 'fetch',
            status: 200,
            videoId: VIDEO_ID,
            languageCode: 'en',
            urlShape: {
                pathname: '/api/timedtext',
                paramNames: ['fmt', 'lang', 'v'],
                fmt: 'json3',
                hasPot: false,
            },
        });

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);
        await window.fetch(TIMEDTEXT_URL);
        await flushCapture();
        expect(harness.diagnostics).toHaveLength(3);
        expect(harness.captures).toHaveLength(1);
    });

    it.each([TIMEDTEXT_URL, TRANSLATED_URL])(
        'rejects another video before forwarding or refetching %s',
        async (url) => {
            const harness = installHarness();
            const other = url.replace(VIDEO_ID, OTHER_ID);
            const { response } = createResponse(TIMEDTEXT_BODY, other);
            harness.originalFetch.mockResolvedValueOnce(response);
            await installBridge();
            sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
            expect(await window.fetch(other)).toBe(response);
            await flushCapture();
            expect(harness.originalFetch).toHaveBeenCalledOnce();
            expect(harness.captures).toEqual([]);
            expect(harness.diagnostics.at(-1)).toMatchObject({
                stage: 'timedtext-observed',
                videoMatches: false,
            });
        },
    );

    it('drops a wrong-video redirect on the original language refetch', async () => {
        const harness = installHarness();
        harness.originalFetch
            .mockResolvedValueOnce(createResponse(TRANSLATED_BODY, TRANSLATED_URL).response)
            .mockResolvedValueOnce(createRefetchResponse(
                ORIGINAL_BODY,
                200,
                UNTRANSLATED_URL.replace(VIDEO_ID, OTHER_ID),
            ));
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        await window.fetch(TRANSLATED_URL);
        await flushRefetch();
        expect(harness.captures).toEqual([]);
        expect(harness.diagnostics.at(-1)).toMatchObject({ videoMatches: false });
    });

    it('ignores a mismatched empty XHR without triggering reload', async () => {
        const harness = installHarness();
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        const xhr = new TestXmlHttpRequest();
        xhr.status = 200;
        xhr.responseURL = TIMEDTEXT_URL.replace(VIDEO_ID, OTHER_ID);
        xhr.response = '';
        xhr.open('GET', TIMEDTEXT_URL);
        xhr.send();
        xhr.dispatchEvent(new Event('loadend'));
        expect(harness.diagnostics.at(-1)).toMatchObject({ stage: 'timedtext-observed', videoMatches: false });
        expect(harness.captures).toEqual([]);
    });

    it('replaces a translated response with its untranslated refetch', async () => {
        const harness = installHarness();
        const translated = createResponse(TRANSLATED_BODY, TRANSLATED_URL);
        harness.originalFetch
            .mockResolvedValueOnce(translated.response)
            .mockResolvedValueOnce(createRefetchResponse(ORIGINAL_BODY));
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        const returned = await window.fetch(TRANSLATED_URL);
        await flushRefetch();

        // The player still gets the translation it asked for.
        expect(returned).toBe(translated.response);
        expect(harness.originalFetch).toHaveBeenCalledTimes(2);
        expect(harness.originalFetch).toHaveBeenLastCalledWith(
            UNTRANSLATED_URL,
            REFETCH_INIT,
        );
        expect(harness.captures).toEqual([
            expect.objectContaining({
                kind: 'timedtext-capture',
                videoId: VIDEO_ID,
                languageCode: 'ru',
                body: ORIGINAL_BODY,
                urlShape: {
                    pathname: '/api/timedtext',
                    paramNames: [
                        'fmt',
                        'lang',
                        'pot',
                        'signature',
                        'sparams',
                        'v',
                    ],
                    fmt: 'json3',
                    hasPot: true,
                },
            }),
        ]);
        expect(JSON.stringify(harness.captures)).not.toContain('EASSV');
        expect(diagnosticStages(harness)).toEqual([
            'activation-finished',
            'timedtext-translated',
            'timedtext-original-refetched',
            'timedtext-observed',
            'timedtext-forwarded',
        ]);
        expect(findDiagnostic(harness, 'timedtext-translated')).toMatchObject({
            transport: 'fetch',
            status: 200,
            bodyLength: TRANSLATED_BODY.length,
            languageCode: 'ru',
            urlShape: {
                paramNames: expect.arrayContaining(['tlang']) as string[],
            },
        });
        expect(
            findDiagnostic(harness, 'timedtext-original-refetched'),
        ).toMatchObject({
            transport: 'refetch',
            ok: true,
            status: 200,
            bodyLength: ORIGINAL_BODY.length,
            languageCode: 'ru',
        });
        const logged = JSON.stringify(harness.diagnostics);
        expect(logged).not.toContain('POT-TOKEN');
        expect(logged).not.toContain('SIG-VALUE');
        expect(logged).not.toContain('tlang=');
    });

    it('refetches a translated XHR response through the original fetch', async () => {
        const harness = installHarness();
        harness.originalFetch.mockResolvedValueOnce(
            createRefetchResponse(ORIGINAL_BODY),
        );
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        const xhr = new TestXmlHttpRequest();
        xhr.response = TRANSLATED_BODY;
        xhr.status = 200;
        xhr.responseURL = TRANSLATED_URL;
        xhr.open('GET', TRANSLATED_URL);
        xhr.send();
        xhr.dispatchEvent(new Event('loadend'));
        await flushRefetch();

        expect(harness.originalFetch).toHaveBeenCalledOnce();
        expect(harness.originalFetch).toHaveBeenCalledWith(
            UNTRANSLATED_URL,
            REFETCH_INIT,
        );
        expect(harness.captures).toEqual([
            expect.objectContaining({
                languageCode: 'ru',
                body: ORIGINAL_BODY,
            }),
        ]);
        expect(findDiagnostic(harness, 'timedtext-translated')).toMatchObject({
            transport: 'xhr',
        });
    });

    it('sends an empty tokenless translated player body straight to the empty-body path without '
        + 'refetching', async () => {
        const harness = installHarness();
        harness.originalFetch.mockResolvedValueOnce(
            createResponse('', TRANSLATED_URL_NO_POT).response,
        );
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        await window.fetch(TRANSLATED_URL_NO_POT);
        await flushRefetch();

        // The empty body carries no translated text to replace, so it never
        // reaches `timedtext-translated` or a refetch at all.
        expect(harness.originalFetch).toHaveBeenCalledOnce();
        expect(harness.captures).toEqual([]);
        expect(diagnosticStages(harness)).toEqual([
            'activation-finished',
            'timedtext-observed',
            'timedtext-empty-body',
        ]);
        expect(findDiagnostic(harness, 'timedtext-empty-body')).toMatchObject({
            transport: 'fetch',
            bodyLength: 0,
            urlShape: { hasPot: false },
        });
    });

    it('strips every form of tlang from the refetch URL while preserving all other params verbatim', async () => {
        const harness = installHarness();
        harness.originalFetch
            .mockResolvedValueOnce(
                createResponse(TRANSLATED_BODY, MESSY_TRANSLATED_URL).response,
            )
            .mockResolvedValueOnce(createRefetchResponse(ORIGINAL_BODY));
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        await window.fetch(MESSY_TRANSLATED_URL);
        await flushRefetch();

        expect(harness.originalFetch).toHaveBeenLastCalledWith(
            MESSY_UNTRANSLATED_URL,
            REFETCH_INIT,
        );
    });

    it('hands an empty untranslated refetch to the empty-body handling', async () => {
        const harness = installHarness();
        harness.originalFetch
            .mockResolvedValueOnce(
                createResponse(TRANSLATED_BODY, TRANSLATED_URL).response,
            )
            .mockResolvedValueOnce(createRefetchResponse(''));
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        await window.fetch(TRANSLATED_URL);
        await flushRefetch();

        expect(harness.captures).toEqual([]);
        expect(diagnosticStages(harness)).toEqual([
            'activation-finished',
            'timedtext-translated',
            'timedtext-original-refetched',
            'timedtext-observed',
            'timedtext-empty-body',
        ]);
        expect(findDiagnostic(harness, 'timedtext-empty-body')).toMatchObject({
            transport: 'refetch',
            languageCode: 'ru',
            urlShape: { hasPot: true },
        });
    });

    it('hands a non-JSON untranslated refetch to the non-JSON handling', async () => {
        const harness = installHarness();
        harness.originalFetch
            .mockResolvedValueOnce(
                createResponse(TRANSLATED_BODY, TRANSLATED_URL).response,
            )
            .mockResolvedValueOnce(createRefetchResponse('<html>'));
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

        await window.fetch(TRANSLATED_URL);
        await flushRefetch();

        expect(harness.captures).toEqual([]);
        expect(diagnosticStages(harness)).toContain('timedtext-non-json');
    });

    it.each([
        ['a failing status', () => Promise.resolve(createRefetchResponse('', 403)), 403],
        ['a network error', () => Promise.reject(new Error('offline')), undefined],
    ] as const)(
        'reports an untranslated refetch that ends in %s and forwards nothing',
        async (_label, refetch, status) => {
            const harness = installHarness();
            harness.originalFetch
                .mockResolvedValueOnce(
                    createResponse(TRANSLATED_BODY, TRANSLATED_URL).response,
                )
                .mockImplementationOnce(refetch);
            await installBridge();
            sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);

            await window.fetch(TRANSLATED_URL);
            await flushRefetch();

            expect(harness.captures).toEqual([]);
            expect(diagnosticStages(harness)).toEqual([
                'activation-finished',
                'timedtext-translated',
                'timedtext-original-refetched',
            ]);
            const refetched = findDiagnostic(
                harness,
                'timedtext-original-refetched',
            );
            expect(refetched).toMatchObject({ ok: false });
            expect(
                refetched !== null && typeof refetched === 'object'
                    ? Reflect.get(refetched, 'status')
                    : null,
            ).toBe(status);
        },
    );

    it('drops an untranslated refetch that settles after deactivation', async () => {
        const harness = installHarness();
        let resolveRefetch: ((value: Response) => void) | undefined;
        harness.originalFetch
            .mockResolvedValueOnce(
                createResponse(TRANSLATED_BODY, TRANSLATED_URL).response,
            )
            .mockReturnValueOnce(
                new Promise<Response>((resolve) => {
                    resolveRefetch = resolve;
                }),
            );
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        await window.fetch(TRANSLATED_URL);
        await flushRefetch();
        expect(harness.originalFetch).toHaveBeenCalledTimes(2);

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);
        resolveRefetch?.(createRefetchResponse(ORIGINAL_BODY));
        await flushRefetch();

        expect(harness.captures).toEqual([]);
        expect(diagnosticStages(harness)).not.toContain(
            'timedtext-original-refetched',
        );
    });

    it('drops a refetch whose generation ends between the response resolving and its body settling', async () => {
        const harness = installHarness();
        const { response: refetchResponse, resolveText } = createControllableRefetchResponse();
        harness.originalFetch
            .mockResolvedValueOnce(
                createResponse(TRANSLATED_BODY, TRANSLATED_URL).response,
            )
            .mockResolvedValueOnce(refetchResponse);
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        await window.fetch(TRANSLATED_URL);
        // Lets the refetch's own fetch() settle (its ok-check passes) while
        // `response.text()` stays pending, landing generation-check exactly
        // between the two.
        await flushRefetch();
        expect(harness.originalFetch).toHaveBeenCalledTimes(2);

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);
        resolveText(ORIGINAL_BODY);
        await flushRefetch();

        expect(harness.captures).toEqual([]);
        expect(diagnosticStages(harness)).not.toContain(
            'timedtext-original-refetched',
        );
    });

    it('aborts the in-flight refetch signal when the generation ends mid-refetch', async () => {
        const harness = installHarness();
        const { response: refetchResponse, resolveText } = createControllableRefetchResponse();
        harness.originalFetch
            .mockResolvedValueOnce(
                createResponse(TRANSLATED_BODY, TRANSLATED_URL).response,
            )
            .mockResolvedValueOnce(refetchResponse);
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Activate);
        await window.fetch(TRANSLATED_URL);
        await flushRefetch();
        expect(harness.originalFetch).toHaveBeenCalledTimes(2);

        const refetchInit: unknown = harness.originalFetch.mock.calls[1]?.[1];
        const signal: unknown = refetchInit !== null && typeof refetchInit === 'object'
            ? Reflect.get(refetchInit, 'signal')
            : undefined;
        if (!(signal instanceof AbortSignal)) {
            throw new Error('Expected the refetch to carry an AbortSignal');
        }
        expect(signal.aborted).toBe(false);

        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);

        expect(signal.aborted).toBe(true);

        // Let the stalled body read settle so it does not leak into another test.
        resolveText(ORIGINAL_BODY);
        await flushRefetch();
    });

    it('never refetches a translated response while dormant', async () => {
        const harness = installHarness();
        const translated = createResponse(TRANSLATED_BODY, TRANSLATED_URL);
        harness.originalFetch.mockResolvedValue(translated.response);
        await installBridge();

        await window.fetch(TRANSLATED_URL);
        await flushRefetch();

        expect(harness.originalFetch).toHaveBeenCalledOnce();
        expect(translated.clone).not.toHaveBeenCalled();
        expect(harness.captures).toEqual([]);
        expect(harness.diagnostics).toEqual([]);
    });

    it('keeps install-time and cleanup diagnostics dev-only', async () => {
        const harness = installHarness();
        await installBridge();
        sendCommand(CAPTION_PAGE_BRIDGE_COMMAND.Deactivate);
        await flushCapture();

        expect(harness.diagnostics).toEqual([]);
    });

    it('never imports the debug-log switch into the MAIN world', () => {
        const source = readFileSync(
            new URL(
                '../../../src/content/captions/caption-page-bridge.ts',
                import.meta.url,
            ),
            'utf8',
        );
        expect(source).not.toMatch(/debug-log|DebugLogClient|DEBUG_LOG_/u);
    });
});
