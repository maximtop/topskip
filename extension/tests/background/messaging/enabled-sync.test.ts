import {

    describe,
    expect,
    it,
    vi,
    beforeEach,
} from 'vitest';

import { OpenRouterRuntimeMessages } from '@/background/messaging/openrouter-runtime-messages';
import { PrefsPortHub } from '@/background/messaging/prefs-port-hub';
import { PromoAnalysis } from '@/background/messaging/promo-analysis';
import { PrefsRuntimeMessages } from '@/background/messaging/runtime-messages';
import { ServerRequestScope } from '@/background/server-request-scope';
import { PrefsSyncStorage } from '@/background/storage/prefs-sync';
import {
    ANALYSIS_MODE,
    THEME_PREFERENCE,
    STORAGE_KEY_PREFS,
    STORAGE_KEY_OPENROUTER,
} from '@/shared/constants';

const {
    sendMessage,
    storageSetAccessLevel,
    storageGet,
    storageSet,
    tabsQuery,
    tabsSendMessage,
} = vi.hoisted(() => ({
    sendMessage: vi.fn(),
    storageSetAccessLevel: vi.fn().mockResolvedValue(undefined),
    storageGet: vi.fn(),
    storageSet: vi.fn(),
    tabsQuery: vi.fn().mockResolvedValue([]),
    tabsSendMessage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/shared/browser', () => ({
    default: {
        runtime: { sendMessage },
        storage: {
            local: {
                setAccessLevel: storageSetAccessLevel,
                get: storageGet,
                set: storageSet,
            },
        },
        tabs: { query: tabsQuery, sendMessage: tabsSendMessage },
    },
}));

// --------------------------------------------------------------
// FR-014 removed: SET_PREFS no longer touches OpenRouter storage
// --------------------------------------------------------------

describe('SET_PREFS does NOT propagate to OpenRouter storage (FR-014 removed)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        storageGet.mockImplementation((key: string) => {
            if (key === STORAGE_KEY_PREFS) {
                return Promise.resolve({
                    [STORAGE_KEY_PREFS]: {
                        enabled: true,
                        providerId: 'openrouter',
                    },
                });
            }
            if (key === STORAGE_KEY_OPENROUTER) {
                return Promise.resolve({
                    [STORAGE_KEY_OPENROUTER]: {
                        apiKey: 'sk-test',
                        model: 'test/model',
                        customModels: [],
                    },
                });
            }
            return Promise.resolve({});
        });
        storageSet.mockResolvedValue(undefined);
    });

    it('SET_PREFS saves prefs but does not write OpenRouter storage', async () => {
        const result = await PrefsRuntimeMessages.handleSet(false);
        expect(result).toEqual({ ok: true });

        // Prefs key must be written
        const prefsSetCall = storageSet.mock.calls.find((call: unknown[]) => {
            const arg = call[0] as Record<string, unknown>;
            return STORAGE_KEY_PREFS in arg;
        });
        expect(prefsSetCall).toBeDefined();

        // OpenRouter key must NOT be written
        const orSetCall = storageSet.mock.calls.find((call: unknown[]) => {
            const arg = call[0] as Record<string, unknown>;
            return STORAGE_KEY_OPENROUTER in arg;
        });
        expect(orSetCall).toBeUndefined();
    });
});

// --------------------------------------------------------------
// FR-015 removed: SET_OPENROUTER_CONFIG no longer touches prefs
// --------------------------------------------------------------

