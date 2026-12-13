import {

    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS } from '@/content/captions/caption-page-bridge-contract';
import {
    ACTIVATION_VISIBLE_BUDGET_MS,
    DEFAULT_CAPTURE_TIMEOUT_MS,
    EMPTY_BODY_RELOAD_BASE_DELAY_MS,
    EMPTY_BODY_RELOAD_MAX_DELAY_MS,
    MAX_POT_EMPTY_BODY_RELOADS,
    PlayerCaptionCapture,
} from '@/content/captions/player-caption-capture';
import { WatchCaptions } from '@/content/watch-captions';
import { DEBUG_LOG_BRIDGE_DIAGNOSTICS_PER_SESSION } from '@/shared/debug-log-constants';
import { DEBUG_LOG_EVENT } from '@/shared/debug-log-events';
import { TOPSKIP_MESSAGE } from '@/shared/messages';

import { TestCustomEvent } from '../../helpers/test-custom-event';
import { TestMessageEvent } from '../../helpers/test-message-event';

import type * as ConstantsModule from '@/shared/constants';

const {
    mockActivateBridge,
    mockDeactivateBridge,
    mockDisposeBridge,
    mockProbeBridge,
    mockSendMessage,
    mockTeardownBridge,
} = vi.hoisted(() => ({
    mockActivateBridge: vi.fn(),
    mockDeactivateBridge: vi.fn(),
    mockDisposeBridge: vi.fn(),
    mockProbeBridge: vi.fn(),
    mockSendMessage: vi.fn(),
    mockTeardownBridge: vi.fn(),
}));

vi.mock('@/content/captions/caption-page-bridge-client', () => ({
    CaptionPageBridgeClient: {
        activate: mockActivateBridge,
        deactivate: mockDeactivateBridge,
        dispose: mockDisposeBridge,
        probe: mockProbeBridge,
        teardown: mockTeardownBridge,
    },
}));

vi.mock('@/shared/browser', () => ({
    default: {
        runtime: {
            sendMessage: mockSendMessage,
        },
    },
}));

vi.mock('@/shared/constants', async (importOriginal) => {
    const constants = await importOriginal<typeof ConstantsModule>();
    return {
        ...constants,
        CAPTION_CAPTURE_VERBOSE_LOGS: true,
    };
});

const { debugLogClientMocks } = vi.hoisted(() => ({
    debugLogClientMocks: {
        log: vi.fn<(...args: unknown[]) => void>(),
        isEnabled: vi.fn((): boolean | null => true),
    },
}));

vi.mock('@/content/debug-log-client', () => ({
    DebugLogClient: debugLogClientMocks,
}));

const { contentLogInfo } = vi.hoisted(() => ({
    contentLogInfo: vi.fn<(...args: unknown[]) => void>(),
}));

// The CONTENT_LOG relay is dev-gated (`TOPSKIP_INCLUDE_DEV_LOCAL` is
// false under vitest), so the exact verbose dev lines are observed at the
// contentLog module boundary instead of through runtime.sendMessage.
vi.mock('@/content/content-log', () => ({
    contentLog: { info: contentLogInfo, warn: vi.fn(), error: vi.fn() },
}));

const PAGE_EVENT = 'topskip:caption-capture-page';
const ACTIVATION_RETRY_DELAY_MS = 250;
const PLAYER_NOT_READY_RESULT = {
    ok: false,
    reason: 'player-not-ready',
    error: 'Watch player is not ready for caption capture',
};
const CAPTION_JSON = JSON.stringify({
    events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'promo' }] }],
});

// `expect.any` is typed `any`; widening it to `unknown` keeps the expected
// event literals free of unsafe-assignment errors.
const ANY_NUMBER: unknown = expect.any(Number);

type WindowListener = (event: MessageEvent<unknown>) => void;
type BridgeTransport = 'window' | 'document';

function installWindowStub(): void {
    const listeners = new Map<string, WindowListener[]>();
    const fakeWindow = {
        location: { origin: 'https://www.youtube.com' },
        addEventListener: vi.fn((type: string, listener: WindowListener) => {
            const existing = listeners.get(type) ?? [];
            existing.push(listener);
            listeners.set(type, existing);
        }),
        removeEventListener: vi.fn((type: string, listener: WindowListener) => {
            const existing = listeners.get(type) ?? [];
            listeners.set(
                type,
                existing.filter((item) => item !== listener),
            );
        }),
        dispatchEvent: vi.fn((event: MessageEvent<unknown>) => {
            for (const listener of listeners.get(event.type) ?? []) {
                listener(event);
            }
            return true;
        }),
        postMessage: vi.fn(),
    };
    Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: fakeWindow,
    });
    Object.defineProperty(globalThis, 'MessageEvent', {
        configurable: true,
        value: TestMessageEvent,
    });
    Object.defineProperty(globalThis, 'CustomEvent', {
        configurable: true,
        value: TestCustomEvent,
    });
    Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: new EventTarget(),
    });
}

async function flushMicrotasks(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
}

// Enough microtask turns for the bridge probe, the Activate round trip and
// the `armCaptureTimeout` that follows acceptance to have all run: empty-body
// reloads are refused until that timer exists.
async function acceptActivation(): Promise<void> {
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();
}

async function finishCleanup(): Promise<void> {
    await flushMicrotasks();
    await flushMicrotasks();
}

function dispatchTimedtextCapture(
    videoId: string,
    body: string,
    messageId?: string,
    transport: BridgeTransport = 'window',
): void {
    const data = {
        source: 'TOPSKIP_CAPTION_CAPTURE_PAGE',
        kind: 'timedtext-capture',
        messageId,
        videoId,
        languageCode: 'en',
        contentType: 'application/json; charset=UTF-8',
        bodyLength: body.length,
        urlShape: {
            pathname: '/api/timedtext',
            paramNames: ['fmt', 'lang', 'v'],
            fmt: 'json3',
            hasPot: false,
        },
        body,
    };
    if (transport === 'document') {
        document.dispatchEvent(
            new CustomEvent(PAGE_EVENT, { detail: JSON.stringify(data) }),
        );
        return;
    }
    window.dispatchEvent(
        new MessageEvent('message', {
            source: window,
            data,
        }),
    );
}

function dispatchPageDiagnostic(
    messageId?: string,
    transport: BridgeTransport = 'window',
    overrides: Record<string, unknown> = {},
): void {
    const data = {
        source: 'TOPSKIP_CAPTION_CAPTURE_PAGE',
        kind: 'diagnostic',
        messageId,
        stage: 'timedtext-empty-body',
        videoId: 'abc',
        languageCode: 'en',
        transport: 'xhr',
        status: 200,
        bodyLength: 0,
        urlShape: {
            pathname: '/api/timedtext',
            paramNames: ['fmt', 'lang', 'pot', 'v'],
            fmt: 'json3',
            hasPot: true,
        },
        ...overrides,
    };
    if (transport === 'document') {
        document.dispatchEvent(
            new CustomEvent(PAGE_EVENT, { detail: JSON.stringify(data) }),
        );
        return;
    }
    window.dispatchEvent(
        new MessageEvent('message', {
            source: window,
            data,
        }),
    );
}

/**
 * Dispatches one empty-body diagnostic whose sanitized URL shape reports
 * whether the player had already minted the `pot` token.
 *
 * @param messageId Diagnostic message id to dispatch.
 * @param hasPot Whether the reported URL shape should include a `pot` param.
 * @param videoId Video whose request returned an empty body.
 */
function dispatchEmptyBody(messageId: string, hasPot: boolean, videoId = 'abc'): void {
    dispatchPageDiagnostic(messageId, 'window', {
        videoId,
        urlShape: {
            pathname: '/api/timedtext',
            paramNames: hasPot
                ? ['fmt', 'lang', 'pot', 'v']
                : ['fmt', 'lang', 'v'],
            fmt: 'json3',
            hasPot,
        },
    });
}

