import {

    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { ModelRuntimeMessages } from '@/background/messaging/model-runtime-messages';
import { OpenRouterRuntimeMessages } from '@/background/messaging/openrouter-runtime-messages';
import { OpenRouterAdapter } from '@/background/providers/openrouter-adapter';
import { OpenRouterStorage } from '@/background/storage/openrouter-storage';
import { PrefsSyncStorage } from '@/background/storage/prefs-sync';
import { STORAGE_KEY_OPENROUTER } from '@/shared/constants';
import { buildOpenRouterModelId, DEFAULT_DETECTION_MODEL_ID } from '@/shared/detection-models';
import { OPENROUTER_DEFAULT_MODEL_SLUG } from '@/shared/openrouter-model-presets';

import { createMemoryStorageArea } from '../../helpers/memory-storage-area';

const local = createMemoryStorageArea();

vi.mock('@/shared/browser', () => ({
    default: {
        storage: {
            get local() {
                return Object.assign(local, { setAccessLevel: vi.fn() });
            },
        },
        permissions: { contains: async () => true },
    },
}));
vi.mock('@/background/debug-log/debug-log', () => ({ DebugLog: { record: vi.fn() } }));
const { restartRuns } = vi.hoisted(() => ({ restartRuns: vi.fn() }));
vi.mock('@/background/messaging/promo-analysis', () => ({ PromoAnalysis: { restartRuns } }));

const { tabs, ports } = vi.hoisted(() => ({ tabs: vi.fn(), ports: vi.fn() }));
vi.mock('@/background/messaging/broadcast-prefs-updated', () => ({ PrefsBroadcast: { sendUpdatedToAllTabs: tabs } }));
vi.mock('@/background/messaging/prefs-port-hub', () => ({ PrefsPortHub: { broadcastPrefsUpdate: ports } }));

const slug = 'vendor/custom';
const activeModelId = buildOpenRouterModelId(slug);

async function selectCustom(): Promise<void> {
    expect((await OpenRouterRuntimeMessages.handleAddCustomModel(slug)).ok).toBe(true);
    expect((await ModelRuntimeMessages.handleSetActiveModel(activeModelId)).ok).toBe(true);
}

describe('provider settings across storage reads', () => {
    beforeEach(async () => {
        local.reset();
        await PrefsSyncStorage.ready();
    });

    it('makes the preselected preset usable after saving only a key with access granted', async () => {
        await PrefsSyncStorage.save({ ...await PrefsSyncStorage.load(), analysisMode: 'byok' });
        const saved = await ModelRuntimeMessages.handleSaveConnectionKey('openrouter', 'test-key');
        expect(saved.ok).toBe(true);
        expect((await OpenRouterStorage.load()).model).toBe(OPENROUTER_DEFAULT_MODEL_SLUG);
        expect(await new OpenRouterAdapter().availability()).toBe('available');
    });

    it('retains the new selection across preferences and settings reads', async () => {
        await selectCustom();
        expect((await PrefsSyncStorage.load()).activeModelId).toBe(activeModelId);
        expect(await ModelRuntimeMessages.handleGetSettings()).toMatchObject({ activeModelId });
        expect((await OpenRouterStorage.load()).model).toBe(slug);
    });

    it('propagates a catalog failure without rewriting either row', async () => {
        await selectCustom();
        const before = structuredClone(local.data);
        local.get.mockResolvedValueOnce(before).mockRejectedValueOnce(new Error('read failed'));
        await expect(PrefsSyncStorage.load()).rejects.toThrow('read failed');
        expect(local.data).toEqual(before);
    });

    it('recognizes legacy selections without migrating on a preference read', async () => {
        local.data[STORAGE_KEY_OPENROUTER] = { model: slug, apiKey: 'test' };
        await PrefsSyncStorage.save({ ...await PrefsSyncStorage.load(), activeModelId });
        local.set.mockClear();
        expect((await PrefsSyncStorage.load()).activeModelId).toBe(activeModelId);
        expect(local.set).not.toHaveBeenCalled();
        delete local.data[STORAGE_KEY_OPENROUTER];
        expect((await PrefsSyncStorage.load()).activeModelId).toBe(DEFAULT_DETECTION_MODEL_ID);
    });

    it('only resets and publishes when removing the selected slug', async () => {
        await PrefsSyncStorage.save({ ...await PrefsSyncStorage.load(), analysisMode: 'byok', theme: 'dark' });
        const other = 'vendor/other';
        await OpenRouterRuntimeMessages.handleAddCustomModel(other);
        await selectCustom();
        tabs.mockClear();
        ports.mockClear();
        restartRuns.mockClear();
        expect((await OpenRouterRuntimeMessages.handleRemoveCustomModel(other)).ok).toBe(true);
        expect(restartRuns).not.toHaveBeenCalled();
        expect((await PrefsSyncStorage.load()).activeModelId).toBe(activeModelId);
        expect((await OpenRouterStorage.load()).model).toBe(slug);
        expect(tabs).not.toHaveBeenCalled();
        expect(ports).not.toHaveBeenCalled();
        expect((await OpenRouterRuntimeMessages.handleRemoveCustomModel(slug)).ok).toBe(true);
        const next = await PrefsSyncStorage.load();
        expect(next).toMatchObject({ activeModelId: DEFAULT_DETECTION_MODEL_ID, analysisMode: 'byok', theme: 'dark' });
        expect((await OpenRouterStorage.load()).model).toBe(OPENROUTER_DEFAULT_MODEL_SLUG);
        expect(restartRuns).toHaveBeenCalledOnce();
        const [isOutdated] = restartRuns.mock.calls[0] as [(runProviderId: string | null) => boolean];
        expect(isOutdated('openrouter')).toBe(true);
        expect(isOutdated('openai')).toBe(false);
        expect(tabs).toHaveBeenCalledExactlyOnceWith(next);
        expect(ports).toHaveBeenCalledExactlyOnceWith(next);
    });
});