describe('SET_OPENROUTER_CONFIG does NOT propagate to prefs (FR-015 removed)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        storageGet.mockImplementation((key: string) => {
            if (key === STORAGE_KEY_PREFS) {
                return Promise.resolve({
                    [STORAGE_KEY_PREFS]: {
                        enabled: true,
                        providerId: 'openrouter',
                    },
                });
            }
            if (key === STORAGE_KEY_OPENROUTER) {
                return Promise.resolve({
                    [STORAGE_KEY_OPENROUTER]: {
                        apiKey: 'sk-test',
                        model: 'test/model',
                        customModels: [],
                    },
                });
            }
            return Promise.resolve({});
        });
        storageSet.mockResolvedValue(undefined);
        tabsQuery.mockResolvedValue([]);
    });

    it('SET_OPENROUTER_CONFIG saves OR config but does not write prefs', async () => {
        const result = await OpenRouterRuntimeMessages.handleSet(
            '',
            'test/model',
        );
        expect(result).toEqual({ ok: true });

        // OpenRouter key must be written
        const orSetCall = storageSet.mock.calls.find((call: unknown[]) => {
            const arg = call[0] as Record<string, unknown>;
            return STORAGE_KEY_OPENROUTER in arg;
        });
        expect(orSetCall).toBeDefined();

        // Prefs key must NOT be written
        const prefsSetCall = storageSet.mock.calls.find((call: unknown[]) => {
            const arg = call[0] as Record<string, unknown>;
            return STORAGE_KEY_PREFS in arg;
        });
        expect(prefsSetCall).toBeUndefined();
    });
});

describe('SET_ANALYSIS_MODE', () => {
    const currentPrefs = {
        enabled: true,
        providerId: 'openai',
        activeModelId: 'openai:gpt-5.2',
        analysisMode: ANALYSIS_MODE.Server,
        theme: THEME_PREFERENCE.System,
    };

    beforeEach(() => {
        vi.clearAllMocks();
        storageGet.mockResolvedValue({
            [STORAGE_KEY_PREFS]: currentPrefs,
        });
        storageSet.mockResolvedValue(undefined);
        tabsQuery.mockResolvedValue([{ id: 21 }]);
        tabsSendMessage.mockResolvedValue(undefined);
    });

    it.each([ANALYSIS_MODE.Byok, ANALYSIS_MODE.Server])(
        'persists %s without clearing BYOK settings and broadcasts it',
        async (analysisMode) => {
            const portBroadcast = vi
                .spyOn(PrefsPortHub, 'broadcastPrefsUpdate')
                .mockImplementation(() => {});

            const response = await PrefsRuntimeMessages.handleSetAnalysisMode(analysisMode);
            const prefs = { ...currentPrefs, analysisMode };

            expect(storageSet).toHaveBeenCalledWith({
                [STORAGE_KEY_PREFS]: prefs,
            });
            expect(tabsSendMessage).toHaveBeenCalledWith(21, {
                type: 'TOPSKIP_PREFS_UPDATED',
                prefs,
            });
            expect(portBroadcast).toHaveBeenCalledWith(prefs);
            expect(response).toEqual({ ok: true, prefs });
        },
    );

    it('returns a typed error when the mode cannot be persisted', async () => {
        storageSet.mockRejectedValue(new Error('storage unavailable'));

        await expect(
            PrefsRuntimeMessages.handleSetAnalysisMode(ANALYSIS_MODE.Byok),
        ).resolves.toEqual({ ok: false, error: 'storage unavailable' });
    });
});

describe('SET_THEME', () => {
    const currentPrefs = {
        enabled: true,
        providerId: 'openai',
        activeModelId: 'openai:gpt-5.2',
        analysisMode: ANALYSIS_MODE.Byok,
        theme: THEME_PREFERENCE.System,
    };

    beforeEach(() => {
        vi.clearAllMocks();
        storageGet.mockResolvedValue({
            [STORAGE_KEY_PREFS]: currentPrefs,
        });
        storageSet.mockResolvedValue(undefined);
        tabsQuery.mockResolvedValue([{ id: 21 }]);
        tabsSendMessage.mockResolvedValue(undefined);
    });

    it('persists the theme next to the other prefs and fans it out', async () => {
        const portBroadcast = vi
            .spyOn(PrefsPortHub, 'broadcastPrefsUpdate')
            .mockImplementation(() => {});

        const response = await PrefsRuntimeMessages.handleSetTheme(
            THEME_PREFERENCE.Dark,
        );
        const prefs = { ...currentPrefs, theme: THEME_PREFERENCE.Dark };

        expect(storageSet).toHaveBeenCalledWith({ [STORAGE_KEY_PREFS]: prefs });
        expect(portBroadcast).toHaveBeenCalledWith(prefs);
        expect(tabsSendMessage).toHaveBeenCalledWith(21, {
            type: 'TOPSKIP_PREFS_UPDATED',
            prefs,
        });
        expect(response).toEqual({ ok: true, prefs });
    });
});