function countRuntimeMessages(type: string): number {
    return mockSendMessage.mock.calls.filter((call) => {
        const message: unknown = Reflect.get(call, '0');
        return (
            message !== null
            && typeof message === 'object'
            && Reflect.get(message, 'type') === type
        );
    }).length;
}

function countContentLogStage(stage: string): number {
    return contentLogInfo.mock.calls.filter(
        (call) => call[0] === 'caption-capture' && call[1] === stage,
    ).length;
}

function debugLogCalls(event: string): unknown[][] {
    return debugLogClientMocks.log.mock.calls.filter(
        (call) => call[0] === event,
    );
}

function pageStageCalls(): unknown[][] {
    return debugLogCalls(DEBUG_LOG_EVENT.CaptureStage).filter((call) => {
        const fields: unknown = call[1];
        const stage: unknown = fields !== null && typeof fields === 'object'
            ? Reflect.get(fields, 'stage')
            : undefined;
        return typeof stage === 'string' && stage.startsWith('page:');
    });
}

/**
 * Reports the tab as hidden or visible to the activation loop; the stubbed
 * document has no visibility state of its own.
 *
 * @param state Visibility state to report.
 */
function setVisibilityState(state: 'hidden' | 'visible'): void {
    Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => state,
    });
}

/**
 * Reads the stage names recorded on debug-log capture-stage events.
 */
function captureStageNames(): string[] {
    return debugLogCalls(DEBUG_LOG_EVENT.CaptureStage).flatMap((call) => {
        const fields: unknown = call[1];
        const stage: unknown = fields !== null && typeof fields === 'object'
            ? Reflect.get(fields, 'stage')
            : undefined;
        return typeof stage === 'string' ? [stage] : [];
    });
}

/**
 * Starts an owned capture and waits for activation; the run promise is
 * wrapped so the async helper does not adopt (and await) it.
 *
 * @param videoId Video id to start capture for.
 */
async function startCapture(videoId: string): Promise<{ run: Promise<unknown> }> {
    const run = PlayerCaptionCapture.capture({
        videoId,
        signal: new AbortController().signal,
        captureTimeoutMs: 1000,
    });
    await acceptActivation();
    return { run };
}

