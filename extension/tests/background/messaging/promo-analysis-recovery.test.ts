/**
 * @file Verifies what a restarted service worker does with the detection
 * states its predecessor left behind.
 */

import { PROMO_DETECTION_STATUS } from '@topskip/common/promo-types';
import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { PromoAnalysis } from '@/background/messaging/promo-analysis';
import { PromoDetectionStore } from '@/background/promo-detection-store';
import { PROMO_DETECTION_SOURCE, SERVER_ANALYSIS_PHASE } from '@/shared/messages';

import { createMemoryStorageArea } from '../../helpers/memory-storage-area';

const session = createMemoryStorageArea();

vi.mock('@/shared/browser', () => ({
    default: {
        storage: {
            get session() {
                return session;
            },
        },
    },
}));
vi.mock('@/background/debug-log/debug-log', () => ({ DebugLog: { record: vi.fn() } }));
vi.mock('@/background/messaging/broadcast-promo-detection-updated', () => ({
    PromoDetectionBroadcast: { notify: vi.fn() },
}));
// A run that stays at its first step is one this worker has just started.
vi.mock('@/background/storage/prefs-sync', () => ({
    PrefsSyncStorage: {
        ready: (): Promise<void> => {
            return new Promise(() => {});
        },
    },
}));

describe('PromoAnalysis after a worker restart', () => {
    it('fails only the own-key runs that no run owns', async () => {
        const analyzing = {
            status: PROMO_DETECTION_STATUS.Analyzing,
            source: PROMO_DETECTION_SOURCE.LocalProvider,
        };
        const server = {
            videoId: 'server',
            status: PROMO_DETECTION_STATUS.Analyzing,
            source: PROMO_DETECTION_SOURCE.Server,
            sessionId: '00000000-0000-4000-8000-000000000000',
            serverAnalysisPhase: SERVER_ANALYSIS_PHASE.ServerAnalysis,
        };
        const finished = {
            videoId: 'finished',
            status: PROMO_DETECTION_STATUS.NoPromo,
            source: PROMO_DETECTION_SOURCE.LocalProvider,
        };
        session.data.topskipPromoDetectionStore = {
            tabState: [
                [1, { ...analyzing, videoId: 'interrupted' }],
                [2, server],
                [3, finished],
                [4, { ...analyzing, videoId: 'restarted' }],
            ],
            activeServerSession: [[2, server.sessionId]],
            retiredServerSessions: [],
        };
        PromoAnalysis.onCaptionsReady(
            { tab: { id: 4 } } as Parameters<typeof PromoAnalysis.onCaptionsReady>[0],
            {
                ok: true,
                videoId: 'restarted',
                languageCode: 'en',
                segments: [],
            },
        );

        await PromoAnalysis.failInterruptedRuns();

        expect(PromoDetectionStore.entries()).toEqual([
            [1, {
                videoId: 'interrupted',
                status: PROMO_DETECTION_STATUS.Error,
                error: 'Analysis was interrupted',
                source: PROMO_DETECTION_SOURCE.LocalProvider,
            }],
            [2, server],
            [3, finished],
            [4, { ...analyzing, videoId: 'restarted' }],
        ]);
    });
});
