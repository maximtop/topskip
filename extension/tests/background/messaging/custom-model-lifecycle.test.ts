import {

    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { ModelRuntimeMessages } from '@/background/messaging/model-runtime-messages';
import { OpenRouterAdapter } from '@/background/providers/openrouter-adapter';
import { OpenRouterStorage } from '@/background/storage/openrouter-storage';
import { PrefsSyncStorage } from '@/background/storage/prefs-sync';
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
vi.mock('@/background/messaging/promo-analysis', () => ({ PromoAnalysis: { abortForProviderChange: vi.fn() } }));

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
});
