import { MAX_TRANSCRIPT_CHARACTER_COUNT } from '@topskip/common/captions/canonical-transcript';
import {
    ChunkPlanner,
    type ChunkPlan,
    type TimedLine,
} from '@topskip/common/promo-chunk-planner';
import { REMOTE_MODEL_CHUNK_PLAN_OPTIONS } from '@topskip/common/promo-chunking-config';
import { PROMO_DETECTION_STATUS } from '@topskip/common/promo-types';
import {

    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

// ── Imports (after mocks) ──

import { PromoAnalysis } from '@/background/messaging/promo-analysis';
import { ProviderRuntimeMessages } from '@/background/messaging/provider-runtime-messages';
import { PROVIDER_AVAILABILITY } from '@/background/providers/llm-provider-adapter';
import { OpenAiAdapter } from '@/background/providers/openai-adapter';
import { OpenRouterAdapter } from '@/background/providers/openrouter-adapter';
import { DEBUG_LOG_EVENT } from '@/shared/debug-log-events';
import { PROMO_DETECTION_SOURCE, TOPSKIP_MESSAGE } from '@/shared/messages';

import type * as LogPromoAnalysisModule from '@/background/openrouter/log-promo-analysis';
import type {
    LlmProviderAdapter,
    AnalyzeTranscriptResult,
} from '@/background/providers/llm-provider-adapter';
import type { CaptionsFromContentPayload } from '@/shared/messages';
import type { Runtime } from 'webextension-polyfill';

// ── Hoisted mocks (must be defined before imports) ──

const browserMocks = vi.hoisted(() => ({
    runtimeOnMessage: vi.fn(),
    runtimeSendMessage: vi.fn(() => Promise.resolve()),
    permissionsContains: vi.fn(),
    storageLocalGet: vi.fn(),
    storageLocalSet: vi.fn(),
    tabsSendMessage: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/shared/browser', () => ({
    default: {
        runtime: {
            onMessage: { addListener: browserMocks.runtimeOnMessage },
            sendMessage: browserMocks.runtimeSendMessage,
        },
        permissions: { contains: browserMocks.permissionsContains },
        storage: {
            local: {
                get: browserMocks.storageLocalGet,
                set: browserMocks.storageLocalSet,
            },
        },
        tabs: {
            sendMessage: browserMocks.tabsSendMessage,
        },
    },
}));

// Typed so `mock.calls` stays `unknown[][]` (no-unsafe-return in helpers).
const debugLogMock = vi.hoisted(() => ({
    record: vi.fn<(...args: unknown[]) => void>(),
}));

vi.mock('@/background/debug-log/debug-log', () => ({
    DebugLog: debugLogMock,
}));

const logMocks = vi.hoisted(() => ({
    logBundle: vi.fn(),
    buildBundle: vi.fn().mockReturnValue('log bundle'),
}));

vi.mock(
    '@/background/openrouter/log-promo-analysis',
    async (importOriginal) => {
        const mod = await importOriginal<typeof LogPromoAnalysisModule>();
        return {
            ...mod,
            LogPromoAnalysis: { logAnalysisBundle: logMocks.logBundle },
            buildPromoAnalysisLogBundle: logMocks.buildBundle,
        };
    },
);

const prefsMocks = vi.hoisted(() => ({
    ready: vi.fn().mockResolvedValue(undefined),
    load: vi.fn().mockReturnValue({
        enabled: true,
        providerId: 'openrouter',
        analysisMode: 'byok',
    }),
    save: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/background/storage/prefs-sync', () => ({
    PrefsSyncStorage: prefsMocks,
}));

const prefsBroadcastMocks = vi.hoisted(() => ({
    sendUpdatedToAllTabs: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/background/messaging/broadcast-prefs-updated', () => ({
    PrefsBroadcast: prefsBroadcastMocks,
}));

const prefsPortHubMocks = vi.hoisted(() => ({
    broadcastPrefsUpdate: vi.fn(),
}));

vi.mock('@/background/messaging/prefs-port-hub', () => ({
    PrefsPortHub: prefsPortHubMocks,
}));

const detectionStoreMocks = vi.hoisted(() => ({
    set: vi.fn(),
}));

vi.mock('@/background/promo-detection-store', () => ({
    PromoDetectionStore: detectionStoreMocks,
}));

const registryMocks = vi.hoisted(() => ({
    get: vi.fn(),
}));

vi.mock('@/background/providers/default-registry', () => ({
    defaultRegistry: { get: registryMocks.get },
}));

const providerBoundaryMocks = vi.hoisted(() => ({
    openRouterLoad: vi.fn(),
    openAiLoad: vi.fn(),
    callOpenRouterChat: vi.fn(),
    callOpenAiResponse: vi.fn(),
}));

vi.mock('@/background/storage/openrouter-storage', () => ({
    OpenRouterStorage: { load: providerBoundaryMocks.openRouterLoad },
}));

vi.mock('@/background/storage/openai-storage', () => ({
    OpenAiStorage: { load: providerBoundaryMocks.openAiLoad },
}));

vi.mock('@/background/openrouter/openrouter-client', () => ({
    callOpenRouterChat: providerBoundaryMocks.callOpenRouterChat,
}));

vi.mock('@/background/openai/openai-client', () => ({
    callOpenAiResponse: providerBoundaryMocks.callOpenAiResponse,
}));

// ── Test fixtures ──

type Payload = Extract<CaptionsFromContentPayload, { ok: true }>;

const baseSender = (tabId = 42): Runtime.MessageSender => {
    return { tab: { id: tabId } } as Runtime.MessageSender;
};

const basePayload = (videoId = 'vid123'): Payload => {
    return {
        ok: true,
        videoId,
        languageCode: 'en',
        // Long enough that the few-second blocks below do not cover it all.
        segments: [{ text: 'Hello world', startSec: 0, durationSec: 30 }],
    };
};

const twoLinePayload = (videoId: string): Payload => {
    return {
        ...basePayload(videoId),
        segments: [
            { text: 'first line', startSec: 0, durationSec: 1 },
            { text: 'second line', startSec: 60, durationSec: 1 },
        ],
    };
};

type AnalyzeFnParams = Parameters<LlmProviderAdapter['analyzeTranscript']>[0];

type MockAnalyzeFn = (
    params: AnalyzeFnParams,
) => Promise<AnalyzeTranscriptResult>;

const makeAnalyzeTranscript = (): MockAnalyzeFn => {
    const fn = vi.fn().mockResolvedValue({
        ok: true,
        hasPromo: false,
        providerMeta: {
            id: 'openrouter',
            model: 'test-model',
        },
        rawAssistant: '{"hasPromo":false,"confidence":"high"}',
    });
    return fn;
};

function makeAdapter(
    overrides: Partial<Record<keyof LlmProviderAdapter, unknown>> = {},
) {
    return {
        id: 'openrouter',
        displayName: 'TestAdapter',
        availability: vi
            .fn()
            .mockResolvedValue(PROVIDER_AVAILABILITY.AVAILABLE),
        chunkPlanOptions: vi.fn().mockResolvedValue(REMOTE_MODEL_CHUNK_PLAN_OPTIONS),
        analyzeTranscript: makeAnalyzeTranscript(),
        ...overrides,
    } as LlmProviderAdapter;
}

function makePendingAnalyze(signalSpy: (signal?: AbortSignal) => void) {
    return vi.fn().mockImplementation(async (params: AnalyzeFnParams) => {
        signalSpy(params.signal);
        return new Promise<AnalyzeTranscriptResult>(() => {});
    }) as MockAnalyzeFn;
}

let mockAnalyze: MockAnalyzeFn;
let mockAdapter: LlmProviderAdapter;

function resetMocks(): void {
    mockAnalyze = makeAnalyzeTranscript();
    mockAdapter = makeAdapter({
        analyzeTranscript: mockAnalyze,
    });
}

describe('PromoAnalysis — adapter routing', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        debugLogMock.record.mockReset();
        browserMocks.tabsSendMessage.mockReset().mockResolvedValue(undefined);
        browserMocks.permissionsContains.mockReset().mockResolvedValue(true);
        detectionStoreMocks.set.mockReset().mockResolvedValue(undefined);
        resetMocks();
        registryMocks.get.mockReturnValue(mockAdapter);
        prefsMocks.ready.mockResolvedValue(undefined);
        prefsMocks.save.mockResolvedValue(undefined);
        providerBoundaryMocks.openRouterLoad.mockResolvedValue({
            apiKey: 'sk-openrouter',
            model: 'provider/model',
            customModels: [],
        });
        providerBoundaryMocks.openAiLoad.mockResolvedValue({
            apiKey: 'sk-openai',
            model: 'gpt-5.2',
        });
        const loadFn = prefsMocks.load;
        loadFn.mockReturnValue({
            enabled: true,
            providerId: 'openrouter',
            analysisMode: 'byok',
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('onCaptionsReady routes through adapter', () => {
        it('aborts prior analysis when new captions replace the same tab', async () => {
            const signals: AbortSignal[] = [];
            const analyze = makePendingAnalyze((signal) => {
                if (signal) {
                    signals.push(signal);
                }
            });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('firstVideo'),
            );
            await vi.waitFor(() => {
                expect(signals).toHaveLength(1);
            });

            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('secondVideo'),
            );
            await vi.waitFor(() => {
                expect(signals).toHaveLength(2);
            });

            expect(signals[0]?.aborted).toBe(true);
            expect(signals[1]?.aborted).toBe(false);

            PromoAnalysis.abortForTab(7);
            expect(signals[1]?.aborted).toBe(true);
        });

        it('rejects old same-video completion after a BYOK route is re-enabled', async () => {
            let resolveOld: (result: AnalyzeTranscriptResult) => void = () => {
                return undefined;
            };
            let resolveReplacement: (result: AnalyzeTranscriptResult) => void = () => {
                return undefined;
            };
            const oldResult = new Promise<AnalyzeTranscriptResult>(
                (resolve) => {
                    resolveOld = resolve;
                },
            );
            const replacementResult = new Promise<AnalyzeTranscriptResult>(
                (resolve) => {
                    resolveReplacement = resolve;
                },
            );
            const analyze = vi
                .fn<MockAnalyzeFn>()
                .mockImplementationOnce(() => oldResult)
                .mockImplementationOnce(() => replacementResult);
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('sameVideo'),
            );
            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(1);
            });

            PromoAnalysis.abortAll();
            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('sameVideo'),
            );
            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(2);
            });

            resolveOld({
                ok: true,
                hasPromo: true,
                blocks: [{ startSec: 0, endSec: 1 }],
                providerMeta: {
                    id: 'openrouter',
                    model: 'old-route',
                },
                rawAssistant: '{"hasPromo":true}',
            });
            await new Promise<void>((resolve) => {
                globalThis.setTimeout(resolve, 0);
            });
            expect(browserMocks.tabsSendMessage).not.toHaveBeenCalled();

            resolveReplacement({
                ok: true,
                hasPromo: true,
                blocks: [{ startSec: 0, endSec: 2 }],
                providerMeta: {
                    id: 'openrouter',
                    model: 'replacement-route',
                },
                rawAssistant: '{"hasPromo":true}',
            });
            await vi.waitFor(() => {
                expect(browserMocks.tabsSendMessage).toHaveBeenCalledOnce();
            });
            expect(browserMocks.tabsSendMessage).toHaveBeenCalledWith(
                7,
                expect.objectContaining({
                    videoId: 'sameVideo',
                    promoBlocks: [{ startSec: 0, endSec: 2 }],
                }),
            );
        });

        it('does not let an aborted prefs read reclaim a replacement run', async () => {
            let resolveOldPrefs: (prefs: unknown) => void = () => {
                return undefined;
            };
            let resolveReplacement: (result: AnalyzeTranscriptResult) => void = () => {
                return undefined;
            };
            const oldPrefs = new Promise<unknown>((resolve) => {
                resolveOldPrefs = resolve;
            });
            const replacementResult = new Promise<AnalyzeTranscriptResult>(
                (resolve) => {
                    resolveReplacement = resolve;
                },
            );
            prefsMocks.load
                .mockImplementationOnce(() => oldPrefs)
                .mockResolvedValue({
                    enabled: true,
                    providerId: 'openrouter',
                    analysisMode: 'byok',
                });
            const analyze = vi
                .fn<MockAnalyzeFn>()
                .mockImplementationOnce(() => replacementResult)
                .mockResolvedValue({
                    ok: true,
                    hasPromo: false,
                    providerMeta: {
                        id: 'openrouter',
                        model: 'stale-route',
                    },
                    rawAssistant: '{"hasPromo":false}',
                });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('sameVideo'),
            );
            await vi.waitFor(() => {
                expect(prefsMocks.load).toHaveBeenCalledTimes(1);
            });

            PromoAnalysis.abortAll();
            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('sameVideo'),
            );
            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledOnce();
            });

            resolveOldPrefs({
                enabled: true,
                providerId: 'openrouter',
                analysisMode: 'byok',
            });
            await new Promise<void>((resolve) => {
                globalThis.setTimeout(resolve, 0);
            });
            expect(analyze).toHaveBeenCalledOnce();

            resolveReplacement({
                ok: true,
                hasPromo: true,
                blocks: [{ startSec: 0, endSec: 2 }],
                providerMeta: {
                    id: 'openrouter',
                    model: 'replacement-route',
                },
                rawAssistant: '{"hasPromo":true}',
            });
            await vi.waitFor(() => {
                expect(browserMocks.tabsSendMessage).toHaveBeenCalledOnce();
            });
        });

        it('does not publish stale status after an aborted tab delivery settles', async () => {
            let resolveOldDelivery: () => void = () => {
                return undefined;
            };
            const oldDelivery = new Promise<void>((resolve) => {
                resolveOldDelivery = resolve;
            });
            const analyze = vi
                .fn<MockAnalyzeFn>()
                .mockResolvedValueOnce({
                    ok: true,
                    hasPromo: true,
                    blocks: [{ startSec: 0, endSec: 1 }],
                    providerMeta: {
                        id: 'openrouter',
                        model: 'old-route',
                    },
                    rawAssistant: '{"hasPromo":true}',
                })
                .mockResolvedValueOnce({
                    ok: true,
                    hasPromo: true,
                    blocks: [{ startSec: 0, endSec: 2 }],
                    providerMeta: {
                        id: 'openrouter',
                        model: 'replacement-route',
                    },
                    rawAssistant: '{"hasPromo":true}',
                });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );
            browserMocks.tabsSendMessage
                .mockImplementationOnce(() => oldDelivery)
                .mockResolvedValueOnce(undefined);

            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('sameVideo'),
            );
            await vi.waitFor(() => {
                expect(browserMocks.tabsSendMessage).toHaveBeenCalledOnce();
            });

            PromoAnalysis.abortAll();
            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('sameVideo'),
            );
            await vi.waitFor(() => {
                expect(browserMocks.tabsSendMessage).toHaveBeenCalledTimes(2);
            });
            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenCalledWith(
                    7,
                    expect.objectContaining({
                        status: PROMO_DETECTION_STATUS.Detected,
                        promoBlocks: [{ startSec: 0, endSec: 2 }],
                    }),
                );
            });

            resolveOldDelivery();
            await new Promise<void>((resolve) => {
                globalThis.setTimeout(resolve, 0);
            });
            expect(detectionStoreMocks.set).not.toHaveBeenCalledWith(
                7,
                expect.objectContaining({
                    status: PROMO_DETECTION_STATUS.Detected,
                    promoBlocks: [{ startSec: 0, endSec: 1 }],
                }),
            );
        });

        it('resolves adapter from registry and calls analyzeTranscript', () => {
            const adapter = makeAdapter({
                analyzeTranscript: mockAnalyze,
            });
            registryMocks.get.mockReturnValue(adapter);

            PromoAnalysis.onCaptionsReady(baseSender(), basePayload());

            return vi.waitFor(() => {
                expect(registryMocks.get).toHaveBeenCalledWith('openrouter');
                expect(mockAnalyze).toHaveBeenCalled();
            });
        });

        it(
            'calls analyzeTranscript exactly once when the merged transcript '
                + 'fits a single chunk',
            () => {
                registryMocks.get.mockReturnValue(mockAdapter);
                PromoAnalysis.onCaptionsReady(baseSender(), basePayload());

                return vi.waitFor(() => {
                    expect(mockAnalyze).toHaveBeenCalledTimes(1);
                });
            },
        );

        it('does not build transcript logs outside the dev build', async () => {
            registryMocks.get.mockReturnValue(mockAdapter);
            PromoAnalysis.onCaptionsReady(baseSender(), basePayload());

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenCalledWith(
                    42,
                    expect.objectContaining({ status: 'no_promo' }),
                );
            });

            expect(logMocks.buildBundle).not.toHaveBeenCalled();
            expect(logMocks.logBundle).not.toHaveBeenCalled();
        });

        it('routes to the provider from prefs on each run', () => {
            const chromeAnalyze = makeAnalyzeTranscript();
            const chromeAdapter = makeAdapter({
                id: 'chrome-prompt-api',
                displayName: 'Chrome built-in',
                analyzeTranscript: chromeAnalyze,
            });
            prefsMocks.load.mockReturnValue({
                enabled: true,
                providerId: 'chrome-prompt-api',
                analysisMode: 'byok',
            });
            registryMocks.get.mockReturnValue(chromeAdapter);

            PromoAnalysis.onCaptionsReady(
                baseSender(),
                basePayload('chromeVid'),
            );

            return vi.waitFor(() => {
                expect(registryMocks.get).toHaveBeenCalledWith(
                    'chrome-prompt-api',
                );
                expect(chromeAnalyze).toHaveBeenCalled();
            });
        });

        it('routes OpenAI active model through the OpenAI provider adapter', () => {
            const openAiAnalyze = makeAnalyzeTranscript();
            const openAiAdapter = makeAdapter({
                id: 'openai',
                displayName: 'OpenAI',
                analyzeTranscript: openAiAnalyze,
            });
            prefsMocks.load.mockReturnValue({
                enabled: true,
                providerId: 'openai',
                activeModelId: 'openai:gpt-5.2',
                analysisMode: 'byok',
            });
            registryMocks.get.mockReturnValue(openAiAdapter);

            PromoAnalysis.onCaptionsReady(
                baseSender(),
                basePayload('openAiVid'),
            );

            return vi.waitFor(() => {
                expect(registryMocks.get).toHaveBeenCalledWith('openai');
                expect(openAiAnalyze).toHaveBeenCalled();
            });
        });

        it('returns not_configured when registry.get returns undefined', () => {
            registryMocks.get.mockReturnValue(undefined);

            PromoAnalysis.onCaptionsReady(baseSender(), basePayload());

            return vi.waitFor(() => {
                expect(registryMocks.get).toHaveBeenCalledWith('openrouter');
                expect(mockAnalyze).not.toHaveBeenCalled();
                expect(detectionStoreMocks.set).toHaveBeenCalledWith(42, {
                    videoId: 'vid123',
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it('returns not_configured when adapter is unavailable', () => {
            const avail = vi
                .fn()
                .mockResolvedValue(PROVIDER_AVAILABILITY.UNAVAILABLE);
            const analyze = vi.fn();
            const adapter = makeAdapter({
                availability: avail,
                analyzeTranscript: analyze,
            });
            registryMocks.get.mockReturnValue(adapter);

            PromoAnalysis.onCaptionsReady(baseSender(), basePayload());

            return vi.waitFor(() => {
                expect(avail).toHaveBeenCalled();
                expect(analyze).not.toHaveBeenCalled();
                expect(detectionStoreMocks.set).toHaveBeenCalledWith(42, {
                    videoId: 'vid123',
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it.each([
            {
                providerId: 'openrouter',
                createAdapter: () => new OpenRouterAdapter(),
                providerClient: providerBoundaryMocks.callOpenRouterChat,
            },
            {
                providerId: 'openai',
                createAdapter: () => new OpenAiAdapter(),
                providerClient: providerBoundaryMocks.callOpenAiResponse,
            },
        ])(
            'publishes setup-required without a $providerId fetch or server fallback',
            async ({ providerId, createAdapter, providerClient }) => {
                prefsMocks.load.mockResolvedValue({
                    enabled: true,
                    providerId,
                    analysisMode: 'byok',
                });
                browserMocks.permissionsContains.mockResolvedValue(false);
                registryMocks.get.mockReturnValue(createAdapter());

                PromoAnalysis.onCaptionsReady(
                    baseSender(),
                    basePayload(`missing-${providerId}-access`),
                );

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenCalledWith(42, {
                        videoId: `missing-${providerId}-access`,
                        status: PROMO_DETECTION_STATUS.NotConfigured,
                        source: PROMO_DETECTION_SOURCE.LocalProvider,
                    });
                });
                expect(providerClient).not.toHaveBeenCalled();
                expect(browserMocks.tabsSendMessage).not.toHaveBeenCalled();
                expect(browserMocks.runtimeSendMessage).not.toHaveBeenCalled();
            },
        );

        it('stops all remaining chunks on a typed host-access failure', async () => {
            const analyze = vi.fn<MockAnalyzeFn>().mockResolvedValue({
                ok: false,
                failureCode: 'host_access_required',
                error: 'Provider host access is required',
            });
            registryMocks.get.mockReturnValue(
                makeAdapter({
                    chunkPlanOptions: vi.fn().mockResolvedValue({
                        ...REMOTE_MODEL_CHUNK_PLAN_OPTIONS,
                        budgetChars: 20,
                    }),
                    analyzeTranscript: analyze,
                }),
            );
            const payload: Payload = {
                ...basePayload('revoked-access'),
                segments: [
                    { text: 'segment alpha', startSec: 0, durationSec: 1 },
                    { text: 'segment beta', startSec: 60, durationSec: 1 },
                    { text: 'segment gamma', startSec: 120, durationSec: 1 },
                ],
            };

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenCalledWith(42, {
                    videoId: 'revoked-access',
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
            expect(analyze).toHaveBeenCalledOnce();
            expect(detectionStoreMocks.set).toHaveBeenCalledTimes(2);
            expect(detectionStoreMocks.set).not.toHaveBeenCalledWith(
                42,
                expect.objectContaining({
                    status: PROMO_DETECTION_STATUS.Error,
                    error: 'All transcript chunks failed',
                }),
            );
            expect(browserMocks.tabsSendMessage).not.toHaveBeenCalled();
            expect(browserMocks.runtimeSendMessage).not.toHaveBeenCalled();
        });

        it('stops split retries when access disappears before a retry fetch', async () => {
            const analyze = vi
                .fn<MockAnalyzeFn>()
                .mockResolvedValueOnce({
                    ok: false,
                    error: 'Transcript is too large',
                    tooLarge: true,
                })
                .mockResolvedValueOnce({
                    ok: false,
                    failureCode: 'host_access_required',
                    error: 'Provider host access is required',
                });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );
            const payload = twoLinePayload('revoked-split-access');

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenCalledWith(42, {
                    videoId: 'revoked-split-access',
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
            expect(analyze).toHaveBeenCalledTimes(2);
            expect(detectionStoreMocks.set).toHaveBeenCalledTimes(2);
            expect(detectionStoreMocks.set).not.toHaveBeenCalledWith(
                42,
                expect.objectContaining({
                    status: PROMO_DETECTION_STATUS.Error,
                    error: 'All transcript chunks failed',
                }),
            );
            expect(browserMocks.tabsSendMessage).not.toHaveBeenCalled();
            expect(browserMocks.runtimeSendMessage).not.toHaveBeenCalled();
        });

        it('re-checks persisted mode before resolving the provider', async () => {
            prefsMocks.load.mockResolvedValueOnce({
                enabled: true,
                providerId: 'openrouter',
                activeModelId: 'openrouter:test',
                analysisMode: 'server',
            });

            PromoAnalysis.onCaptionsReady(baseSender(), basePayload());

            await vi.waitFor(() => {
                expect(prefsMocks.load).toHaveBeenCalled();
            });
            expect(registryMocks.get).not.toHaveBeenCalled();
            expect(mockAnalyze).not.toHaveBeenCalled();
            expect(detectionStoreMocks.set).not.toHaveBeenCalled();
        });

        it('restarts an inflight analysis when the active provider changes', async () => {
            let capturedSignal: AbortSignal | undefined;
            const analyze = makePendingAnalyze((signal) => {
                capturedSignal = signal;
            });
            const adapter = makeAdapter({
                analyzeTranscript: analyze,
            });
            registryMocks.get.mockReturnValue(adapter);

            PromoAnalysis.onCaptionsReady(
                baseSender(7),
                basePayload('abortVid'),
            );

            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalled();
            });

            const result = await ProviderRuntimeMessages.handleSetActive(
                'chrome-prompt-api',
            );

            expect(result).toEqual({ ok: true });
            expect(capturedSignal?.aborted).toBe(true);
            expect(browserMocks.tabsSendMessage).toHaveBeenCalledExactlyOnceWith(
                7,
                { type: TOPSKIP_MESSAGE.RETRY_ANALYSIS },
            );
            expect(prefsMocks.save).toHaveBeenCalledWith({
                enabled: true,
                providerId: 'chrome-prompt-api',
                analysisMode: 'byok',
            });
            expect(prefsBroadcastMocks.sendUpdatedToAllTabs).toHaveBeenCalled();
            expect(prefsPortHubMocks.broadcastPrefsUpdate).toHaveBeenCalledWith(
                {
                    enabled: true,
                    providerId: 'chrome-prompt-api',
                    analysisMode: 'byok',
                },
            );
        });

        it('records byok-run-started, byok-chunk and byok-run-ended (metadata only)', async () => {
            registryMocks.get.mockReturnValue(mockAdapter);
            PromoAnalysis.onCaptionsReady(baseSender(), basePayload());

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenCalledWith(
                    42,
                    expect.objectContaining({ status: 'no_promo' }),
                );
            });

            const events = debugLogMock.record.mock.calls.map(
                (call) => call[0],
            );
            expect(events).toContain(DEBUG_LOG_EVENT.ByokRunStarted);
            expect(events).toContain(DEBUG_LOG_EVENT.ByokChunk);
            expect(events).toContain(DEBUG_LOG_EVENT.ByokRunEnded);
            // No chunk/assistant text anywhere in recorded fields.
            const flat = JSON.stringify(debugLogMock.record.mock.calls);
            expect(flat).not.toContain('Hello world');
        });

        it(
            'logs a stable code (not the raw error) on an unexpected '
                + 'analysis exception',
            async () => {
                const err = new Error(
                    'OpenRouter HTTP 500: secret provider body',
                );
                registryMocks.get.mockReturnValue(
                    makeAdapter({
                        analyzeTranscript: vi.fn().mockRejectedValue(err),
                    }),
                );
                const consoleError = vi
                    .spyOn(console, 'error')
                    .mockImplementation(() => {});

                PromoAnalysis.onCaptionsReady(
                    baseSender(),
                    basePayload('boom'),
                );
                await vi.waitFor(() => {
                    expect(consoleError).toHaveBeenCalled();
                });

                expect(consoleError).not.toHaveBeenCalledWith(
                    '[TopSkip] Promo analysis failed',
                    expect.stringContaining('secret provider body'),
                );
                consoleError.mockRestore();
            },
        );

        it('logs host-access-check when the provider grant is missing', async () => {
            registryMocks.get.mockReturnValue(
                makeAdapter({
                    chunkPlanOptions: vi.fn().mockResolvedValue({
                        ...REMOTE_MODEL_CHUNK_PLAN_OPTIONS,
                        budgetChars: 20,
                    }),
                    analyzeTranscript: vi.fn().mockResolvedValue({
                        ok: false,
                        failureCode: 'host_access_required',
                        error: 'Provider host access is required',
                    }),
                }),
            );
            PromoAnalysis.onCaptionsReady(baseSender(), basePayload('revoked'));
            await vi.waitFor(() => {
                expect(debugLogMock.record).toHaveBeenCalledWith(
                    DEBUG_LOG_EVENT.HostAccessCheck,
                    { provider: 'openrouter', outcome: 'host-access-required' },
                    { tab: 42, video: 'revoked' },
                );
            });
        });
    });

    describe('long transcripts', () => {
        const SEGMENT_STEP_SEC = 5;

        /**
         * Caption text is 99 characters, so 2,000 segments carry 198,000
         * characters over 2 h 47 min, which takes several remote-model
         * chunks.
         *
         * @param index Zero-based caption position.
         */
        const longSegmentText = (index: number): string => {
            return `caption ${String(index).padStart(5, '0')} ${'x'.repeat(85)}`;
        };

        const longPayload = (videoId: string, segmentCount = 2000): Payload => {
            return {
                ok: true,
                videoId,
                languageCode: 'en',
                segments: Array.from({ length: segmentCount }, (_, index) => ({
                    startSec: index * SEGMENT_STEP_SEC,
                    durationSec: SEGMENT_STEP_SEC,
                    text: longSegmentText(index),
                })),
            };
        };

        const timedLinesOf = (payload: Payload): TimedLine[] => {
            return payload.segments.map((segment) => ({
                sec: segment.startSec,
                line: `[${String(segment.startSec)}] ${segment.text}`,
            }));
        };

        const sharedPlanOf = (payload: Payload): ChunkPlan => {
            return ChunkPlanner.buildChunkPlan(
                timedLinesOf(payload),
                REMOTE_MODEL_CHUNK_PLAN_OPTIONS,
            );
        };

        /**
         * Caption time span a chunk's model call can see.
         *
         * @param transcript Chunk text passed to the adapter.
         */
        const chunkSpanOf = (
            transcript: string,
        ): { startSec: number; endSec: number } => {
            const seconds = transcript
                .split('\n')
                .map((line) => Number(line.slice(1, line.indexOf(']'))));
            return { startSec: seconds[0]!, endSec: seconds.at(-1)! };
        };

        /**
         * Fails one chunk with a server error and answers the others.
         *
         * @param failedText Chunk text whose call fails.
         * @param answer Model used for every other chunk.
         */
        const analyzeFailingChunk = (
            failedText: string,
            answer: MockAnalyzeFn,
        ): MockAnalyzeFn => {
            return vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                if (params.transcript === failedText) {
                    return Promise.resolve({
                        ok: false,
                        error: 'HTTP 500',
                        status: 500,
                        kind: 'http',
                    });
                }
                return answer(params);
            });
        };

        /**
         * Coverage figures of the run's `byok-run-ended` event.
         */
        const runEndedCoverage = (): { coverage: unknown; uncovered: unknown } => {
            const call = debugLogMock.record.mock.calls.find(
                ([event]) => event === DEBUG_LOG_EVENT.ByokRunEnded,
            );
            const { coverage, uncovered } = call![1] as Record<string, unknown>;
            return { coverage, uncovered };
        };

        /**
         * A model that reports the part of `promo` visible in its chunk, the
         * way a real model can only time what it was shown.
         *
         * @param promo Promo block on the full video timeline.
         * @param promo.startSec Promo start on the video timeline.
         * @param promo.endSec Promo end on the video timeline.
         */
        const analyzeSeeingPromo = (promo: {
            startSec: number;
            endSec: number;
        }): MockAnalyzeFn => {
            return vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                const span = chunkSpanOf(params.transcript);
                const providerMeta = {
                    id: 'openrouter' as const,
                    model: 'test-model',
                };
                const startSec = Math.max(promo.startSec, span.startSec);
                const endSec = Math.min(promo.endSec, span.endSec);
                if (startSec >= endSec) {
                    return Promise.resolve({
                        ok: true,
                        hasPromo: false,
                        providerMeta,
                        rawAssistant: '',
                    });
                }
                return Promise.resolve({
                    ok: true,
                    hasPromo: true,
                    blocks: [{ startSec, endSec }],
                    providerMeta,
                    rawAssistant: '',
                });
            });
        };

        it.each([
            {
                providerId: 'openrouter',
                createAdapter: () => new OpenRouterAdapter(),
                providerClient: providerBoundaryMocks.callOpenRouterChat,
                transcriptOf: (request: unknown): string => {
                    const { messages } = request as {
                        messages: { content: string }[];
                    };
                    return messages.at(-1)!.content;
                },
            },
            {
                providerId: 'openai',
                createAdapter: () => new OpenAiAdapter(),
                providerClient: providerBoundaryMocks.callOpenAiResponse,
                transcriptOf: (request: unknown): string => {
                    return (request as { input: string }).input;
                },
            },
        ])(
            'sends $providerId every caption of a transcript longer than 120,000 '
                + 'characters, in the chunks of the shared plan',
            async ({
                providerId,
                createAdapter,
                providerClient,
                transcriptOf,
            }) => {
                prefsMocks.load.mockResolvedValue({
                    enabled: true,
                    providerId,
                    analysisMode: 'byok',
                });
                providerClient.mockResolvedValue({
                    ok: true,
                    rawContent: '{"hasPromo":false,"confidence":"high"}',
                });
                registryMocks.get.mockReturnValue(createAdapter());
                const payload = longPayload('long-video');

                PromoAnalysis.onCaptionsReady(baseSender(), payload);

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(
                        42,
                        {
                            videoId: 'long-video',
                            status: PROMO_DETECTION_STATUS.NoPromo,
                            partialCoverage: false,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        },
                    );
                });
                const sentTranscripts = providerClient.mock.calls.map(
                    ([request]) => transcriptOf(request),
                );
                expect(sentTranscripts.length).toBeGreaterThan(1);
                expect(sentTranscripts).toEqual(
                    sharedPlanOf(payload).chunks.map((chunk) => chunk.text),
                );
                const sentLines = new Set(
                    sentTranscripts.flatMap((text) => text.split('\n')),
                );
                expect(sentLines).toEqual(
                    new Set(timedLinesOf(payload).map((row) => row.line)),
                );
            },
        );

        it.each([
            {
                title: 'reports a promo inside a chunk overlap once',
                videoId: 'overlap-promo',
                // Both neighbouring chunks see the whole block.
                promoOf: ({ chunks }: ChunkPlan) => ({
                    startSec: chunks[1]!.startSec + 30,
                    endSec: chunks[0]!.endSec - 30,
                }),
            },
            {
                title: 'stitches a promo longer than the overlap across a chunk boundary',
                videoId: 'boundary-promo',
                // Neither chunk sees the whole block: the first one loses its
                // end, the second one its start.
                promoOf: ({ chunks }: ChunkPlan) => ({
                    startSec: chunks[0]!.endSec - 400,
                    endSec: chunks[0]!.endSec + 300,
                }),
            },
        ])('$title', async ({ videoId, promoOf }) => {
            const payload = longPayload(videoId);
            const plan = sharedPlanOf(payload);
            const promo = promoOf(plan);
            const analyze = analyzeSeeingPromo(promo);
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(plan.chunks.length);
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId,
                    status: PROMO_DETECTION_STATUS.Detected,
                    promoBlocks: [promo],
                    partialCoverage: false,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it('keeps the other chunks and reports partial coverage when one chunk fails', async () => {
            const payload = longPayload('one-chunk-fails');
            const { chunks } = sharedPlanOf(payload);
            const failedChunk = chunks[1]!;
            const promo = { startSec: 100, endSec: 160 };
            const seeingPromo = analyzeSeeingPromo(promo);
            const analyze = analyzeFailingChunk(failedChunk.text, seeingPromo);
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'one-chunk-fails',
                    status: PROMO_DETECTION_STATUS.Detected,
                    promoBlocks: [promo],
                    partialCoverage: true,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
            expect(analyze).toHaveBeenCalledTimes(chunks.length);
            expect(runEndedCoverage()).toEqual({ coverage: 1, uncovered: 1 });
        });

        it('reports partial coverage when a failed chunk leaves no promo found', async () => {
            const payload = longPayload('failed-chunk-no-promo');
            const failedChunk = sharedPlanOf(payload).chunks[1]!;
            const noPromo = makeAnalyzeTranscript();
            const analyze = analyzeFailingChunk(failedChunk.text, noPromo);
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'failed-chunk-no-promo',
                    status: PROMO_DETECTION_STATUS.NoPromo,
                    partialCoverage: true,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it('drops a block a middle chunk times outside its own captions', async () => {
            const payload = longPayload('stray-block');
            const { chunks } = sharedPlanOf(payload);
            const middleChunk = chunks[1]!;
            const noPromo = makeAnalyzeTranscript();
            const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                if (params.transcript !== middleChunk.text) {
                    return noPromo(params);
                }
                // The first chunk covers these seconds and saw no promo there.
                return Promise.resolve({
                    ok: true,
                    hasPromo: true,
                    blocks: [{ startSec: 10, endSec: 40 }],
                    providerMeta: { id: 'openrouter', model: 'test-model' },
                    rawAssistant: '',
                });
            });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(chunks.length);
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'stray-block',
                    status: PROMO_DETECTION_STATUS.NoPromo,
                    partialCoverage: false,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it('keeps blocks around the captions but none past their end', async () => {
            // Captions cover 20–81 s of a video that starts with a sponsor
            // card, which no neighbouring chunk could report. Past 81 s the
            // model saw nothing, so those times are invented.
            providerBoundaryMocks.callOpenRouterChat.mockResolvedValue({
                ok: true,
                rawContent: JSON.stringify({
                    hasPromo: true,
                    promoBlocks: [
                        { startSec: 0, endSec: 45 },
                        { startSec: 70, endSec: 120 },
                        { startSec: 95, endSec: 120 },
                    ],
                }),
            });
            registryMocks.get.mockReturnValue(new OpenRouterAdapter());
            const payload: Payload = {
                ...basePayload('outer-edges'),
                segments: [
                    { text: 'first line', startSec: 20, durationSec: 1 },
                    { text: 'last line', startSec: 80, durationSec: 1 },
                ],
            };

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'outer-edges',
                    status: PROMO_DETECTION_STATUS.Detected,
                    promoBlocks: [
                        { startSec: 0, endSec: 45 },
                        { startSec: 70, endSec: 81 },
                    ],
                    partialCoverage: false,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it('drops a block a non-final chunk times after its own captions', async () => {
            const payload = longPayload('later-stray-block');
            const { chunks } = sharedPlanOf(payload);
            const firstChunk = chunks[0]!;
            const noPromo = makeAnalyzeTranscript();
            const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                if (params.transcript !== firstChunk.text) {
                    return noPromo(params);
                }
                return Promise.resolve({
                    ok: true,
                    hasPromo: true,
                    blocks: [{
                        startSec: firstChunk.endSec + 100,
                        endSec: firstChunk.endSec + 130,
                    }],
                    providerMeta: { id: 'openrouter', model: 'test-model' },
                    rawAssistant: '',
                });
            });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(chunks.length);
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'later-stray-block',
                    status: PROMO_DETECTION_STATUS.NoPromo,
                    partialCoverage: false,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it('drops a block timed past the last caption the limit kept', async () => {
            const payload = longPayload('over-limit-stray', 5200);
            const noPromo = makeAnalyzeTranscript();
            // 5,050 captions fit the limit, so the last one sent is at 25,245 s.
            const lastKeptSec = 25_245;
            const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                if (chunkSpanOf(params.transcript).endSec !== lastKeptSec) {
                    return noPromo(params);
                }
                return Promise.resolve({
                    ok: true,
                    hasPromo: true,
                    blocks: [{ startSec: 25_500, endSec: 25_560 }],
                    providerMeta: { id: 'openrouter', model: 'test-model' },
                    rawAssistant: '',
                });
            });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'over-limit-stray',
                    status: PROMO_DETECTION_STATUS.NoPromo,
                    partialCoverage: true,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
        });

        it('stays analyzing while later chunks are still pending', async () => {
            const payload = longPayload('still-running');
            const promo = { startSec: 100, endSec: 160 };
            const seeingPromo = analyzeSeeingPromo(promo);
            const firstText = sharedPlanOf(payload).chunks[0]!.text;
            const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                return params.transcript === firstText
                    ? seeingPromo(params)
                    : new Promise<AnalyzeTranscriptResult>(() => {});
            });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(2);
            });
            expect(browserMocks.tabsSendMessage).toHaveBeenCalledWith(
                42,
                expect.objectContaining({ promoBlocks: [promo] }),
            );
            expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                videoId: 'still-running',
                status: PROMO_DETECTION_STATUS.Analyzing,
                source: PROMO_DETECTION_SOURCE.LocalProvider,
            });
            PromoAnalysis.abortForTab(42);
        });

        it('makes no further calls once the tab leaves the video', async () => {
            const payload = longPayload('left-video');
            let answer: () => void = () => {};
            const noPromo = makeAnalyzeTranscript();
            const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                return new Promise<AnalyzeTranscriptResult>((resolve) => {
                    answer = () => {
                        resolve(noPromo(params));
                    };
                });
            });
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);
            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(1);
            });

            // A late message about an earlier video leaves this run alone.
            PromoAnalysis.abortForTabVideo(42, 'earlier-video');
            answer();
            await vi.waitFor(() => {
                expect(analyze).toHaveBeenCalledTimes(2);
            });

            PromoAnalysis.abortForTabVideo(42, 'left-video');
            answer();
            await new Promise((resolve) => {
                setTimeout(resolve, 0);
            });
            expect(analyze).toHaveBeenCalledTimes(2);
        });

        describe('when the provider rejects the account', () => {
            const answer = {
                ok: true,
                rawContent: JSON.stringify({
                    hasPromo: true,
                    promoBlocks: [{ startSec: 100, endSec: 160 }],
                }),
            };

            it.each([
                {
                    providerId: 'openrouter',
                    status: 401,
                    createAdapter: () => new OpenRouterAdapter(),
                    providerClient: providerBoundaryMocks.callOpenRouterChat,
                },
                {
                    providerId: 'openrouter',
                    status: 402,
                    createAdapter: () => new OpenRouterAdapter(),
                    providerClient: providerBoundaryMocks.callOpenRouterChat,
                },
                {
                    providerId: 'openai',
                    status: 401,
                    createAdapter: () => new OpenAiAdapter(),
                    providerClient: providerBoundaryMocks.callOpenAiResponse,
                },
            ])(
                'stops $providerId after a $status and keeps the found promo',
                async ({
                    providerId,
                    status,
                    createAdapter,
                    providerClient,
                }) => {
                    prefsMocks.load.mockResolvedValue({
                        enabled: true,
                        providerId,
                        analysisMode: 'byok',
                    });
                    providerClient
                        .mockResolvedValueOnce(answer)
                        .mockResolvedValue({
                            ok: false,
                            error: `HTTP ${String(status)}`,
                            status,
                            kind: 'http',
                        });
                    registryMocks.get.mockReturnValue(createAdapter());

                    PromoAnalysis.onCaptionsReady(baseSender(), longPayload('rejected'));

                    await vi.waitFor(() => {
                        expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                            videoId: 'rejected',
                            status: PROMO_DETECTION_STATUS.Detected,
                            promoBlocks: [{ startSec: 100, endSec: 160 }],
                            partialCoverage: true,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        });
                    });
                    expect(providerClient).toHaveBeenCalledTimes(2);
                },
            );

            it('does not send the second retry half', async () => {
                providerBoundaryMocks.callOpenRouterChat
                    .mockResolvedValueOnce({
                        ok: false,
                        error: 'HTTP 400: maximum context length exceeded',
                        status: 400,
                        kind: 'http',
                    })
                    .mockResolvedValue({
                        ok: false,
                        error: 'HTTP 401',
                        status: 401,
                        kind: 'http',
                    });
                registryMocks.get.mockReturnValue(new OpenRouterAdapter());
                const payload = twoLinePayload('rejected-half');

                PromoAnalysis.onCaptionsReady(baseSender(), payload);

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                        videoId: 'rejected-half',
                        status: PROMO_DETECTION_STATUS.Error,
                        error: 'All transcript chunks failed',
                        partialCoverage: true,
                        source: PROMO_DETECTION_SOURCE.LocalProvider,
                    });
                });
                expect(providerBoundaryMocks.callOpenRouterChat).toHaveBeenCalledTimes(2);
            });
        });

        describe('when the model times blocks the captions cannot support', () => {
            const captioned = (videoId: string): Payload => {
                return {
                    ...basePayload(videoId),
                    segments: [
                        { text: 'first line', startSec: 20, durationSec: 1 },
                        { text: 'last line', startSec: 80, durationSec: 1 },
                    ],
                };
            };

            const answerWith = (promoBlocks: unknown[]): void => {
                providerBoundaryMocks.callOpenRouterChat.mockResolvedValue({
                    ok: true,
                    rawContent: JSON.stringify({ hasPromo: true, promoBlocks }),
                });
                registryMocks.get.mockReturnValue(new OpenRouterAdapter());
            };

            it('ends a block without an end at the last caption', async () => {
                answerWith([{ startSec: 70 }]);

                PromoAnalysis.onCaptionsReady(baseSender(), captioned('open-end'));

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                        videoId: 'open-end',
                        status: PROMO_DETECTION_STATUS.Detected,
                        promoBlocks: [{ startSec: 70, endSec: 81 }],
                        partialCoverage: false,
                        source: PROMO_DETECTION_SOURCE.LocalProvider,
                    });
                });
            });

            it.each([
                { title: 'one block', promoBlocks: [{ startSec: 10, endSec: 120 }] },
                {
                    title: 'blocks that merge into one',
                    promoBlocks: [
                        { startSec: 20, endSec: 50 },
                        { startSec: 52, endSec: 81 },
                    ],
                },
            ])(
                'reports an error instead of skipping the whole video for $title',
                async ({ promoBlocks }) => {
                    answerWith(promoBlocks);

                    PromoAnalysis.onCaptionsReady(baseSender(), captioned('all-promo'));

                    await vi.waitFor(() => {
                        expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                            videoId: 'all-promo',
                            status: PROMO_DETECTION_STATUS.Error,
                            error: 'The model returned only unsafe promo blocks',
                            partialCoverage: false,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        });
                    });
                    expect(browserMocks.tabsSendMessage).toHaveBeenLastCalledWith(
                        42,
                        expect.objectContaining({ promoBlocks: [] }),
                    );
                },
            );

            it('never sends a whole-video block and keeps later good ones', async () => {
                const payload = longPayload('one-bad-chunk');
                const { chunks } = sharedPlanOf(payload);
                const good = {
                    startSec: chunks[1]!.startSec + 400,
                    endSec: chunks[1]!.startSec + 460,
                };
                const seeingGood = analyzeSeeingPromo(good);
                const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                    if (params.transcript !== chunks[0]!.text) {
                        return seeingGood(params);
                    }
                    return Promise.resolve({
                        ok: true,
                        hasPromo: true,
                        blocks: [{ startSec: 0, endSec: 100_000 }],
                        providerMeta: { id: 'openrouter', model: 'test-model' },
                        rawAssistant: '',
                    });
                });
                registryMocks.get.mockReturnValue(
                    makeAdapter({ analyzeTranscript: analyze }),
                );

                PromoAnalysis.onCaptionsReady(baseSender(), payload);

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                        videoId: 'one-bad-chunk',
                        status: PROMO_DETECTION_STATUS.Detected,
                        promoBlocks: [good],
                        partialCoverage: false,
                        source: PROMO_DETECTION_SOURCE.LocalProvider,
                    });
                });
                const delivered = vi.mocked(browserMocks.tabsSendMessage).mock.calls.map(
                    (call) => (call as unknown[])[1] as { promoBlocks: unknown[] },
                );
                expect(delivered[0]!.promoBlocks).toEqual([]);
                expect(delivered.at(-1)!.promoBlocks).toEqual([good]);
            });
        });

        it('keeps the other chunks when a single line is too large to split', async () => {
            const tooLargeLine = 'x'.repeat(30);
            const analyze = vi.fn<MockAnalyzeFn>()
                .mockResolvedValueOnce({
                    ok: false,
                    error: 'HTTP 400: maximum context length exceeded',
                    tooLarge: true,
                    status: 400,
                    kind: 'http',
                })
                .mockResolvedValueOnce({
                    ok: true,
                    hasPromo: true,
                    blocks: [{ startSec: 60, endSec: 90 }],
                    providerMeta: { id: 'openrouter', model: 'test-model' },
                    rawAssistant: '',
                });
            registryMocks.get.mockReturnValue(
                makeAdapter({
                    chunkPlanOptions: vi.fn().mockResolvedValue({
                        ...REMOTE_MODEL_CHUNK_PLAN_OPTIONS,
                        budgetChars: 20,
                    }),
                    analyzeTranscript: analyze,
                }),
            );
            const payload: Payload = {
                ...basePayload('long-line'),
                segments: [
                    { text: tooLargeLine, startSec: 0, durationSec: 1 },
                    { text: 'second', startSec: 60, durationSec: 60 },
                ],
            };

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'long-line',
                    status: PROMO_DETECTION_STATUS.Detected,
                    promoBlocks: [{ startSec: 60, endSec: 90 }],
                    partialCoverage: true,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
            expect(analyze).toHaveBeenCalledTimes(2);
        });

        it('reports not configured when the provider has no transcript budget', async () => {
            const analyze = makeAnalyzeTranscript();
            registryMocks.get.mockReturnValue(
                makeAdapter({
                    chunkPlanOptions: vi.fn().mockResolvedValue({
                        ...REMOTE_MODEL_CHUNK_PLAN_OPTIONS,
                        budgetChars: 0,
                    }),
                    analyzeTranscript: analyze,
                }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), basePayload('no-budget'));

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'no-budget',
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                    error: 'LLM provider has no transcript budget',
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
            expect(analyze).not.toHaveBeenCalled();
        });

        describe('when the chunk cap leaves captions unplanned', () => {
            const cappedPayload = (videoId: string): Payload => {
                return {
                    ...basePayload(videoId),
                    segments: [
                        { text: 'segment alpha', startSec: 0, durationSec: 1 },
                        { text: 'segment beta', startSec: 60, durationSec: 1 },
                        { text: 'segment gamma', startSec: 120, durationSec: 1 },
                    ],
                };
            };

            // One caption fits the budget, so three captions need three calls.
            const cappedPlanOptions = {
                ...REMOTE_MODEL_CHUNK_PLAN_OPTIONS,
                budgetChars: 20,
                maxChunks: 2,
            };

            it('reports partial coverage', async () => {
                const analyze = makeAnalyzeTranscript();
                registryMocks.get.mockReturnValue(
                    makeAdapter({
                        chunkPlanOptions: vi
                            .fn()
                            .mockResolvedValue(cappedPlanOptions),
                        analyzeTranscript: analyze,
                    }),
                );

                PromoAnalysis.onCaptionsReady(
                    baseSender(),
                    cappedPayload('chunk-cap'),
                );

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(
                        42,
                        {
                            videoId: 'chunk-cap',
                            status: PROMO_DETECTION_STATUS.NoPromo,
                            partialCoverage: true,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        },
                    );
                });
                expect(analyze).toHaveBeenCalledTimes(2);
                const { coverage, uncovered } = runEndedCoverage();
                expect(uncovered).toBe(1);
                expect(coverage).toBeGreaterThan(0);
                expect(coverage).toBeLessThan(1);
            });

            it('drops a block the last planned chunk times in the unplanned tail', async () => {
                const analyze = vi.fn<MockAnalyzeFn>().mockResolvedValue({
                    ok: true,
                    hasPromo: true,
                    blocks: [{ startSec: 110, endSec: 150 }],
                    providerMeta: { id: 'openrouter', model: 'test-model' },
                    rawAssistant: '',
                });
                registryMocks.get.mockReturnValue(
                    makeAdapter({
                        chunkPlanOptions: vi
                            .fn()
                            .mockResolvedValue(cappedPlanOptions),
                        analyzeTranscript: analyze,
                    }),
                );

                PromoAnalysis.onCaptionsReady(
                    baseSender(),
                    cappedPayload('chunk-cap-tail'),
                );

                await vi.waitFor(() => {
                    expect(analyze).toHaveBeenCalledTimes(2);
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(
                        42,
                        {
                            videoId: 'chunk-cap-tail',
                            status: PROMO_DETECTION_STATUS.NoPromo,
                            partialCoverage: true,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        },
                    );
                });
            });
        });

        describe('when a provider rejects chunks as too large', () => {
            const tooLarge: AnalyzeTranscriptResult = {
                ok: false,
                error: 'HTTP 400: maximum context length exceeded',
                tooLarge: true,
                status: 400,
                kind: 'http',
            };

            it('reports a promo across the split as one block', async () => {
                // 60 captions, one every 5 s: the halves meet at 150 s.
                const payload = longPayload('split-promo', 60);
                const promo = { startSec: 100, endSec: 200 };
                const analyze = analyzeSeeingPromo(promo);
                vi.mocked(analyze).mockResolvedValueOnce(tooLarge);
                registryMocks.get.mockReturnValue(
                    makeAdapter({ analyzeTranscript: analyze }),
                );

                PromoAnalysis.onCaptionsReady(baseSender(), payload);

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                        videoId: 'split-promo',
                        status: PROMO_DETECTION_STATUS.Detected,
                        promoBlocks: [promo],
                        partialCoverage: false,
                        source: PROMO_DETECTION_SOURCE.LocalProvider,
                    });
                });
                expect(analyze).toHaveBeenCalledTimes(3);
            });

            it.each([
                { half: 'first', call: 1, startSec: 60 },
                { half: 'second', call: 2, startSec: 0 },
            ])(
                'drops a block the $half half times in the other half',
                async ({ call, startSec }) => {
                    const noPromo = makeAnalyzeTranscript();
                    let calls = -1;
                    const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                        calls += 1;
                        if (calls === 0) {
                            return Promise.resolve(tooLarge);
                        }
                        if (calls !== call) {
                            return noPromo(params);
                        }
                        return Promise.resolve({
                            ok: true,
                            hasPromo: true,
                            blocks: [{ startSec }],
                            providerMeta: { id: 'openrouter', model: 'test-model' },
                            rawAssistant: '',
                        });
                    });
                    registryMocks.get.mockReturnValue(
                        makeAdapter({ analyzeTranscript: analyze }),
                    );
                    const payload = twoLinePayload('stray-half');

                    PromoAnalysis.onCaptionsReady(baseSender(), payload);

                    await vi.waitFor(() => {
                        expect(analyze).toHaveBeenCalledTimes(3);
                        expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                            videoId: 'stray-half',
                            status: PROMO_DETECTION_STATUS.NoPromo,
                            partialCoverage: false,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        });
                    });
                },
            );

            it('keeps a promo from one half when the other half fails', async () => {
                const promo = { startSec: 0, endSec: 30 };
                const analyze = vi
                    .fn<MockAnalyzeFn>()
                    .mockResolvedValueOnce(tooLarge)
                    .mockResolvedValueOnce({
                        ok: true,
                        hasPromo: true,
                        blocks: [promo],
                        providerMeta: { id: 'openrouter', model: 'test-model' },
                        rawAssistant: '',
                    })
                    .mockResolvedValueOnce({
                        ok: false,
                        error: 'HTTP 500',
                        status: 500,
                        kind: 'http',
                    });
                registryMocks.get.mockReturnValue(
                    makeAdapter({ analyzeTranscript: analyze }),
                );
                const payload = twoLinePayload('half-fails');

                PromoAnalysis.onCaptionsReady(baseSender(), payload);

                await vi.waitFor(() => {
                    expect(analyze).toHaveBeenCalledTimes(3);
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(
                        42,
                        {
                            videoId: 'half-fails',
                            status: PROMO_DETECTION_STATUS.Detected,
                            promoBlocks: [promo],
                            partialCoverage: true,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        },
                    );
                });
                expect(runEndedCoverage()).toEqual({ coverage: 1, uncovered: 1 });
            });

            it('keeps the found promo when later chunks fail in both halves', async () => {
                const payload = longPayload('later-chunks-fail');
                const { chunks } = sharedPlanOf(payload);
                const answeredChunks = new Set(
                    chunks.slice(0, 2).map((chunk) => chunk.text),
                );
                const promo = { startSec: 100, endSec: 160 };
                const seeingPromo = analyzeSeeingPromo(promo);
                // Every remaining chunk fails three times: whole, then each
                // half. That is more failures than there are chunks.
                const analyze = vi.fn<MockAnalyzeFn>().mockImplementation((params) => {
                    return answeredChunks.has(params.transcript)
                        ? seeingPromo(params)
                        : Promise.resolve(tooLarge);
                });
                registryMocks.get.mockReturnValue(
                    makeAdapter({ analyzeTranscript: analyze }),
                );

                PromoAnalysis.onCaptionsReady(baseSender(), payload);

                const failedChunks = chunks.length - answeredChunks.size;
                await vi.waitFor(() => {
                    expect(analyze).toHaveBeenCalledTimes(
                        answeredChunks.size + failedChunks * 3,
                    );
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(
                        42,
                        {
                            videoId: 'later-chunks-fail',
                            status: PROMO_DETECTION_STATUS.Detected,
                            promoBlocks: [promo],
                            partialCoverage: true,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        },
                    );
                });
                expect(failedChunks).toBeGreaterThanOrEqual(2);
            });

            it('reports an error when no call succeeds', async () => {
                registryMocks.get.mockReturnValue(
                    makeAdapter({
                        analyzeTranscript: vi
                            .fn<MockAnalyzeFn>()
                            .mockResolvedValue(tooLarge),
                    }),
                );
                const payload = twoLinePayload('all-fail');

                PromoAnalysis.onCaptionsReady(baseSender(), payload);

                await vi.waitFor(() => {
                    expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(
                        42,
                        {
                            videoId: 'all-fail',
                            status: PROMO_DETECTION_STATUS.Error,
                            error: 'All transcript chunks failed',
                            partialCoverage: true,
                            source: PROMO_DETECTION_SOURCE.LocalProvider,
                        },
                    );
                });
            });
        });

        it('cuts a transcript over the shared limit and reports partial coverage', async () => {
            // 5,200 captions carry 514,800 characters of text.
            const payload = longPayload('over-limit', 5200);
            const keptCaptions = Math.floor(
                MAX_TRANSCRIPT_CHARACTER_COUNT / longSegmentText(0).length,
            );
            const analyze = makeAnalyzeTranscript();
            registryMocks.get.mockReturnValue(
                makeAdapter({ analyzeTranscript: analyze }),
            );

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'over-limit',
                    status: PROMO_DETECTION_STATUS.NoPromo,
                    partialCoverage: true,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
            const lastSentSec = Math.max(
                ...vi.mocked(analyze).mock.calls.map(
                    ([params]) => chunkSpanOf(params.transcript).endSec,
                ),
            );
            expect(lastSentSec).toBe((keptCaptions - 1) * SEGMENT_STEP_SEC);
            expect(runEndedCoverage()).toEqual({
                coverage: keptCaptions / 5200,
                uncovered: 1,
            });
        });

        it('retries a chunk in two halves when the provider rejects it as too large', async () => {
            providerBoundaryMocks.callOpenRouterChat
                .mockResolvedValueOnce({
                    ok: false,
                    error: 'HTTP 400: maximum context length exceeded',
                    status: 400,
                    kind: 'http',
                })
                .mockResolvedValue({
                    ok: true,
                    rawContent: '{"hasPromo":false,"confidence":"high"}',
                });
            registryMocks.get.mockReturnValue(new OpenRouterAdapter());
            const payload = twoLinePayload('too-large');

            PromoAnalysis.onCaptionsReady(baseSender(), payload);

            await vi.waitFor(() => {
                expect(detectionStoreMocks.set).toHaveBeenLastCalledWith(42, {
                    videoId: 'too-large',
                    status: PROMO_DETECTION_STATUS.NoPromo,
                    partialCoverage: false,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                });
            });
            const sentTranscripts = providerBoundaryMocks.callOpenRouterChat.mock.calls.map(
                ([request]) => (
                    request as { messages: { content: string }[] }
                ).messages.at(-1)!.content,
            );
            expect(sentTranscripts).toEqual([
                '[0] first line\n[60] second line',
                '[0] first line',
                '[60] second line',
            ]);
        });
    });
});