describe('PlayerCaptionCapture', () => {
    beforeEach(async () => {
        installWindowStub();
        await PlayerCaptionCapture.resetForTest();
        mockActivateBridge.mockReset();
        mockDeactivateBridge.mockReset();
        mockDisposeBridge.mockReset();
        mockProbeBridge.mockReset();
        mockTeardownBridge.mockReset();
        mockActivateBridge.mockResolvedValue({ ok: true });
        mockDeactivateBridge.mockResolvedValue({ ok: true });
        mockProbeBridge.mockResolvedValue({ ok: true });
        mockTeardownBridge.mockResolvedValue({ ok: true });
        mockSendMessage.mockReset();
        mockSendMessage.mockResolvedValue({ ok: true });
        contentLogInfo.mockReset();
        debugLogClientMocks.log.mockReset();
        debugLogClientMocks.isEnabled.mockReset();
        debugLogClientMocks.isEnabled.mockReturnValue(true);
        vi.useFakeTimers();
    });

    afterEach(() => {
        Reflect.deleteProperty(document, 'visibilityState');
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('captures through the local bridge while runtime scripting is unavailable', async () => {
        mockSendMessage.mockImplementation((message: unknown) => {
            const messageType: unknown = message !== null && typeof message === 'object'
                ? Reflect.get(message, 'type')
                : null;
            if (messageType === TOPSKIP_MESSAGE.CONTENT_LOG) {
                return Promise.resolve({ ok: true });
            }
            return Promise.reject(new Error('worker route unavailable'));
        });
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture(
            'abc',
            JSON.stringify({
                events: [
                    {
                        tStartMs: 0,
                        dDurationMs: 1000,
                        segs: [{ utf8: 'local bridge' }],
                    },
                ],
            }),
        );
        await finishCleanup();
        await expect(run).resolves.toMatchObject({
            status: 'ready',
        });
        expect(mockProbeBridge).toHaveBeenCalledOnce();
        expect(mockActivateBridge).toHaveBeenCalledOnce();
        expect(mockDeactivateBridge).toHaveBeenCalledOnce();
        const runtimeTypes = mockSendMessage.mock.calls.map((call) => {
            const message: unknown = call[0];
            if (message === null || typeof message !== 'object') {
                return null;
            }
            const messageType: unknown = Reflect.get(message, 'type');
            return typeof messageType === 'string' ? messageType : null;
        });
        // The dev-gated relay no longer produces runtime traffic, so a
        // bridge-local capture must send no runtime messages at all; the
        // verbose dev lines still prove the log path was exercised.
        expect(runtimeTypes).toEqual([]);
        expect(contentLogInfo).toHaveBeenCalled();
    });

    it('sends a structured timeout failure when no capture arrives', async () => {
        const run = PlayerCaptionCapture.captureForVideoId('abc', {
            captureTimeoutMs: 10,
        });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(20);
        await finishCleanup();
        await run;
        expect(mockSendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT,
            payload: {
                ok: false,
                videoId: 'abc',
                reason: 'capture-timeout',
                error: 'Caption capture timed out',
                diagnostics: { stage: 'waiting-capture' },
            },
        });
    });

    it('does not confirm the bridge for null video ids', () => {
        PlayerCaptionCapture.scheduleForVideoId(null, 'test');
        expect(mockProbeBridge).not.toHaveBeenCalled();
    });

    it.each(['safe failure', 'rejection'] as const)(
        'retries bridge readiness after a first %s',
        async (firstOutcome) => {
            if (firstOutcome === 'safe failure') {
                mockProbeBridge.mockResolvedValueOnce({
                    ok: false,
                    reason: 'bridge-install-failed',
                    error: 'Caption bridge is unavailable',
                });
            } else {
                mockProbeBridge.mockRejectedValueOnce(
                    new Error('worker context replaced'),
                );
            }
            mockProbeBridge.mockResolvedValue({ ok: true });

            PlayerCaptionCapture.prepareBridgeForPage();
            await flushMicrotasks();
            PlayerCaptionCapture.prepareBridgeForPage();
            await flushMicrotasks();
            PlayerCaptionCapture.prepareBridgeForPage();
            await flushMicrotasks();

            expect(mockProbeBridge).toHaveBeenCalledTimes(2);
        },
    );

    it('dedupes repeated schedules for the same video id', () => {
        PlayerCaptionCapture.scheduleForVideoId('abc', 'first');
        PlayerCaptionCapture.scheduleForVideoId('abc', 'second');
        expect(PlayerCaptionCapture.getScheduledVideoIdForTest()).toBe('abc');
    });

    it('allows the same video to retry after a transient player-not-ready result', async () => {
        let activationCalls = 0;
        mockActivateBridge.mockImplementation(() => {
            activationCalls += 1;
            if (activationCalls === 1) {
                return Promise.resolve(PLAYER_NOT_READY_RESULT);
            }
            return Promise.resolve({ ok: true });
        });

        PlayerCaptionCapture.scheduleForVideoId('abc', 'initial', {
            captureTimeoutMs: 10,
        });
        await flushMicrotasks();
        // The retry is accepted, so the capture budget starts there and the
        // run ends on the transient capture-timeout instead.
        await vi.advanceTimersByTimeAsync(ACTIVATION_RETRY_DELAY_MS);
        await vi.advanceTimersByTimeAsync(20);
        await finishCleanup();
        await finishCleanup();
        PlayerCaptionCapture.scheduleForVideoId('abc', 'player-ready', {
            captureTimeoutMs: 10,
        });
        await flushMicrotasks();

        expect(activationCalls).toBe(3);
    });

    it('retries silence once despite unrelated responses and captures late captions', async () => {
        const { signal } = new AbortController();
        const run = PlayerCaptionCapture.capture({ videoId: 'abc', signal });
        await acceptActivation();
        dispatchPageDiagnostic('wrong', 'window', { videoId: 'def' });
        dispatchPageDiagnostic('missing', 'window', { videoId: null });
        dispatchPageDiagnostic('other', 'window', { stage: 'timedtext-observed', videoId: 'def', videoMatches: false });
        await vi.advanceTimersByTimeAsync(1499);
        expect(mockActivateBridge).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        expect(mockActivateBridge).toHaveBeenLastCalledWith('abc', signal);
        dispatchTimedtextCapture('abc', CAPTION_JSON);
        await finishCleanup();
        await expect(run).resolves.toMatchObject({ status: 'ready' });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('serializes an empty-body reload behind a pending silence retry', async () => {
        const run = PlayerCaptionCapture.capture({ videoId: 'abc', signal: new AbortController().signal });
        await acceptActivation();
        mockActivateBridge.mockImplementationOnce(() => new Promise((resolve) => {
            setTimeout(() => resolve({ ok: true }), EMPTY_BODY_RELOAD_BASE_DELAY_MS + 1);
        }));
        await vi.advanceTimersByTimeAsync(1500);
        dispatchEmptyBody('during-retry', false);
        await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_BASE_DELAY_MS);
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(mockActivateBridge).toHaveBeenCalledTimes(3);
        dispatchTimedtextCapture('abc', CAPTION_JSON);
        await finishCleanup();
        await expect(run).resolves.toMatchObject({ status: 'ready' });
    });

    it('keeps the initial deadline even when the silence retry is refused', async () => {
        const run = PlayerCaptionCapture.capture({ videoId: 'abc', signal: new AbortController().signal });
        await acceptActivation();
        mockActivateBridge.mockResolvedValue(PLAYER_NOT_READY_RESULT);
        await vi.advanceTimersByTimeAsync(DEFAULT_CAPTURE_TIMEOUT_MS - 1);
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        expect(mockDeactivateBridge).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await finishCleanup();
        await expect(run).resolves.toMatchObject({ failure: { reason: 'capture-timeout' } });
        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)[0]?.[1]).toMatchObject({ attempts: 2 });
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['timedtext-translated', 'timedtext-observed'])(
        'stops silence recovery on matching %s even with logging off',
        async (stage) => {
            debugLogClientMocks.isEnabled.mockReturnValue(false);
            const run = PlayerCaptionCapture.capture({ videoId: 'abc', signal: new AbortController().signal });
            await acceptActivation();
            dispatchPageDiagnostic('response', 'window', { stage, videoMatches: true, bodyLength: 20 });
            await vi.advanceTimersByTimeAsync(3000);
            expect(mockActivateBridge).toHaveBeenCalledOnce();
            PlayerCaptionCapture.cancel('test');
            await finishCleanup();
            await run;
        },
    );

    it('cancels the old silence timer on replacement and the new one on abort', async () => {
        const owner = new AbortController();
        const first = PlayerCaptionCapture.capture({ videoId: 'abc', signal: owner.signal });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(1000);
        const next = PlayerCaptionCapture.capture({ videoId: 'def', signal: owner.signal });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(1000);
        owner.abort();
        await vi.advanceTimersByTimeAsync(3000);
        await expect(first).resolves.toMatchObject({ status: 'cancelled' });
        await expect(next).resolves.toMatchObject({ status: 'cancelled' });
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('reactivates after an empty json3 body while waiting for capture', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
        dispatchPageDiagnostic('empty:1');
        await acceptActivation();
        // The reload waits out the backoff instead of racing the player.
        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_BASE_DELAY_MS);
        await acceptActivation();
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        dispatchTimedtextCapture(
            'abc',
            JSON.stringify({
                events: [
                    {
                        tStartMs: 0,
                        dDurationMs: 1000,
                        segs: [{ utf8: 'after empty reload' }],
                    },
                ],
            }),
        );
        await finishCleanup();
        await expect(run).resolves.toMatchObject({
            status: 'ready',
        });
    });

    it('keeps reloading while empty bodies arrive without a pot token', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 60_000,
        });
        await acceptActivation();
        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
        // Five reloads, well past the pot-bearing budget of three.
        const delays = [250, 500, 1000, 2000, 2000];
        for (const [index, delayMs] of delays.entries()) {
            dispatchEmptyBody(`no-pot:${String(index)}`, false);
            await acceptActivation();
            await vi.advanceTimersByTimeAsync(delayMs);
            await acceptActivation();
            expect(mockActivateBridge).toHaveBeenCalledTimes(index + 2);
        }
        dispatchTimedtextCapture('abc', CAPTION_JSON);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({ status: 'ready' });
    });

    it('stops reloading once the pot-bearing empty-body budget is spent', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'dQw4w9WgXcQ',
            signal: new AbortController().signal,
            captureTimeoutMs: 20_000,
        });
        await acceptActivation();
        const delays = [250, 500, 1000, 2000];
        for (const [index, delayMs] of delays.entries()) {
            dispatchEmptyBody(`pot:${String(index)}`, true, 'dQw4w9WgXcQ');
            await acceptActivation();
            await vi.advanceTimersByTimeAsync(delayMs);
            await acceptActivation();
        }
        expect(mockActivateBridge).toHaveBeenCalledTimes(
            MAX_POT_EMPTY_BODY_RELOADS + 1,
        );

        await vi.advanceTimersByTimeAsync(20_000);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({
            status: 'failed',
            failure: { reason: 'capture-timeout' },
        });
        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureFailed,
                {
                    reason: 'capture-timeout',
                    stage: 'waiting-capture',
                    attempts: MAX_POT_EMPTY_BODY_RELOADS + 1,
                    emptyPot: 4,
                },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
    });

    it('reports the exhausted reload budget once per session', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'dQw4w9WgXcQ',
            signal: new AbortController().signal,
            captureTimeoutMs: 60_000,
        });
        await acceptActivation();
        const delays = [250, 500, 1000];
        for (const [index, delayMs] of delays.entries()) {
            dispatchEmptyBody(`pot:${String(index)}`, true, 'dQw4w9WgXcQ');
            await acceptActivation();
            await vi.advanceTimersByTimeAsync(delayMs);
            await acceptActivation();
        }
        // Budget gone: every further pot-bearing empty is silent apart from
        // the single line that says why.
        dispatchEmptyBody('pot:over-1', true, 'dQw4w9WgXcQ');
        await acceptActivation();
        dispatchEmptyBody('pot:over-2', true, 'dQw4w9WgXcQ');
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_MAX_DELAY_MS);
        await acceptActivation();

        expect(mockActivateBridge).toHaveBeenCalledTimes(
            MAX_POT_EMPTY_BODY_RELOADS + 1,
        );
        expect(
            debugLogCalls(DEBUG_LOG_EVENT.CaptureStage).filter((call) => {
                const fields: unknown = call[1];
                return (
                    fields !== null
                    && typeof fields === 'object'
                    && Reflect.get(fields, 'stage') === 'reload-skipped'
                );
            }),
        ).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureStage,
                { stage: 'reload-skipped', reason: 'budget' },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
        expect(countContentLogStage('reload-skipped')).toBe(1);

        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await run;
    });

    it('reports tokenless empty bodies on the capture-failed line', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'dQw4w9WgXcQ',
            signal: new AbortController().signal,
            captureTimeoutMs: 20_000,
        });
        await acceptActivation();
        const delays = [
            EMPTY_BODY_RELOAD_BASE_DELAY_MS,
            EMPTY_BODY_RELOAD_BASE_DELAY_MS * 2,
        ];
        for (const [index, delayMs] of delays.entries()) {
            dispatchEmptyBody(`no-pot:${String(index)}`, false, 'dQw4w9WgXcQ');
            await acceptActivation();
            await vi.advanceTimersByTimeAsync(delayMs);
            await acceptActivation();
        }

        await vi.advanceTimersByTimeAsync(20_000);
        await finishCleanup();
        await run;

        // The whole path — page diagnostic, free reload, timeout — reports
        // the tokenless empties and nothing about pot-bearing ones.
        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureFailed,
                {
                    reason: 'capture-timeout',
                    stage: 'waiting-capture',
                    attempts: delays.length + 1,
                    emptyNoPot: delays.length,
                },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
    });

    it('doubles the reload delay up to the cap on consecutive empty bodies', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 60_000,
        });
        await acceptActivation();
        const delays = [
            EMPTY_BODY_RELOAD_BASE_DELAY_MS,
            500,
            1000,
            EMPTY_BODY_RELOAD_MAX_DELAY_MS,
            EMPTY_BODY_RELOAD_MAX_DELAY_MS,
        ];
        for (const [index, delayMs] of delays.entries()) {
            dispatchEmptyBody(`backoff:${String(index)}`, false);
            await acceptActivation();
            await vi.advanceTimersByTimeAsync(delayMs - 1);
            expect(mockActivateBridge).toHaveBeenCalledTimes(index + 1);
            await vi.advanceTimersByTimeAsync(1);
            await acceptActivation();
            expect(mockActivateBridge).toHaveBeenCalledTimes(index + 2);
        }
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await run;
    });

    it('drops a pending empty-body reload when the route cancels', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 60_000,
        });
        await acceptActivation();
        dispatchEmptyBody('cancelled:1', false);
        await acceptActivation();
        PlayerCaptionCapture.cancel('route-change');
        await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_MAX_DELAY_MS);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({ status: 'cancelled' });
        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
    });

    it('coalesces empty bodies that arrive while a reload is pending', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 60_000,
        });
        await acceptActivation();
        dispatchEmptyBody('pending:1', false);
        dispatchEmptyBody('pending:2', false);
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_BASE_DELAY_MS);
        await acceptActivation();
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);

        // The coalesced body scheduled nothing of its own.
        await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_MAX_DELAY_MS);
        await acceptActivation();
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await run;
    });

    it('treats an empty body with a malformed url shape as pot-bearing', async () => {
        const run = PlayerCaptionCapture.capture({
            videoId: 'dQw4w9WgXcQ',
            signal: new AbortController().signal,
            captureTimeoutMs: 20_000,
        });
        await acceptActivation();
        for (let index = 0; index < 4; index += 1) {
            dispatchPageDiagnostic(`malformed:${String(index)}`, 'window', {
                videoId: 'dQw4w9WgXcQ',
                urlShape: { pathname: '/api/timedtext' },
            });
            await acceptActivation();
            await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_MAX_DELAY_MS);
            await acceptActivation();
        }
        expect(mockActivateBridge).toHaveBeenCalledTimes(
            MAX_POT_EMPTY_BODY_RELOADS + 1,
        );

        await vi.advanceTimersByTimeAsync(20_000);
        await finishCleanup();
        await run;

        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureFailed,
                {
                    reason: 'capture-timeout',
                    stage: 'waiting-capture',
                    attempts: MAX_POT_EMPTY_BODY_RELOADS + 1,
                    emptyPot: 4,
                },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
    });

    it('relays safe page diagnostics to the content log channel', async () => {
        PlayerCaptionCapture.prepareBridgeForPage();
        dispatchPageDiagnostic('bridge:1');
        await flushMicrotasks();
        expect(contentLogInfo).toHaveBeenCalledWith(
            'caption-capture',
            'page:timedtext-empty-body',
            'transport=xhr videoId=abc languageCode=en status=200 '
                + 'bodyLength=0 urlShape={"pathname":"/api/timedtext",'
                + '"paramNames":["fmt","lang","pot","v"],"fmt":"json3",'
                + '"hasPot":true}',
        );
    });

    it('logs one diagnostic received over both page transports', async () => {
        PlayerCaptionCapture.prepareBridgeForPage();
        dispatchPageDiagnostic('bridge:7');
        dispatchPageDiagnostic('bridge:7', 'document');
        await flushMicrotasks();

        expect(countContentLogStage('page:timedtext-empty-body')).toBe(1);
    });

    it('parses captured json3 and sends one successful payload', async () => {
        const raw = JSON.stringify({
            events: [
                {
                    tStartMs: 1000,
                    dDurationMs: 2000,
                    segs: [{ utf8: 'sponsor message' }],
                },
            ],
        });

        const run = PlayerCaptionCapture.captureForVideoId('abc', {
            captureTimeoutMs: 1000,
        });

        await acceptActivation();
        dispatchTimedtextCapture('abc', raw, 'bridge:11');
        dispatchTimedtextCapture('abc', raw, 'bridge:11', 'document');
        await finishCleanup();

        await run;

        expect(mockSendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT,
            payload: {
                ok: true,
                videoId: 'abc',
                languageCode: 'en',
                segments: [
                    { startSec: 1, durationSec: 2, text: 'sponsor message' },
                ],
                diagnostics: {
                    stage: 'parsed',
                    bodyLength: raw.length,
                    segmentCount: 1,
                    languageCode: 'en',
                    urlShape: {
                        pathname: '/api/timedtext',
                        paramNames: ['fmt', 'lang', 'v'],
                        fmt: 'json3',
                        hasPot: false,
                    },
                },
            },
        });
        expect(
            countRuntimeMessages(TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT),
        ).toBe(1);
        expect(countContentLogStage('capture-event-ignored')).toBe(0);
    });

    it('calls deactivate after capture timeout', async () => {
        const run = PlayerCaptionCapture.captureForVideoId('abc', {
            captureTimeoutMs: 10,
        });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(20);
        await finishCleanup();
        await run;
        expect(mockDeactivateBridge).toHaveBeenCalledOnce();
    });

    it('ignores duplicate captures for the same video after success', async () => {
        const raw = JSON.stringify({
            events: [{ tStartMs: 0, dDurationMs: 1, segs: [{ utf8: 'x' }] }],
        });
        const first = PlayerCaptionCapture.captureForVideoId('abc', {
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture('abc', raw);
        dispatchTimedtextCapture('abc', raw);
        await finishCleanup();
        await first;
        const successMessages = mockSendMessage.mock.calls.filter((call) => {
            const msg: unknown = call[0];
            if (msg === null || typeof msg !== 'object') {
                return false;
            }
            const payload: unknown = Reflect.get(msg, 'payload');
            return (
                Reflect.get(msg, 'type')
                    === TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT
                && payload !== null
                && typeof payload === 'object'
                && Reflect.get(payload, 'ok') === true
            );
        });
        expect(successMessages).toHaveLength(1);
    });

    it('accepts late tracks before the visible grace period ends', async () => {
        mockActivateBridge.mockResolvedValue({ ...PLAYER_NOT_READY_RESULT, tracksPending: true });
        const run = PlayerCaptionCapture.capture({ videoId: 'abc', signal: new AbortController().signal });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(2500);
        mockActivateBridge.mockResolvedValue({ ok: true });
        await vi.advanceTimersByTimeAsync(500);
        dispatchTimedtextCapture('abc', CAPTION_JSON);
        await finishCleanup();
        await expect(run).resolves.toMatchObject({ status: 'ready' });
    });

    it('limits missing tracks only while the matching player is visible', async () => {
        setVisibilityState('hidden');
        mockActivateBridge.mockResolvedValue({ ...PLAYER_NOT_READY_RESULT, tracksPending: true });
        const run = PlayerCaptionCapture.capture({ videoId: 'abc', signal: new AbortController().signal });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mockActivateBridge).toHaveBeenCalledOnce();
        setVisibilityState('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(2999);
        expect(mockDeactivateBridge).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await finishCleanup();
        await expect(run).resolves.toMatchObject({ failure: { reason: 'captions-unavailable' } });
    });

    it('retries activation while the player is not ready', async () => {
        let activationCalls = 0;
        mockActivateBridge.mockImplementation(() => {
            activationCalls += 1;
            if (activationCalls === 1) {
                return Promise.resolve(PLAYER_NOT_READY_RESULT);
            }
            return Promise.resolve({ ok: true });
        });
        const run = PlayerCaptionCapture.captureForVideoId('abc', {
            captureTimeoutMs: 300,
        });
        await flushMicrotasks();
        await vi.advanceTimersByTimeAsync(ACTIVATION_RETRY_DELAY_MS);
        // The capture budget only starts at the accepted retry.
        await vi.advanceTimersByTimeAsync(400);
        await finishCleanup();
        await run;
        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        expect(mockActivateBridge.mock.calls.map(([id]) => id)).toEqual(['abc', 'abc']);
    });

    it('keeps the capture budget unspent while a visible player is not ready', async () => {
        const notReadyAttempts = 12;
        let activationCalls = 0;
        mockActivateBridge.mockImplementation(() => {
            activationCalls += 1;
            if (activationCalls <= notReadyAttempts) {
                return Promise.resolve(PLAYER_NOT_READY_RESULT);
            }
            return Promise.resolve({ ok: true });
        });
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        // Three seconds of retries — three times the capture timeout that the
        // old flow armed before activation was ever accepted.
        await vi.advanceTimersByTimeAsync(
            notReadyAttempts * ACTIVATION_RETRY_DELAY_MS,
        );
        expect(activationCalls).toBe(notReadyAttempts + 1);

        dispatchTimedtextCapture('abc', CAPTION_JSON);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({ status: 'ready' });
    });

    it('measures the capture timeout from activation acceptance', async () => {
        const notReadyAttempts = 4;
        let activationCalls = 0;
        mockActivateBridge.mockImplementation(() => {
            activationCalls += 1;
            if (activationCalls <= notReadyAttempts) {
                return Promise.resolve(PLAYER_NOT_READY_RESULT);
            }
            return Promise.resolve({ ok: true });
        });
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        const settled = vi.fn();
        void run.then(settled);
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(
            notReadyAttempts * ACTIVATION_RETRY_DELAY_MS,
        );
        expect(activationCalls).toBe(notReadyAttempts + 1);

        await vi.advanceTimersByTimeAsync(900);
        expect(settled).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(200);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({
            status: 'failed',
            failure: { reason: 'capture-timeout' },
        });
    });

    it('fails with player-not-ready once the visible activation budget is spent', async () => {
        mockActivateBridge.mockResolvedValue(PLAYER_NOT_READY_RESULT);
        const run = PlayerCaptionCapture.capture({
            videoId: 'dQw4w9WgXcQ',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        const settled = vi.fn();
        void run.then(settled);
        await acceptActivation();
        // The budget is wall-clock visible time, so the deadline lands on the
        // first attempt past 120 s and not one retry earlier.
        await vi.advanceTimersByTimeAsync(
            ACTIVATION_VISIBLE_BUDGET_MS - ACTIVATION_RETRY_DELAY_MS,
        );
        expect(settled).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(ACTIVATION_RETRY_DELAY_MS);
        await finishCleanup();

        await expect(run).resolves.toEqual({
            status: 'failed',
            failure: {
                reason: 'player-not-ready',
                message: 'Watch player never became ready for caption capture',
                diagnostics: { stage: 'activating' },
            },
        });
        const failedFields: unknown = debugLogCalls(
            DEBUG_LOG_EVENT.CaptureFailed,
        )[0]?.[1];
        const attempts: unknown = failedFields !== null && typeof failedFields === 'object'
            ? Reflect.get(failedFields, 'attempts')
            : undefined;
        expect(typeof attempts === 'number' ? attempts : 0).toBeGreaterThan(0);
    });

    it('charges slow activation round trips to the visible budget', async () => {
        // Each Activate takes as long as the gap that follows it, so a
        // wall-clock budget buys half the attempts a retry count would.
        mockActivateBridge.mockImplementation(
            () => new Promise((resolve) => {
                globalThis.setTimeout(() => {
                    resolve(PLAYER_NOT_READY_RESULT);
                }, ACTIVATION_RETRY_DELAY_MS);
            }),
        );
        const run = PlayerCaptionCapture.capture({
            videoId: 'dQw4w9WgXcQ',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(
            ACTIVATION_VISIBLE_BUDGET_MS + ACTIVATION_RETRY_DELAY_MS,
        );
        await finishCleanup();

        await expect(run).resolves.toMatchObject({
            status: 'failed',
            failure: { reason: 'player-not-ready' },
        });
        expect(mockActivateBridge.mock.calls.length).toBeLessThan(
            ACTIVATION_VISIBLE_BUDGET_MS / ACTIVATION_RETRY_DELAY_MS,
        );
    });

    it('defers activation while the tab is hidden and resumes when it is shown', async () => {
        setVisibilityState('hidden');
        mockActivateBridge.mockImplementation(() => Promise.resolve(
            document.visibilityState === 'hidden'
                ? PLAYER_NOT_READY_RESULT
                : { ok: true },
        ));
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        const settled = vi.fn();
        void run.then(settled);
        await acceptActivation();
        expect(mockActivateBridge).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(30_000);

        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
        // Thirty times the capture timeout: a hidden tab parks the capture
        // instead of letting any deadline expire under it.
        expect(settled).not.toHaveBeenCalled();
        expect(countContentLogStage('activation-deferred')).toBe(1);
        expect(captureStageNames()).toContain('activation-deferred');

        setVisibilityState('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await acceptActivation();

        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        expect(captureStageNames()).toContain('activation-resumed');

        dispatchTimedtextCapture('abc', CAPTION_JSON);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({ status: 'ready' });
    });

    it('ignores forged empty bodies while activation is parked on a hidden tab', async () => {
        setVisibilityState('hidden');
        mockActivateBridge.mockImplementation(() => Promise.resolve(
            document.visibilityState === 'hidden'
                ? PLAYER_NOT_READY_RESULT
                : { ok: true },
        ));
        const addListener = vi.spyOn(document, 'addEventListener');
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
        // Positive precondition: activation is genuinely parked on the
        // hidden tab (the capture timeout stays unarmed), not merely slow —
        // otherwise the negative assertions below could pass for the wrong
        // reason, e.g. because the helper flushed too few microtask ticks.
        expect(countContentLogStage('activation-deferred')).toBe(1);
        const countVisibilityListeners = (): number => {
            return addListener.mock.calls.filter(
                (call) => call[0] === 'visibilitychange',
            ).length;
        };
        const parkedListeners = countVisibilityListeners();

        // The page can forge these: without an accepted activation they must
        // buy no reload, no detached Activate, and no extra parked waiter.
        for (let index = 0; index < 5; index += 1) {
            dispatchEmptyBody(`forged:${String(index)}`, false);
        }
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(EMPTY_BODY_RELOAD_MAX_DELAY_MS * 4);
        await acceptActivation();

        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
        expect(countContentLogStage('reload-scheduled')).toBe(0);
        expect(captureStageNames()).not.toContain('reload-scheduled');
        expect(countVisibilityListeners()).toBe(parkedListeners);

        // Resuming after the forged storm proves the parked wait survived it
        // intact: activation retries and a genuine capture still completes.
        setVisibilityState('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await acceptActivation();

        expect(mockActivateBridge).toHaveBeenCalledTimes(2);
        dispatchTimedtextCapture('abc', CAPTION_JSON);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({ status: 'ready' });
    });

    it('cancels a capture parked on tab visibility and drops the listener', async () => {
        setVisibilityState('hidden');
        mockActivateBridge.mockResolvedValue(PLAYER_NOT_READY_RESULT);
        const controller = new AbortController();
        const run = PlayerCaptionCapture.capture({
            videoId: 'abc',
            signal: controller.signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        expect(countContentLogStage('activation-deferred')).toBe(1);
        const removeListener = vi.spyOn(document, 'removeEventListener');

        controller.abort();
        await finishCleanup();

        await expect(run).resolves.toEqual({ status: 'cancelled' });
        expect(removeListener).toHaveBeenCalledWith(
            'visibilitychange',
            expect.any(Function),
        );

        setVisibilityState('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await acceptActivation();

        expect(mockActivateBridge).toHaveBeenCalledTimes(1);
    });

    it('logs safe activation details from the page bridge result', async () => {
        mockActivateBridge.mockResolvedValue({
            ok: true,
            wasOn: false,
            userIntervened: false,
            hasTracks: 2,
            actions: [
                'hide-style-added',
                'loadModule:captions',
                'setOption:track',
                'toggleSubtitlesOn',
            ],
        });

        const run = PlayerCaptionCapture.captureForVideoId('abc', {
            captureTimeoutMs: 10,
        });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(20);
        await finishCleanup();
        await run;

        expect(contentLogInfo).toHaveBeenCalledWith(
            'caption-capture',
            'activation-accepted',
            'videoId=abc attempt=1 ok=true wasOn=false '
                + 'userIntervened=false hasTracks=2 '
                + 'actions=["hide-style-added","loadModule:captions",'
                + '"setOption:track","toggleSubtitlesOn"]',
        );
    });

    it('sends a structured activation failure when captions are unavailable', async () => {
        mockActivateBridge.mockResolvedValue({
            ok: false,
            reason: 'captions-unavailable',
            error: 'Caption controls are unavailable',
        });
        const run = PlayerCaptionCapture.captureForVideoId('abc', {
            captureTimeoutMs: 1000,
        });
        await flushMicrotasks();
        await finishCleanup();
        await run;
        expect(mockSendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT,
            payload: {
                ok: false,
                videoId: 'abc',
                reason: 'captions-unavailable',
                error: 'Caption controls are unavailable',
                diagnostics: { stage: 'activating' },
            },
        });
    });

    it('returns ready failed or cancelled', async () => {
        const readyController = new AbortController();
        const raw = JSON.stringify({
            events: [
                {
                    tStartMs: 1000,
                    dDurationMs: 2000,
                    segs: [{ utf8: 'sponsor message' }],
                },
            ],
        });
        const readyRun = PlayerCaptionCapture.capture({
            videoId: 'ready-video',
            signal: readyController.signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture('ready-video', raw);
        await finishCleanup();

        await expect(readyRun).resolves.toMatchObject({
            status: 'ready',
            payload: {
                ok: true,
                videoId: 'ready-video',
                languageCode: 'en',
                segments: [
                    { startSec: 1, durationSec: 2, text: 'sponsor message' },
                ],
            },
        });

        mockActivateBridge.mockResolvedValue({
            ok: false,
            reason: 'captions-unavailable',
            error: 'Caption controls are unavailable',
        });
        await expect(
            PlayerCaptionCapture.capture({
                videoId: 'failed-video',
                signal: new AbortController().signal,
                captureTimeoutMs: 1000,
            }),
        ).resolves.toEqual({
            status: 'failed',
            failure: {
                reason: 'captions-unavailable',
                message: 'Caption controls are unavailable',
                diagnostics: { stage: 'activating' },
            },
        });

        mockActivateBridge.mockResolvedValue({ ok: true });
        const cancelledController = new AbortController();
        const cancelledRun = PlayerCaptionCapture.capture({
            videoId: 'cancelled-video',
            signal: cancelledController.signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        cancelledController.abort();
        await finishCleanup();

        await expect(cancelledRun).resolves.toEqual({ status: 'cancelled' });
        await vi.advanceTimersByTimeAsync(2000);
        const lateTimeoutMessages = mockSendMessage.mock.calls.filter(
            (call) => {
                const message: unknown = call[0];
                if (message === null || typeof message !== 'object') {
                    return false;
                }
                const payload: unknown = Reflect.get(message, 'payload');
                return (
                    Reflect.get(message, 'type')
                        === TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT
                    && payload !== null
                    && typeof payload === 'object'
                    && Reflect.get(payload, 'reason') === 'capture-timeout'
                );
            },
        );
        expect(lateTimeoutMessages).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('deactivates with an independent signal before disposing the client', async () => {
        let finishDeactivate: ((value: { ok: true }) => void) | undefined;
        mockDeactivateBridge.mockImplementation(() => {
            return new Promise((resolve) => {
                finishDeactivate = resolve;
            });
        });
        const routeController = new AbortController();
        const run = PlayerCaptionCapture.capture({
            videoId: 'dispose-video',
            signal: routeController.signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();

        routeController.abort();
        await flushMicrotasks();
        const disposeRun = PlayerCaptionCapture.dispose();

        expect(mockDeactivateBridge).toHaveBeenCalledOnce();
        const cleanupSignal: unknown = mockDeactivateBridge.mock.calls[0]?.[0];
        expect(cleanupSignal).toBeInstanceOf(AbortSignal);
        expect(cleanupSignal).not.toBe(routeController.signal);
        expect(
            cleanupSignal instanceof AbortSignal
                ? cleanupSignal.aborted
                : null,
        ).toBe(false);
        expect(mockDisposeBridge).not.toHaveBeenCalled();

        finishDeactivate?.({ ok: true });
        await disposeRun;
        await expect(run).resolves.toEqual({ status: 'cancelled' });
        expect(mockDisposeBridge).toHaveBeenCalledOnce();
    });

    it('deactivates an active capture before retiring the orphaned page bridge', async () => {
        const routeController = new AbortController();
        const run = PlayerCaptionCapture.capture({
            videoId: 'orphan-video',
            signal: routeController.signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();

        await WatchCaptions.teardownPageBridge();

        await expect(run).resolves.toEqual({ status: 'cancelled' });
        expect(mockDeactivateBridge).toHaveBeenCalledOnce();
        expect(mockTeardownBridge).toHaveBeenCalledOnce();
        expect(mockDisposeBridge).toHaveBeenCalled();
        expect(mockDeactivateBridge.mock.invocationCallOrder[0]).toBeLessThan(
            mockTeardownBridge.mock.invocationCallOrder[0]!,
        );
        expect(mockTeardownBridge.mock.invocationCallOrder[0]).toBeLessThan(
            mockDisposeBridge.mock.invocationCallOrder.at(-1) ?? 0,
        );
    });

    it('still releases the bridge client when the teardown command rejects', async () => {
        mockTeardownBridge.mockRejectedValueOnce(new Error('bridge gone'));

        await expect(
            PlayerCaptionCapture.teardownPageBridge(),
        ).rejects.toThrow('bridge gone');

        expect(mockTeardownBridge).toHaveBeenCalledOnce();
        expect(mockDisposeBridge).toHaveBeenCalled();
    });

    it('cancels late delivery and lets the same video acquire new ownership', async () => {
        const raw = JSON.stringify({
            events: [
                {
                    tStartMs: 0,
                    dDurationMs: 1000,
                    segs: [{ utf8: 'fresh capture' }],
                },
            ],
        });
        PlayerCaptionCapture.scheduleForVideoId('same-video', 'first', {
            captureTimeoutMs: 1000,
        });
        await acceptActivation();

        WatchCaptions.cancel('disabled');
        dispatchTimedtextCapture('same-video', raw, 'late:first');
        PlayerCaptionCapture.scheduleForVideoId('same-video', 'retry', {
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        await finishCleanup();

        expect(
            countRuntimeMessages(TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT),
        ).toBe(0);

        dispatchTimedtextCapture('same-video', raw, 'fresh:second');
        await finishCleanup();
        await vi.advanceTimersByTimeAsync(2000);

        expect(
            countRuntimeMessages(TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT),
        ).toBe(1);
        const readyMessageSent = mockSendMessage.mock.calls.some((call) => {
            const message: unknown = call[0];
            if (message === null || typeof message !== 'object') {
                return false;
            }
            const payload: unknown = Reflect.get(message, 'payload');
            return (
                Reflect.get(message, 'type')
                    === TOPSKIP_MESSAGE.CAPTIONS_FROM_CONTENT
                && payload !== null
                && typeof payload === 'object'
                && Reflect.get(payload, 'ok') === true
                && Reflect.get(payload, 'videoId') === 'same-video'
            );
        });
        expect(readyMessageSent).toBe(true);
        expect(PlayerCaptionCapture.getScheduledVideoIdForTest()).toBe(
            'same-video',
        );
    });

    it('dedupes only inside one capture session', async () => {
        const raw = JSON.stringify({
            events: [
                {
                    tStartMs: 0,
                    dDurationMs: 1000,
                    segs: [{ utf8: 'promo' }],
                },
            ],
        });
        const firstRun = PlayerCaptionCapture.capture({
            videoId: 'same-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture('same-video', raw);
        dispatchTimedtextCapture('same-video', raw);
        await finishCleanup();
        await expect(firstRun).resolves.toMatchObject({ status: 'ready' });

        const secondRun = PlayerCaptionCapture.capture({
            videoId: 'same-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture('same-video', raw);
        await finishCleanup();
        await expect(secondRun).resolves.toMatchObject({ status: 'ready' });

        const emptyRun = PlayerCaptionCapture.capture({
            videoId: 'empty-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture('empty-video', JSON.stringify({ events: [] }));
        await finishCleanup();
        await expect(emptyRun).resolves.toMatchObject({
            status: 'failed',
            failure: { reason: 'captions-unavailable' },
        });

        const malformedRun = PlayerCaptionCapture.capture({
            videoId: 'malformed-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture('malformed-video', '{malformed');
        await finishCleanup();
        await expect(malformedRun).resolves.toMatchObject({
            status: 'failed',
            failure: { reason: 'parse-failed' },
        });

        expect(mockDeactivateBridge).toHaveBeenCalledTimes(4);
    });

    it('cancels a superseded session before starting the next capture', async () => {
        const firstController = new AbortController();
        const firstRun = PlayerCaptionCapture.capture({
            videoId: 'first-video',
            signal: firstController.signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();

        firstController.abort();
        const secondRun = PlayerCaptionCapture.capture({
            videoId: 'second-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        dispatchTimedtextCapture(
            'second-video',
            JSON.stringify({
                events: [
                    {
                        tStartMs: 0,
                        dDurationMs: 1000,
                        segs: [{ utf8: 'next session' }],
                    },
                ],
            }),
        );
        await finishCleanup();

        await expect(firstRun).resolves.toEqual({ status: 'cancelled' });
        await expect(secondRun).resolves.toMatchObject({
            status: 'ready',
            payload: { videoId: 'second-video' },
        });
    });

    it('cancels a replaced waiter outright so its stale timeout cannot settle the new one', async () => {
        // No cancellation here: the first waiter's activation is accepted
        // (its capture timeout gets armed) and then a second capture starts
        // for the same video without anyone cancelling the first. Every real
        // caller cancels first, but `waitForCapture` must not depend on that:
        // a left-behind timer belonging to the replaced waiter must not be
        // able to fire later and settle the new waiter with `capture-timeout`.
        const firstRun = PlayerCaptionCapture.capture({
            videoId: 'replaced-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 1_000,
        });
        await acceptActivation();

        const secondRun = PlayerCaptionCapture.capture({
            videoId: 'replaced-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 5_000,
        });
        await acceptActivation();

        // The replaced waiter settles immediately instead of hanging.
        await expect(firstRun).resolves.toEqual({ status: 'cancelled' });

        // Advancing past the first waiter's 1s budget must not settle the
        // second waiter, whose own budget is 5s.
        await vi.advanceTimersByTimeAsync(1_000);
        const secondSettled = vi.fn();
        void secondRun.then(secondSettled);
        await flushMicrotasks();
        expect(secondSettled).not.toHaveBeenCalled();

        dispatchTimedtextCapture('replaced-video', CAPTION_JSON);
        await finishCleanup();
        await expect(secondRun).resolves.toMatchObject({ status: 'ready' });
    });

    it('returns cancelled while bridge confirmation remains pending', async () => {
        let finishProbe: ((value: { ok: true }) => void) | undefined;
        mockProbeBridge.mockImplementation(() => {
            return new Promise((resolve) => {
                finishProbe = resolve;
            });
        });
        const controller = new AbortController();
        const run = PlayerCaptionCapture.capture({
            videoId: 'pending-install-video',
            signal: controller.signal,
            captureTimeoutMs: 1000,
        });
        const observed = vi.fn();
        void run.then(observed);

        controller.abort();
        await finishCleanup();
        expect(observed).toHaveBeenCalledWith({ status: 'cancelled' });

        finishProbe?.({ ok: true });
        await finishCleanup();
        await expect(run).resolves.toEqual({ status: 'cancelled' });
    });

    it('returns timed captions through the watch facade', async () => {
        const raw = JSON.stringify({
            events: [
                {
                    tStartMs: 250,
                    dDurationMs: 750,
                    segs: [{ utf8: 'facade transcript' }],
                },
            ],
        });
        const run = WatchCaptions.capture({
            videoId: 'facade-video',
            signal: new AbortController().signal,
            captureTimeoutMs: 1000,
            hostname: 'www.youtube.com',
        });
        await acceptActivation();
        dispatchTimedtextCapture('facade-video', raw);
        await finishCleanup();

        await expect(run).resolves.toMatchObject({
            status: 'ready',
            payload: {
                videoId: 'facade-video',
                languageCode: 'en',
                segments: [
                    {
                        startSec: 0.25,
                        durationSec: 0.75,
                        text: 'facade transcript',
                    },
                ],
            },
        });

        await expect(
            WatchCaptions.capture({
                videoId: 'e2eFixture1',
                signal: new AbortController().signal,
                hostname: '127.0.0.1',
            }),
        ).resolves.toMatchObject({
            status: 'ready',
            payload: {
                videoId: 'e2eFixture1',
                languageCode: 'en',
                segments: [
                    {
                        startSec: 0,
                        durationSec: 1,
                        text: 'TopSkip deterministic caption fixture',
                    },
                ],
            },
        });

        const cancelledE2e = new AbortController();
        cancelledE2e.abort();
        await expect(
            WatchCaptions.capture({
                videoId: 'e2eFixture1',
                signal: cancelledE2e.signal,
                hostname: '127.0.0.1',
            }),
        ).resolves.toEqual({ status: 'cancelled' });
    });

    it('records scheduling, activation, capture and cleanup stages in the debug log', async () => {
        mockActivateBridge.mockResolvedValue({
            ok: true,
            wasOn: false,
            userIntervened: false,
            hasTracks: 2,
            actions: ['hide-style-added', 'toggleSubtitlesOn'],
        });
        PlayerCaptionCapture.scheduleForVideoId('dQw4w9WgXcQ', 'video-id-change', {
            captureTimeoutMs: 1000,
        });
        await acceptActivation();
        await acceptActivation();
        await acceptActivation();
        dispatchTimedtextCapture(
            'dQw4w9WgXcQ',
            JSON.stringify({
                events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'SENTINEL-CAPTION' }] }],
            }),
        );
        await finishCleanup();

        const events = debugLogClientMocks.log.mock.calls.map((call) => [
            call[0],
            call[1],
            call[2],
        ]);
        expect(events).toEqual(
            expect.arrayContaining([
                [
                    DEBUG_LOG_EVENT.CaptureScheduled,
                    { trigger: 'video-id-change' },
                    { video: 'dQw4w9WgXcQ' },
                ],
                [DEBUG_LOG_EVENT.CaptureStage, { stage: 'capture-start' }, { video: 'dQw4w9WgXcQ' }],
                [DEBUG_LOG_EVENT.CaptureStage, { stage: 'bridge-ready' }, { video: 'dQw4w9WgXcQ' }],
                [
                    DEBUG_LOG_EVENT.CaptureActivation,
                    {

                        ok: true,
                        wasOn: false,
                        userIntervened: false,
                        hasTracks: 2,
                        actions: 2,
                    },
                    { video: 'dQw4w9WgXcQ' },
                ],
                [
                    DEBUG_LOG_EVENT.CaptureStage,
                    {
                        stage: 'capture-event-received',
                        lang: 'en',
                        bodyLength: ANY_NUMBER,
                        contentType: 'application/json; charset=UTF-8',
                        urlPath: '/api/timedtext',
                        urlParams: 'fmt,lang,v',
                        fmt: 'json3',
                        hasPot: false,
                    },
                    { video: 'dQw4w9WgXcQ' },
                ],
                [
                    DEBUG_LOG_EVENT.CaptureSucceeded,
                    expect.objectContaining({ segments: 1, lang: 'en' }),
                    { video: 'dQw4w9WgXcQ' },
                ],
                [DEBUG_LOG_EVENT.CaptureStage, { stage: 'cleanup-start' }, { video: 'dQw4w9WgXcQ' }],
                [
                    DEBUG_LOG_EVENT.CaptureStage,
                    expect.objectContaining({ stage: 'cleanup-finished', ok: true }),
                    { video: 'dQw4w9WgXcQ' },
                ],
            ]),
        );
        expect(JSON.stringify(events)).not.toContain('SENTINEL');
        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)).toHaveLength(0);
    });

    it('records exactly one capture-failed with the stable reason on timeout', async () => {
        const run = PlayerCaptionCapture.captureForVideoId('dQw4w9WgXcQ', {
            captureTimeoutMs: 10,
        });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(20);
        await finishCleanup();
        await run;

        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureFailed,
                {
                    reason: 'capture-timeout',
                    stage: 'waiting-capture',
                    attempts: 1,
                },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
        expect(JSON.stringify(debugLogClientMocks.log.mock.calls)).not.toContain(
            'Caption capture timed out',
        );
    });

    it('records one activation failure after the visible readiness budget', async () => {
        mockActivateBridge.mockResolvedValue({
            ok: false,
            reason: 'player-not-ready',
            error: 'SENTINEL player error',
        });
        const run = PlayerCaptionCapture.captureForVideoId('dQw4w9WgXcQ', {
            captureTimeoutMs: 500,
        });
        await acceptActivation();
        await vi.advanceTimersByTimeAsync(
            ACTIVATION_VISIBLE_BUDGET_MS + ACTIVATION_RETRY_DELAY_MS,
        );
        await finishCleanup();
        await run;

        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureActivation)).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureActivation,
                { ok: false, reason: 'player-not-ready' },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureFailed,
                {
                    reason: 'player-not-ready',
                    stage: 'activating',
                    attempts: ANY_NUMBER,
                },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
        expect(JSON.stringify(debugLogClientMocks.log.mock.calls)).not.toContain('SENTINEL');
    });

    it('records a parse failure without the parser message or body', async () => {
        const { run } = await startCapture('dQw4w9WgXcQ');
        dispatchTimedtextCapture('dQw4w9WgXcQ', 'SENTINEL-NOT-JSON');
        await finishCleanup();
        await run;

        expect(debugLogCalls(DEBUG_LOG_EVENT.CaptureFailed)).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureFailed,
                { reason: 'parse-failed', stage: 'parsing' },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
        expect(JSON.stringify(debugLogClientMocks.log.mock.calls)).not.toContain('SENTINEL');
    });

    it('logs only the boolean match against the owned video for observations', async () => {
        const { run } = await startCapture('dQw4w9WgXcQ');
        dispatchPageDiagnostic('mismatch', 'window', {
            stage: 'timedtext-observed',
            videoMatches: false,
            videoId: 'other',
        });
        expect(pageStageCalls()).toMatchObject([
            [DEBUG_LOG_EVENT.CaptureStage, { videoMatches: false }, { video: 'dQw4w9WgXcQ' }],
        ]);
        expect(JSON.stringify(pageStageCalls())).not.toContain('other');
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await run;
    });

    it('forwards allow-listed page diagnostics only during an owned capture', async () => {
        PlayerCaptionCapture.prepareBridgeForPage();
        dispatchPageDiagnostic('bridge:outside');
        await flushMicrotasks();
        expect(pageStageCalls()).toEqual([]);
        expect(countContentLogStage('page:timedtext-empty-body')).toBe(1);

        const { run } = await startCapture('dQw4w9WgXcQ');
        dispatchPageDiagnostic('bridge:inside');
        dispatchPageDiagnostic('bridge:inside', 'document');
        await flushMicrotasks();

        expect(pageStageCalls()).toEqual([
            [
                DEBUG_LOG_EVENT.CaptureStage,
                {
                    stage: 'page:timedtext-empty-body',
                    transport: 'xhr',
                    status: 200,
                    bodyLength: 0,
                    lang: 'en',
                    urlPath: '/api/timedtext',
                    urlParams: 'fmt,lang,pot,v',
                    fmt: 'json3',
                    hasPot: true,
                },
                { video: 'dQw4w9WgXcQ' },
            ],
        ]);
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await run;
    });

    it('rejects unknown stages, oversized strings and forged fields from the page', async () => {
        const { run } = await startCapture('dQw4w9WgXcQ');
        dispatchPageDiagnostic('bridge:unknown', 'window', { stage: 'bridge-installed' });
        dispatchPageDiagnostic('bridge:oversized', 'window', { transport: 'x'.repeat(65) });
        dispatchPageDiagnostic('bridge:forged', 'window', {
            error: 'SENTINEL https://example.test/?sig=SECRET',
            videoId: 'forgedvideo',
        });
        await flushMicrotasks();

        const calls = pageStageCalls();
        expect(calls).toHaveLength(1);
        expect(calls[0]?.[2]).toEqual({ video: 'dQw4w9WgXcQ' });
        expect(JSON.stringify(calls)).not.toContain('SENTINEL');
        expect(JSON.stringify(calls)).not.toContain('forgedvideo');
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await run;
    });

    it('stops forwarding page diagnostics after the per-session limit and resets per session', async () => {
        const { run: first } = await startCapture('dQw4w9WgXcQ');
        for (let i = 0; i <= DEBUG_LOG_BRIDGE_DIAGNOSTICS_PER_SESSION; i += 1) {
            dispatchPageDiagnostic(`bridge:limit-${String(i)}`);
        }
        await flushMicrotasks();
        expect(pageStageCalls()).toHaveLength(
            DEBUG_LOG_BRIDGE_DIAGNOSTICS_PER_SESSION,
        );
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await first;

        const { run: second } = await startCapture('dQw4w9WgXcQ');
        dispatchPageDiagnostic('bridge:next-session');
        await flushMicrotasks();
        expect(pageStageCalls()).toHaveLength(
            DEBUG_LOG_BRIDGE_DIAGNOSTICS_PER_SESSION + 1,
        );
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await second;
    });

    it('does not forward page diagnostics while logging is off', async () => {
        debugLogClientMocks.isEnabled.mockReturnValue(false);
        const { run } = await startCapture('dQw4w9WgXcQ');
        dispatchPageDiagnostic('bridge:off');
        await flushMicrotasks();

        expect(pageStageCalls()).toEqual([]);
        expect(countContentLogStage('page:timedtext-empty-body')).toBe(1);
        PlayerCaptionCapture.cancel('test');
        await finishCleanup();
        await run;
    });

    it('keeps the default capture timeout well inside the MAIN bridge lease', () => {
        // The MAIN lease must outlive the capture window: if the capture
        // budget could reach or exceed the lease, the bridge could return to
        // dormant pass-through mode mid-capture and drop the very response
        // the wait is still expecting.
        expect(DEFAULT_CAPTURE_TIMEOUT_MS).toBeLessThan(
            CAPTION_PAGE_BRIDGE_ACTIVE_LEASE_MS,
        );
    });
});