describe('BYOK preference transition ownership', () => {
    const currentByokPrefs = {
        enabled: true,
        providerId: 'openrouter',
        activeModelId: 'openrouter:test',
        analysisMode: ANALYSIS_MODE.Byok,
        theme: THEME_PREFERENCE.System,
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        storageGet.mockResolvedValue({
            [STORAGE_KEY_PREFS]: currentByokPrefs,
        });
        storageSet.mockResolvedValue(undefined);
        tabsQuery.mockResolvedValue([]);
        await PrefsSyncStorage.save(currentByokPrefs);
        vi.clearAllMocks();
        storageSet.mockResolvedValue(undefined);
        tabsQuery.mockResolvedValue([]);
    });

    it('aborts BYOK analysis before persisting a disable transition', async () => {
        const abortAll = vi
            .spyOn(PromoAnalysis, 'abortAll')
            .mockImplementation(() => {});

        await expect(PrefsRuntimeMessages.handleSet(false)).resolves.toEqual({
            ok: true,
        });

        expect(abortAll).toHaveBeenCalledOnce();
        const abortOrder = abortAll.mock.invocationCallOrder[0];
        const saveOrder = storageSet.mock.invocationCallOrder.at(-1);
        if (abortOrder === undefined || saveOrder === undefined) {
            throw new Error('Missing preference transition invocation');
        }
        expect(abortOrder).toBeLessThan(saveOrder);
    });

    it('aborts BYOK analysis before switching to Server mode', async () => {
        const abortAll = vi
            .spyOn(PromoAnalysis, 'abortAll')
            .mockImplementation(() => {});

        await expect(
            PrefsRuntimeMessages.handleSetAnalysisMode(ANALYSIS_MODE.Server),
        ).resolves.toMatchObject({ ok: true });

        expect(abortAll).toHaveBeenCalledOnce();
        const abortOrder = abortAll.mock.invocationCallOrder[0];
        const saveOrder = storageSet.mock.invocationCallOrder.at(-1);
        if (abortOrder === undefined || saveOrder === undefined) {
            throw new Error('Missing preference transition invocation');
        }
        expect(abortOrder).toBeLessThan(saveOrder);
    });

    it('retains current BYOK work for non-invalidating writes', async () => {
        const abortAll = vi
            .spyOn(PromoAnalysis, 'abortAll')
            .mockImplementation(() => {});

        await expect(PrefsRuntimeMessages.handleSet(true)).resolves.toEqual({
            ok: true,
        });
        await expect(
            PrefsRuntimeMessages.handleSetAnalysisMode(ANALYSIS_MODE.Byok),
        ).resolves.toMatchObject({ ok: true });

        expect(abortAll).not.toHaveBeenCalled();
    });
});

describe('Server request cancellation on preference changes', () => {
    const serverPrefs = {
        enabled: true,
        providerId: 'openrouter',
        activeModelId: 'openrouter:test',
        analysisMode: ANALYSIS_MODE.Server,
        theme: THEME_PREFERENCE.System,
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        storageGet.mockResolvedValue({ [STORAGE_KEY_PREFS]: serverPrefs });
        storageSet.mockResolvedValue(undefined);
        tabsQuery.mockResolvedValue([]);
        vi.spyOn(PrefsPortHub, 'broadcastPrefsUpdate').mockImplementation(() => {});
        await PrefsSyncStorage.save(serverPrefs);
    });

    it.each([
        ['TopSkip is turned off', () => PrefsRuntimeMessages.handleSet(false)],
        [
            'the mode changes to Private BYOK',
            () => PrefsRuntimeMessages.handleSetAnalysisMode(ANALYSIS_MODE.Byok),
        ],
    ])('cancels running Server requests when %s', async (_name, change) => {
        const signal = ServerRequestScope.signal();

        await change();

        expect(signal.aborted).toBe(true);
        expect(ServerRequestScope.signal().aborted).toBe(false);
    });

    it('keeps Server requests running for unrelated writes', async () => {
        const signal = ServerRequestScope.signal();

        await PrefsRuntimeMessages.handleSetTheme(THEME_PREFERENCE.Dark);
        await PrefsRuntimeMessages.handleSet(true);

        expect(signal.aborted).toBe(false);
    });
});
