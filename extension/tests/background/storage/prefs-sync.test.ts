import {

    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

const notifyTabs = vi.fn();
const notifyPorts = vi.fn();

vi.mock('@/background/messaging/broadcast-prefs-updated', () => ({
    PrefsBroadcast: { sendUpdatedToAllTabs: notifyTabs },
}));
vi.mock('@/background/messaging/prefs-port-hub', () => ({
    PrefsPortHub: { broadcastPrefsUpdate: notifyPorts },
}));

const storageGet = vi.fn();
const storageSet = vi.fn();

vi.mock('@/shared/browser', () => ({
    default: {
        storage: {
            local: {
                get: storageGet,
                set: storageSet,
            },
        },
    },
}));

const { PrefsSyncStorage } = await import('@/background/storage/prefs-sync');
const { DEFAULT_DETECTION_MODEL_ID, CHROME_BUILTIN_MODEL_ID } = await import('@/shared/detection-models');

describe('PrefsSyncStorage model migration', () => {
    beforeEach(() => {
        storageGet.mockReset();
        storageSet.mockReset();
        notifyTabs.mockReset().mockResolvedValue(undefined);
        notifyPorts.mockReset();
    });

    it('adds activeModelId to existing OpenRouter prefs', async () => {
        storageGet.mockResolvedValue({
            'topskip:prefs': { enabled: true, providerId: 'openrouter' },
        });
        const prefs = await PrefsSyncStorage.load();
        expect(prefs.activeModelId).toBe(DEFAULT_DETECTION_MODEL_ID);
        expect(prefs.providerId).toBe('openrouter');
        expect(storageSet).toHaveBeenCalled();
    });

    it.each([
        { providerId: 'chrome-prompt-api' },
        { providerId: 'chrome-prompt-api', activeModelId: CHROME_BUILTIN_MODEL_ID },
        { providerId: 'openrouter', activeModelId: CHROME_BUILTIN_MODEL_ID },
    ])('repairs and publishes an unavailable Chrome selection once (%#)', async (selection) => {
        const retained = { enabled: false, analysisMode: 'byok', theme: 'light' };
        const expected = { ...retained, providerId: 'openrouter', activeModelId: DEFAULT_DETECTION_MODEL_ID };
        storageGet.mockResolvedValueOnce({ 'topskip:prefs': { ...retained, ...selection } })
            .mockResolvedValue({ 'topskip:prefs': expected });

        expect(await PrefsSyncStorage.load()).toEqual(expected);
        expect(await PrefsSyncStorage.load()).toEqual(expected);

        expect(storageSet).toHaveBeenCalledExactlyOnceWith({ 'topskip:prefs': expected });
        expect(notifyTabs).toHaveBeenCalledExactlyOnceWith(expected);
        expect(notifyPorts).toHaveBeenCalledExactlyOnceWith(expected);
        expect(storageSet).toHaveBeenCalledBefore(notifyTabs);
        expect(storageSet).toHaveBeenCalledBefore(notifyPorts);
    });

    it('retains repaired preferences when tab notification fails', async () => {
        storageGet.mockResolvedValue({
            'topskip:prefs': { enabled: false, providerId: 'chrome-prompt-api', theme: 'dark' },
        });
        notifyTabs.mockRejectedValueOnce(new Error('tab query failed'));
        const prefs = await PrefsSyncStorage.load();
        expect(prefs).toMatchObject({ activeModelId: DEFAULT_DETECTION_MODEL_ID, enabled: false, theme: 'dark' });
        expect(notifyTabs).toHaveBeenCalledOnce();
        expect(notifyPorts).toHaveBeenCalledExactlyOnceWith(prefs);
        expect(storageSet).toHaveBeenCalledExactlyOnceWith({ 'topskip:prefs': prefs });
    });

    it.each([true, false])('keeps valid legacy settings when repair fails (persistent %s)', async (persistent) => {
        const row = { enabled: false, providerId: 'openrouter', analysisMode: 'byok' };
        storageGet.mockResolvedValue({ 'topskip:prefs': row });
        const failure = new Error('write failed');
        if (persistent) {
            storageSet.mockRejectedValue(failure);
        } else {
            storageSet.mockRejectedValueOnce(failure);
        }
        const expected = { ...row, activeModelId: DEFAULT_DETECTION_MODEL_ID, theme: 'system' };
        expect(await PrefsSyncStorage.load()).toEqual(expected);
        expect(storageSet).toHaveBeenCalledExactlyOnceWith({ 'topskip:prefs': expected });
        expect(notifyTabs).not.toHaveBeenCalled();
        expect(notifyPorts).not.toHaveBeenCalled();
        expect(await PrefsSyncStorage.load()).toEqual(expected);
        expect(storageSet).toHaveBeenCalledTimes(2);
    });

    it('still replaces corrupt rows', async () => {
        storageGet.mockResolvedValue({ 'topskip:prefs': { enabled: 'bad' } });
        const prefs = await PrefsSyncStorage.load();
        expect(prefs).toMatchObject({ enabled: true, analysisMode: 'server' });
        expect(storageSet).toHaveBeenCalledExactlyOnceWith({ 'topskip:prefs': prefs });
    });

    it('defaults legacy prefs to server analysis mode', async () => {
        storageGet.mockResolvedValue({
            'topskip:prefs': { enabled: true, providerId: 'openrouter' },
        });

        const prefs = await PrefsSyncStorage.load();

        expect(prefs.analysisMode).toBe('server');
        expect(storageSet).toHaveBeenCalledWith({
            'topskip:prefs': {
                enabled: true,
                providerId: 'openrouter',
                activeModelId: DEFAULT_DETECTION_MODEL_ID,
                analysisMode: 'server',
                theme: 'system',
            },
        });
    });

    it('lets rows written before the theme follow the device', async () => {
        storageGet.mockResolvedValue({
            'topskip:prefs': {
                enabled: true,
                providerId: 'openrouter',
                activeModelId: DEFAULT_DETECTION_MODEL_ID,
                analysisMode: 'byok',
            },
        });

        const prefs = await PrefsSyncStorage.load();

        expect(prefs.theme).toBe('system');
        expect(prefs.analysisMode).toBe('byok');
        expect(storageSet).toHaveBeenCalledOnce();
    });

    it('keeps a stored theme without rewriting the row', async () => {
        storageGet.mockResolvedValue({
            'topskip:prefs': {
                enabled: true,
                providerId: 'openrouter',
                activeModelId: DEFAULT_DETECTION_MODEL_ID,
                analysisMode: 'server',
                theme: 'dark',
            },
        });

        const prefs = await PrefsSyncStorage.load();

        expect(prefs.theme).toBe('dark');
        expect(storageSet).not.toHaveBeenCalled();
    });

    it('repairs an unknown theme to the device default', async () => {
        storageGet.mockResolvedValue({
            'topskip:prefs': {
                enabled: false,
                providerId: 'openrouter',
                activeModelId: DEFAULT_DETECTION_MODEL_ID,
                analysisMode: 'server',
                theme: 'sepia',
            },
        });

        const prefs = await PrefsSyncStorage.load();

        expect(prefs).toMatchObject({ enabled: false, theme: 'system' });
    });
});
