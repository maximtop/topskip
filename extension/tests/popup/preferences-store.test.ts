import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PreferencesStore } from '@/popup/preferences-store';
import { POPUP_CORE_PREFS_REQUEST_TIMEOUT_MS } from '@/popup/constants';
import { TOPSKIP_MESSAGE } from '@/shared/messages';
import { ANALYSIS_MODE } from '@/shared/constants';

const mocks = vi.hoisted(() => ({
    sendMessage: vi.fn(),
    connectPostMessage: vi.fn(),
    connectDisconnect: vi.fn(),
    connectOnDisconnect: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
    },
    connectOnMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
    },
}));

const mockPort = {
    name: 'topskip:prefs',
    postMessage: mocks.connectPostMessage,
    disconnect: mocks.connectDisconnect,
    onDisconnect: mocks.connectOnDisconnect,
    onMessage: mocks.connectOnMessage,
};

vi.mock('@/shared/browser', () => ({
    default: {
        runtime: {
            sendMessage: mocks.sendMessage,
            connect: vi.fn(() => mockPort),
        },
    },
}));

/**
 * Default mock implementation that dispatches by message type.
 * GET_PREFS → prefs response; GET_ACTIVE_PROVIDER → provider response.
 *
 * @param msg - Inbound message from sendMessage.
 * @returns Mock response promise.
 */
function defaultSendMessage(msg: unknown): Promise<unknown> {
    const type: unknown =
        msg && typeof msg === 'object' ? Reflect.get(msg, 'type') : undefined;
    if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
        return Promise.resolve({
            ok: true,
            providerId: 'openrouter',
            displayName: 'OpenRouter',
            modelName: 'google/gemini-2.0-flash',
        });
    }
    // Default: prefs response
    return Promise.resolve({
        ok: true,
        prefs: { enabled: false, providerId: 'openrouter' },
    });
}

describe('PreferencesStore', () => {
    beforeEach(() => {
        mocks.sendMessage.mockReset();
        mocks.sendMessage.mockImplementation(defaultSendMessage);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.clearAllMocks();
    });

    it('load applies stored enabled flag', async () => {
        const store = new PreferencesStore();
        await store.load();
        expect(store.enabled).toBe(false);
        expect(mocks.sendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.GET_PREFS,
        });
    });

    it('load applies the stored analysis mode', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_PREFS) {
                return Promise.resolve({
                    ok: true,
                    prefs: {
                        enabled: true,
                        providerId: 'openrouter',
                        activeModelId: 'openrouter:test',
                        analysisMode: ANALYSIS_MODE.Byok,
                    },
                });
            }
            return defaultSendMessage(msg);
        });

        const store = new PreferencesStore();
        await store.load();

        expect(store.analysisMode).toBe(ANALYSIS_MODE.Byok);
    });

    it('load prefers GET_MODEL_SETTINGS and does not fall back to GET_ACTIVE_PROVIDER when the active model is found', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_MODEL_SETTINGS) {
                return Promise.resolve({
                    ok: true,
                    activeModelId: 'openrouter:test-model',
                    models: [
                        {
                            id: 'openrouter:test-model',
                            label: 'Test Model',
                            providerId: 'openrouter',
                            providerLabel: 'OpenRouter',
                            modelName: 'test-model',
                            requiresConnection: true,
                            availability: 'available',
                        },
                    ],
                    connections: [],
                    customOpenRouterModels: [],
                });
            }
            if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
                throw new Error(
                    'must not fall back to GET_ACTIVE_PROVIDER when GET_MODEL_SETTINGS resolves the active model',
                );
            }
            return defaultSendMessage(msg);
        });

        const store = new PreferencesStore();
        await store.load();
        // load() fires refreshPresentationMetadata without awaiting it so
        // core prefs stay usable even if the secondary read stalls — flush
        // the pending microtasks before asserting on its result.
        await Promise.resolve();
        await Promise.resolve();

        expect(store.providerId).toBe('openrouter');
        expect(store.providerDisplayName).toBe('OpenRouter');
        expect(store.modelDisplayName).toBe('Test Model');
    });

    it('load marks prefs as known and applies the stored theme', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_PREFS) {
                return Promise.resolve({
                    ok: true,
                    prefs: {
                        enabled: true,
                        providerId: 'openrouter',
                        activeModelId: 'openrouter:test-model',
                        analysisMode: ANALYSIS_MODE.Server,
                        theme: 'dark',
                    },
                });
            }
            return defaultSendMessage(msg);
        });

        const store = new PreferencesStore();
        expect(store.loaded).toBe(false);
        expect(store.theme).toBe('system');
        await store.load();

        expect(store.loaded).toBe(true);
        expect(store.theme).toBe('dark');
    });

    it('follows theme changes pushed over the preferences port', async () => {
        const store = new PreferencesStore();
        await store.load();
        store.connectPort();
        const listener = mocks.connectOnMessage.addListener.mock
            .calls[0][0] as (msg: unknown) => void;

        listener({
            type: 'TOPSKIP_PREFS_UPDATED',
            prefs: {
                enabled: true,
                providerId: 'openrouter',
                activeModelId: 'openrouter:test-model',
                analysisMode: ANALYSIS_MODE.Server,
                theme: 'light',
            },
        });

        expect(store.theme).toBe('light');
    });

    it.each([
        [true, { status: 'missing', hostAccessStatus: 'granted', hostLabel: 'openrouter.ai' }],
        [false, null],
    ] as const)(
        'exposes the connection behind a model that requires one (%s)',
        async (requiresConnection, expected) => {
            mocks.sendMessage.mockImplementation((msg: unknown) => {
                const type: unknown =
                    msg && typeof msg === 'object'
                        ? Reflect.get(msg, 'type')
                        : undefined;
                if (type === TOPSKIP_MESSAGE.GET_MODEL_SETTINGS) {
                    return Promise.resolve({
                        ok: true,
                        activeModelId: 'openrouter:test-model',
                        models: [
                            {
                                id: 'openrouter:test-model',
                                label: 'Test Model',
                                providerId: 'openrouter',
                                providerLabel: 'OpenRouter',
                                modelName: 'test-model',
                                requiresConnection,
                                availability: 'available',
                            },
                        ],
                        connections: [
                            {
                                providerId: 'openrouter',
                                providerLabel: 'OpenRouter',
                                requiredForActiveModel: requiresConnection,
                                apiKeyMasked: null,
                                status: 'missing',
                                hostAccessStatus: 'granted',
                            },
                        ],
                        customOpenRouterModels: [],
                    });
                }
                return defaultSendMessage(msg);
            });

            const store = new PreferencesStore();
            await store.load();
            // Same two-hop flush as the model-settings test above.
            await Promise.resolve();
            await Promise.resolve();

            expect(store.activeConnection).toEqual(expected);
        },
    );

    it('load falls back to GET_ACTIVE_PROVIDER when GET_MODEL_SETTINGS has no matching active model', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_MODEL_SETTINGS) {
                return Promise.resolve({
                    ok: true,
                    activeModelId: 'openrouter:missing-model',
                    models: [],
                    connections: [],
                    customOpenRouterModels: [],
                });
            }
            return defaultSendMessage(msg);
        });

        const store = new PreferencesStore();
        await store.load();
        // The fallback chains a second sendMessage after GET_MODEL_SETTINGS;
        // flush both microtask hops before asserting (see comment above).
        await Promise.resolve();
        await Promise.resolve();

        expect(store.providerDisplayName).toBe('OpenRouter');
        expect(store.modelDisplayName).toBe('google/gemini-2.0-flash');
        expect(mocks.sendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER,
        });
    });

    it('load applies stored enabled flag and providerId', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
                return Promise.resolve({
                    ok: true,
                    providerId: 'chrome-prompt-api',
                    displayName: 'Chrome Built-in',
                    modelName: 'Gemini Nano',
                });
            }
            return Promise.resolve({
                ok: true,
                prefs: { enabled: false, providerId: 'chrome-prompt-api' },
            });
        });
        const store = new PreferencesStore();
        await store.load();
        expect(store.enabled).toBe(false);
        expect(store.providerId).toBe('chrome-prompt-api');
    });

    it('setEnabled sends SET_PREFS to background', async () => {
        mocks.sendMessage.mockResolvedValue({ ok: true });
        const store = new PreferencesStore();
        await store.setEnabled(true);
        expect(mocks.sendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.SET_PREFS,
            enabled: true,
        });
    });

    it('load rejects when background returns error', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
                return Promise.resolve({ ok: false, error: 'unavailable' });
            }
            return Promise.resolve({ ok: false, error: 'storage failure' });
        });

        const store = new PreferencesStore();
        await expect(store.load()).rejects.toThrow('storage failure');
    });

    it('times out a lost core prefs reply and succeeds on retry', async () => {
        vi.useFakeTimers();
        let prefsAttempts = 0;
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type !== TOPSKIP_MESSAGE.GET_PREFS) {
                return defaultSendMessage(msg);
            }
            prefsAttempts += 1;
            if (prefsAttempts === 1) {
                return new Promise<unknown>(() => {
                    // Simulates a reply lost with the previous worker.
                });
            }
            return Promise.resolve({
                ok: true,
                prefs: {
                    enabled: false,
                    providerId: 'openrouter',
                    analysisMode: ANALYSIS_MODE.Server,
                },
            });
        });
        const store = new PreferencesStore();
        let settled = false;
        const firstLoad = store.load();
        void firstLoad.then(
            () => {
                settled = true;
            },
            () => {
                settled = true;
            },
        );

        await vi.advanceTimersByTimeAsync(
            POPUP_CORE_PREFS_REQUEST_TIMEOUT_MS - 1,
        );
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        await expect(firstLoad).rejects.toThrow(
            'Core preferences request timed out.',
        );
        expect(vi.getTimerCount()).toBe(0);

        await expect(store.load()).resolves.toBeUndefined();
        expect(prefsAttempts).toBe(2);
        expect(store.enabled).toBe(false);
    });

    it('keeps validated core prefs when optional metadata refresh rejects', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_PREFS) {
                return Promise.resolve({
                    ok: true,
                    prefs: {
                        enabled: false,
                        providerId: 'chrome-prompt-api',
                        analysisMode: ANALYSIS_MODE.Server,
                    },
                });
            }
            return Promise.reject(new Error('metadata unavailable'));
        });

        const store = new PreferencesStore();
        await expect(store.load()).resolves.toBeUndefined();
        expect(store.enabled).toBe(false);
        expect(store.analysisMode).toBe(ANALYSIS_MODE.Server);
        expect(store.providerId).toBe('chrome-prompt-api');
    });

    it('does not wait for unresolved optional metadata after core prefs', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_PREFS) {
                return Promise.resolve({
                    ok: true,
                    prefs: {
                        enabled: false,
                        providerId: 'openrouter',
                        analysisMode: ANALYSIS_MODE.Server,
                    },
                });
            }
            return new Promise<unknown>(() => {
                // A lost MV3 reply must not keep core preferences pending.
            });
        });

        const store = new PreferencesStore();
        await expect(store.load()).resolves.toBeUndefined();
        expect(store.enabled).toBe(false);
        expect(store.providerId).toBe('openrouter');
    });

    it('setEnabled rejects and reverts on background error', async () => {
        const store = new PreferencesStore();
        store.enabled = true;
        mocks.sendMessage.mockResolvedValueOnce({
            ok: false,
            error: 'write denied',
        });

        await expect(store.setEnabled(false)).rejects.toThrow('write denied');
        expect(store.enabled).toBe(true);
    });

    it('setEnabled rejects and reverts when sendMessage itself throws', async () => {
        const store = new PreferencesStore();
        store.enabled = true;
        mocks.sendMessage.mockRejectedValueOnce(
            new Error('extension context invalidated'),
        );

        await expect(store.setEnabled(false)).rejects.toThrow(
            'extension context invalidated',
        );
        expect(store.enabled).toBe(true);
    });

    it('connectPort listens for PREFS_UPDATED on the port', () => {
        const store = new PreferencesStore();
        store.connectPort();
        expect(mocks.connectOnMessage.addListener).toHaveBeenCalledOnce();
    });

    it('updates enabled when a PREFS_UPDATED message arrives on the port', () => {
        const store = new PreferencesStore();
        store.connectPort();

        // Grab the listener that was registered
        const listener = mocks.connectOnMessage.addListener.mock
            .calls[0][0] as (msg: unknown) => void;

        // Simulate a message from the background
        listener({
            type: 'TOPSKIP_PREFS_UPDATED',
            prefs: { enabled: false, providerId: 'openrouter' },
        });

        expect(store.enabled).toBe(false);
        expect(store.providerId).toBe('openrouter');

        listener({
            type: 'TOPSKIP_PREFS_UPDATED',
            prefs: { enabled: true, providerId: 'chrome-prompt-api' },
        });

        expect(store.enabled).toBe(true);
        expect(store.providerId).toBe('chrome-prompt-api');
    });

    it('updates analysis mode from the preferences port', () => {
        const store = new PreferencesStore();
        store.connectPort();
        const listener = mocks.connectOnMessage.addListener.mock
            .calls[0][0] as (msg: unknown) => void;

        listener({
            type: TOPSKIP_MESSAGE.PREFS_UPDATED,
            prefs: {
                enabled: true,
                providerId: 'openrouter',
                activeModelId: 'openrouter:test',
                analysisMode: ANALYSIS_MODE.Byok,
            },
        });

        expect(store.analysisMode).toBe(ANALYSIS_MODE.Byok);
    });

    it('ignores invalid messages on the port', () => {
        const store = new PreferencesStore();
        store.enabled = true;
        store.connectPort();

        const listener = mocks.connectOnMessage.addListener.mock
            .calls[0][0] as (msg: unknown) => void;

        listener({ type: 'UNKNOWN_TYPE' });
        expect(store.enabled).toBe(true);

        listener(null);
        expect(store.enabled).toBe(true);
    });

    it('disconnectPort calls port.disconnect', () => {
        const store = new PreferencesStore();
        store.connectPort();
        store.disconnectPort();
        expect(mocks.connectDisconnect).toHaveBeenCalledOnce();
    });

    it('load populates providerDisplayName and modelDisplayName', async () => {
        const store = new PreferencesStore();
        await store.load();
        await vi.waitFor(() => {
            expect(store.providerDisplayName).toBe('OpenRouter');
            expect(store.modelDisplayName).toBe('google/gemini-2.0-flash');
        });
        expect(mocks.sendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER,
        });
    });

    it('load sets empty display names when GET_ACTIVE_PROVIDER fails', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
                return Promise.resolve({ ok: false, error: 'unavailable' });
            }
            return Promise.resolve({
                ok: true,
                prefs: { enabled: true, providerId: 'openrouter' },
            });
        });
        const store = new PreferencesStore();
        await store.load();
        expect(store.providerDisplayName).toBe('');
        expect(store.modelDisplayName).toBe('');
    });

    it('port message with changed providerId triggers refreshProviderDisplay', async () => {
        const store = new PreferencesStore();
        await store.load();

        // Seed refresh response for the provider change
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;
            if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
                return Promise.resolve({
                    ok: true,
                    providerId: 'chrome-prompt-api',
                    displayName: 'Chrome Built-in',
                    modelName: 'Gemini Nano',
                });
            }
            return Promise.resolve({ ok: true });
        });

        store.connectPort();

        const listener = mocks.connectOnMessage.addListener.mock
            .calls[0][0] as (msg: unknown) => void;

        // Simulate provider change arriving on port
        listener({
            type: 'TOPSKIP_PREFS_UPDATED',
            prefs: { enabled: true, providerId: 'chrome-prompt-api' },
        });

        // refreshProviderDisplay is async — flush microtasks
        await Promise.resolve();
        await Promise.resolve();

        expect(store.providerDisplayName).toBe('Chrome Built-in');
        expect(store.modelDisplayName).toBe('Gemini Nano');
    });

    it('port message with same providerId does NOT call GET_ACTIVE_PROVIDER', async () => {
        const store = new PreferencesStore();
        await store.load();
        const callsBefore = mocks.sendMessage.mock.calls.length;

        store.connectPort();
        const listener = mocks.connectOnMessage.addListener.mock
            .calls[0][0] as (msg: unknown) => void;

        // Same provider as loaded ('openrouter')
        listener({
            type: 'TOPSKIP_PREFS_UPDATED',
            prefs: { enabled: false, providerId: 'openrouter' },
        });

        await Promise.resolve();

        // No extra sendMessage call for GET_ACTIVE_PROVIDER
        expect(mocks.sendMessage.mock.calls.length).toBe(callsBefore);
    });

    it('load fetches chrome model availability for chrome provider', async () => {
        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;

            if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
                return Promise.resolve({
                    ok: true,
                    providerId: 'chrome-prompt-api',
                    displayName: 'Chrome Built-in',
                    modelName: 'Gemini Nano',
                });
            }
            if (type === TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS) {
                return Promise.resolve({
                    ok: true,
                    availability: 'downloading',
                    downloadProgress: 25,
                });
            }
            return Promise.resolve({
                ok: true,
                prefs: { enabled: true, providerId: 'chrome-prompt-api' },
            });
        });

        const store = new PreferencesStore();
        await store.load();

        await vi.waitFor(() => {
            expect(store.chromeModelAvailability).toBe('downloading');
        });
        expect(mocks.sendMessage).toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS,
        });
    });

    it('load skips chrome model availability for openrouter', async () => {
        const store = new PreferencesStore();
        await store.load();

        expect(store.chromeModelAvailability).toBeNull();
        expect(mocks.sendMessage).not.toHaveBeenCalledWith({
            type: TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS,
        });
    });

    it('provider switch to chrome refreshes model availability', async () => {
        const store = new PreferencesStore();
        await store.load();

        mocks.sendMessage.mockImplementation((msg: unknown) => {
            const type: unknown =
                msg && typeof msg === 'object'
                    ? Reflect.get(msg, 'type')
                    : undefined;

            if (type === TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER) {
                return Promise.resolve({
                    ok: true,
                    providerId: 'chrome-prompt-api',
                    displayName: 'Chrome Built-in',
                    modelName: 'Gemini Nano',
                });
            }
            if (type === TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS) {
                return Promise.resolve({
                    ok: true,
                    availability: 'downloadable',
                    downloadProgress: null,
                });
            }
            return Promise.resolve({ ok: true });
        });

        store.connectPort();
        const listener = mocks.connectOnMessage.addListener.mock
            .calls[0][0] as (msg: unknown) => void;

        listener({
            type: TOPSKIP_MESSAGE.PREFS_UPDATED,
            prefs: { enabled: true, providerId: 'chrome-prompt-api' },
        });

        await Promise.resolve();
        await Promise.resolve();

        expect(store.chromeModelAvailability).toBe('downloadable');
    });
});
