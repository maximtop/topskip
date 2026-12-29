import {
    SERVER_ANALYSIS_ALGORITHM_VERSION,
    SERVER_ANALYSIS_ERROR_CODE,
} from '@topskip/common/server-analysis-contract';
import * as v from 'valibot';
import {

    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { LocalPromoAnalysisFixtureAdapter } from '@topskip/backend/analysis/local-analysis-fixtures';
import {
    BACKEND_ANALYSIS_FAILURE_REASON,
    analysisRunArtifactSchema,
} from '@topskip/backend/analysis/promo-analysis-types';
import { BackendPromoAnalysisWorker } from '@topskip/backend/analysis/promo-analysis-worker';
import { normalizeBackendPromoBlocks } from '@topskip/backend/analysis/promo-block-normalization';
import { parseBackendPromoResponse } from '@topskip/backend/analysis/promo-response-parser';
import { LOCAL_TRANSCRIPT_FIXTURE_VIDEO_IDS } from '@topskip/backend/extraction/local-transcript-fixtures';
import {
    transcriptArtifactSchema,
    type TranscriptArtifact,
} from '@topskip/backend/extraction/subtitle-extraction-types';

function makeTranscriptArtifact(input: {
    videoId: string;
}): TranscriptArtifact {
    return v.parse(transcriptArtifactSchema, {
        artifactId: [
            'transcript',
            input.videoId,
            SERVER_ANALYSIS_ALGORITHM_VERSION,
            'local_transcript_fixture',
        ].join('-'),
        videoId: input.videoId,
        algorithmVersion: SERVER_ANALYSIS_ALGORITHM_VERSION,
        strategy: 'local_transcript_fixture',
        sourceType: 'local_fixture',
        languageCode: 'en',
        acquiredAtMs: 1_900_000_000_000,
        segments: [
            { startSec: 0, durationSec: 2, text: 'Welcome back.' },
            {
                startSec: 4,
                durationSec: 6,
                text: 'This video is sponsored by Example.',
            },
            { startSec: 18, durationSec: 4, text: 'Use the link below.' },
            {
                startSec: 32,
                durationSec: 5,
                text: 'Now back to the main topic.',
            },
        ],
        transcriptText:
            'Welcome back.\nThis video is sponsored by Example.\nUse the link below.\nNow back to the main topic.',
    });
}

function makeUploadedTranscriptArtifact(input: {
    videoId: string;
}): TranscriptArtifact {
    const segments = [
        { startSec: 0, durationSec: 2, text: 'Welcome back.' },
        {
            startSec: 4,
            durationSec: 6,
            text: 'This video is sponsored by Example.',
        },
        { startSec: 18, durationSec: 4, text: 'Use the link below.' },
        {
            startSec: 32,
            durationSec: 5,
            text: 'Now back to the main topic.',
        },
    ];
    return v.parse(transcriptArtifactSchema, {
        artifactId: 'transcript-upload-fixture',
        videoId: input.videoId,
        algorithmVersion: SERVER_ANALYSIS_ALGORITHM_VERSION,
        strategy: 'extension_caption_upload',
        sourceType: 'extension_caption_upload',
        languageCode: 'en',
        transcriptHash:
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        acquiredAtMs: 1_900_000_000_000,
        videoDurationSec: 120,
        segments,
        transcriptText: segments.map((segment) => segment.text).join(' '),
    });
}

describe('backend promo analysis worker', () => {
    it('validates an analysis run artifact with raw and parsed model output', () => {
        const parsed = v.parse(analysisRunArtifactSchema, {
            runId: 'analysis-dQw4w9WgXcQ-server-v4-local_fixture_llm',
            transcriptArtifactId:
                'transcript-dQw4w9WgXcQ-server-v4-local_transcript_fixture',
            videoId: 'dQw4w9WgXcQ',
            algorithmVersion: SERVER_ANALYSIS_ALGORITHM_VERSION,
            provider: 'local_fixture_llm',
            startedAtMs: 1_900_000_001_000,
            completedAtMs: 1_900_000_001_000,
            rawModelResponse:
                '{"hasPromo":true,"promoBlocks":[{"startSec":4,"endSec":24}]}',
            parsedResult: {
                hasPromo: true,
                promoBlocks: [{ startSec: 4, endSec: 24, confidence: 'high' }],
            },
            normalizedPromoBlocks: [
                { startSec: 4, endSec: 24, confidence: 'high' },
            ],
            failureReason: null,
        });

        expect(parsed.rawModelResponse).toContain('hasPromo');
    });

    it('allows invalid model responses to retain raw output without parsed blocks', () => {
        const parsed = v.parse(analysisRunArtifactSchema, {
            runId: 'analysis-dQw4w9WgXcQ-server-v4-local_fixture_llm',
            transcriptArtifactId:
                'transcript-dQw4w9WgXcQ-server-v4-local_transcript_fixture',
            videoId: 'dQw4w9WgXcQ',
            algorithmVersion: SERVER_ANALYSIS_ALGORITHM_VERSION,
            provider: 'local_fixture_llm',
            startedAtMs: 1_900_000_001_000,
            completedAtMs: 1_900_000_001_000,
            rawModelResponse: 'not json',
            parsedResult: null,
            normalizedPromoBlocks: [],
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.InvalidModelResponse,
        });

        expect(parsed.parsedResult).toBeNull();
    });

    it('accepts provider metadata from an injected adapter', () => {
        const parsed = v.parse(analysisRunArtifactSchema, {
            runId: 'analysis-dQw4w9WgXcQ-server-v4-test_adapter',
            transcriptArtifactId:
                'transcript-dQw4w9WgXcQ-server-v4-local_transcript_fixture',
            videoId: 'dQw4w9WgXcQ',
            algorithmVersion: SERVER_ANALYSIS_ALGORITHM_VERSION,
            provider: 'test_adapter',
            startedAtMs: 1_900_000_001_000,
            completedAtMs: 1_900_000_001_000,
            rawModelResponse: 'not json',
            parsedResult: null,
            normalizedPromoBlocks: [],
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.InvalidModelResponse,
        });

        expect(parsed.provider).toBe('test_adapter');
    });

    it('rejects invalid provider metadata before storing an analysis run', () => {
        expect(
            v.safeParse(analysisRunArtifactSchema, {
                runId: 'analysis-dQw4w9WgXcQ-server-v4-empty-provider',
                transcriptArtifactId:
                    'transcript-dQw4w9WgXcQ-server-v4-local_transcript_fixture',
                videoId: 'dQw4w9WgXcQ',
                algorithmVersion: SERVER_ANALYSIS_ALGORITHM_VERSION,
                provider: '',
                startedAtMs: 1_900_000_001_000,
                completedAtMs: 1_900_000_001_000,
                rawModelResponse: 'not json',
                parsedResult: null,
                normalizedPromoBlocks: [],
                failureReason:
                    BACKEND_ANALYSIS_FAILURE_REASON.InvalidModelResponse,
            }).success,
        ).toBe(false);
    });

    it('parses fenced promo JSON and no-promo JSON', () => {
        expect(
            parseBackendPromoResponse(
                '```json\n{"hasPromo":true,"promoBlocks":[{"startSec":18,"endSec":24}]}\n```',
            ),
        ).toEqual({
            ok: true,
            parsedResult: {
                hasPromo: true,
                promoBlocks: [{ startSec: 18, endSec: 24 }],
            },
        });

        expect(parseBackendPromoResponse('{"hasPromo":false}')).toEqual({
            ok: true,
            parsedResult: { hasPromo: false },
        });
    });

    it('rejects invalid JSON before normalization', () => {
        expect(parseBackendPromoResponse('not json')).toEqual({
            ok: false,
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.InvalidModelResponse,
        });
    });

    it('sorts and merges valid blocks inside known duration', () => {
        const normalized = normalizeBackendPromoBlocks({
            promoBlocks: [
                { startSec: 18, endSec: 24, confidence: 'medium' },
                { startSec: 4, endSec: 10, confidence: 'high' },
                { startSec: 9, endSec: 20, confidence: 'low' },
            ],
            durationSec: 120,
        });

        expect(normalized).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 4, endSec: 24, confidence: 'high' }],
        });
    });

    it('bounds an open-ended tail block at the known video duration', () => {
        const normalized = normalizeBackendPromoBlocks({
            promoBlocks: [
                { startSec: 79.28, endSec: 307.4, confidence: 'high' },
                { startSec: 644.4, endSec: 672.36, confidence: 'high' },
                { startSec: 1753.56, confidence: 'high' },
            ],
            durationSec: 1766.28,
        });

        expect(normalized).toEqual({
            ok: true,
            promoBlocks: [
                { startSec: 79.28, endSec: 307.4, confidence: 'high' },
                { startSec: 644.4, endSec: 672.36, confidence: 'high' },
                {
                    startSec: 1753.56,
                    endSec: 1766.28,
                    confidence: 'high',
                },
            ],
        });
    });

    it('preserves an open-ended block whose implied end is in range', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 60, confidence: 'medium' }],
                durationSec: 120,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 60, confidence: 'medium' }],
        });
    });

    it('clamps an explicit tail end to the duration and keeps earlier blocks', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [
                    { startSec: 4, endSec: 24, confidence: 'high' },
                    { startSec: 100, endSec: 130, confidence: 'medium' },
                ],
                durationSec: 120,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [
                { startSec: 4, endSec: 24, confidence: 'high' },
                { startSec: 100, endSec: 120, confidence: 'medium' },
            ],
        });
    });

    it('merges an overshooting block into an overlapping one', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [
                    { startSec: 90, endSec: 110 },
                    { startSec: 100, endSec: 130 },
                ],
                durationSec: 120,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 90, endSec: 120 }],
        });
    });

    it('rejects every block when the duration is zero', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 0, endSec: 10 }],
                durationSec: 0,
            }),
        ).toMatchObject({
            ok: false,
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
        });
    });

    it.each([
        {
            promoBlocks: [{ startSec: 130, endSec: 140 }],
            label: 'out-of-bounds start',
        },
        {
            promoBlocks: [{ startSec: 120, endSec: 130 }],
            label: 'explicit start at duration',
        },
        {
            promoBlocks: [
                { startSec: 10, endSec: 25 },
                { startSec: 130, endSec: 140 },
            ],
            label: 'out-of-bounds start next to a valid block',
        },
        {
            promoBlocks: [{ startSec: 120 }],
            label: 'open-ended start at duration',
        },
        {
            promoBlocks: [{ startSec: 0, endSec: 130 }],
            label: 'full-video degenerate after clamping',
        },
        {
            promoBlocks: [
                { startSec: 0, endSec: 80 },
                { startSec: 70, endSec: 130 },
            ],
            label: 'full-video degenerate after clamping and merging',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: Number.POSITIVE_INFINITY }],
            label: 'infinite end',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: Number.NaN }],
            label: 'non-numeric end',
        },
        {
            promoBlocks: [{ startSec: 0, endSec: 120 }],
            label: 'full-video degenerate',
        },
        {
            promoBlocks: [{ startSec: -1, endSec: 10 }],
            label: 'negative start',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: 10 }],
            label: 'zero-length block (endSec equals startSec)',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: 5 }],
            label: 'inverted block (endSec before startSec)',
        },
    ])('rejects unsafe blocks: $label', ({ promoBlocks }) => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [...promoBlocks],
                durationSec: 120,
            }),
        ).toMatchObject({
            ok: false,
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
        });
    });

    it('passes through an in-bounds block unchanged when duration is unknown', () => {
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 4, endSec: 24, confidence: 'high' }],
                durationSec: undefined,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 4, endSec: 24, confidence: 'high' }],
        });
    });

    it('does not reject a full-video-degenerate block when duration is unknown', () => {
        // isSafeBlock's upper-bound and full-video-degenerate checks only
        // apply when durationSec is known; with no duration, a block report
        // spanning from 0 to an arbitrarily large endSec is accepted as-is.
        expect(
            normalizeBackendPromoBlocks({
                promoBlocks: [{ startSec: 0, endSec: 999_999 }],
                durationSec: undefined,
            }),
        ).toEqual({
            ok: true,
            promoBlocks: [{ startSec: 0, endSec: 999_999 }],
        });
    });

    it.each([
        {
            promoBlocks: [{ startSec: -1, endSec: 10 }],
            label: 'negative start',
        },
        {
            promoBlocks: [{ startSec: 10, endSec: 5 }],
            label: 'inverted block',
        },
    ])(
        'still rejects unsafe blocks when duration is unknown: $label',
        ({ promoBlocks }) => {
            expect(
                normalizeBackendPromoBlocks({
                    promoBlocks: [...promoBlocks],
                    durationSec: undefined,
                }),
            ).toMatchObject({
                ok: false,
                failureReason: BACKEND_ANALYSIS_FAILURE_REASON.UnsafeModelBlocks,
            });
        },
    );

    it('returns deterministic raw promo JSON for the primary transcript fixture', async () => {
        const artifact = makeTranscriptArtifact({
            videoId: LOCAL_TRANSCRIPT_FIXTURE_VIDEO_IDS.Primary,
        });

        const result = await LocalPromoAnalysisFixtureAdapter.analyze({
            transcriptArtifact: artifact,
        });
        expect(result.rawModelResponse).toBe(
            '{"hasPromo":true,"promoBlocks":[{"startSec":4,"endSec":24,"confidence":"high"}'
            + ',{"startSec":35,"endSec":45,"confidence":"medium"}]}',
        );
    });

    it('returns deterministic raw no-promo JSON for the secondary transcript fixture', async () => {
        const artifact = makeTranscriptArtifact({
            videoId: LOCAL_TRANSCRIPT_FIXTURE_VIDEO_IDS.Secondary,
        });

        const result = await LocalPromoAnalysisFixtureAdapter.analyze({
            transcriptArtifact: artifact,
        });
        expect(result.rawModelResponse).toBe(
            '{"hasPromo":false,"confidence":"medium"}',
        );
    });

    it('records raw output and returns ready normalized blocks', async () => {
        const result = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: makeTranscriptArtifact({
                videoId: 'dQw4w9WgXcQ',
            }),
            durationSec: 120,
            nowMs: 1_900_000_001_000,
            clock: () => 1_900_000_002_000,
        });

        expect(result.terminalResponse).toMatchObject({
            status: 'ready',
            videoId: 'dQw4w9WgXcQ',
            source: 'server_cache',
            sourceResultId: `result-dQw4w9WgXcQ-${SERVER_ANALYSIS_ALGORITHM_VERSION}`,
            promoBlocks: [
                { startSec: 4, endSec: 24, confidence: 'high' },
                { startSec: 35, endSec: 45, confidence: 'medium' },
            ],
        });
        expect(result.analysisRun.rawModelResponse).toContain('promoBlocks');
        expect(result.analysisRun.runId).toMatch(
            /^analysis-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
        );
        expect(result.analysisRun.runId).not.toContain('dQw4w9WgXcQ');
        expect(result.analysisRun.parsedResult).toMatchObject({
            hasPromo: true,
        });
        expect(result.terminalResponse).toMatchObject({
            freshness: { expiresAtMs: 1_902_592_002_000 },
        });
    });

    it('records no-promo analysis without delivering blocks', async () => {
        const result = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: makeTranscriptArtifact({
                videoId: 'M7lc1UVf-VE',
            }),
            durationSec: 120,
            nowMs: 1_900_000_001_000,
        });

        expect(result.terminalResponse).toMatchObject({
            status: 'no_promo',
            videoId: 'M7lc1UVf-VE',
            sourceResultId: `result-M7lc1UVf-VE-${SERVER_ANALYSIS_ALGORITHM_VERSION}`,
        });
        expect(result.analysisRun.normalizedPromoBlocks).toEqual([]);
    });

    it('preserves exact identity through upload worker terminal states', async () => {
        const readyArtifact = makeUploadedTranscriptArtifact({
            videoId: LOCAL_TRANSCRIPT_FIXTURE_VIDEO_IDS.Primary,
        });
        const ready = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: readyArtifact,
            durationSec: 120,
            nowMs: 1_900_000_001_000,
        });
        expect(ready.terminalResponse).toMatchObject({
            status: 'ready',
            videoId: readyArtifact.videoId,
            algorithmVersion: readyArtifact.algorithmVersion,
            languageCode: readyArtifact.languageCode,
            transcriptHash: readyArtifact.transcriptHash,
        });
        if (ready.terminalResponse.status === 'ready') {
            expect(ready.terminalResponse.sourceResultId).toMatch(
                /^result-[0-9a-f-]{36}$/u,
            );
            expect(ready.terminalResponse.sourceResultId).not.toContain(
                readyArtifact.transcriptHash,
            );
        }

        const noPromoArtifact = makeUploadedTranscriptArtifact({
            videoId: LOCAL_TRANSCRIPT_FIXTURE_VIDEO_IDS.Secondary,
        });
        const noPromo = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: noPromoArtifact,
            durationSec: 120,
            nowMs: 1_900_000_001_000,
        });
        expect(noPromo.terminalResponse).toMatchObject({
            status: 'no_promo',
            videoId: noPromoArtifact.videoId,
            algorithmVersion: noPromoArtifact.algorithmVersion,
            languageCode: noPromoArtifact.languageCode,
            transcriptHash: noPromoArtifact.transcriptHash,
        });

        const error = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: readyArtifact,
            durationSec: 120,
            nowMs: 1_900_000_001_000,
            adapter: {
                providerId: 'test',
                model: 'test',
                promptVersion: 'test',
                analyze: () => Promise.resolve({
                    rawModelResponse: 'invalid response',
                    model: 'test',
                }),
            },
        });
        expect(error.terminalResponse).toMatchObject({
            status: 'error',
            videoId: readyArtifact.videoId,
            algorithmVersion: readyArtifact.algorithmVersion,
            languageCode: readyArtifact.languageCode,
            transcriptHash: readyArtifact.transcriptHash,
            error: { code: 'invalid_model_response' },
        });
    });

    it('uses the fixed OpenRouter server adapter outside tests', async () => {
        const previousNodeEnv = process.env.NODE_ENV;
        const previousApiKey = process.env.OPENROUTER_API_KEY;
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(
                JSON.stringify({
                    model: 'deepseek/deepseek-v4.1-flash',
                    choices: [{ message: { content: '{"hasPromo":false}' } }],
                }),
            ),
        );
        process.env.NODE_ENV = 'production';
        process.env.OPENROUTER_API_KEY = 'test-key';
        vi.stubGlobal('fetch', fetchMock);

        try {
            const result = await BackendPromoAnalysisWorker.analyze({
                transcriptArtifact: makeTranscriptArtifact({
                    videoId: 'dQw4w9WgXcQ',
                }),
                durationSec: 120,
                nowMs: 1_900_000_001_000,
            });

            expect(result.terminalResponse.status).toBe('no_promo');
            expect(result.analysisRun).toMatchObject({
                provider: 'openrouter',
                model: 'deepseek/deepseek-v4.1-flash',
                promptVersion: '4',
            });
            expect(fetchMock).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
            if (previousNodeEnv === undefined) {
                delete process.env.NODE_ENV;
            } else {
                process.env.NODE_ENV = previousNodeEnv;
            }
            if (previousApiKey === undefined) {
                delete process.env.OPENROUTER_API_KEY;
            } else {
                process.env.OPENROUTER_API_KEY = previousApiKey;
            }
        }
    });

    it('retains stable provider metadata and actual timing for rejected calls', async () => {
        const result = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: makeTranscriptArtifact({
                videoId: 'dQw4w9WgXcQ',
            }),
            durationSec: 120,
            nowMs: 1_900_000_001_000,
            clock: () => 1_900_000_046_000,
            adapter: {
                providerId: 'openrouter',
                model: 'deepseek/deepseek-v4.1-flash',
                promptVersion: '1',
                analyze: () => Promise.reject(new Error('secret details')),
            },
        });

        expect(result.terminalResponse).toMatchObject({
            status: 'error',
            error: { code: SERVER_ANALYSIS_ERROR_CODE.ModelProviderError },
        });
        expect(result.analysisRun).toMatchObject({
            provider: 'openrouter',
            model: 'deepseek/deepseek-v4.1-flash',
            promptVersion: '1',
            startedAtMs: 1_900_000_001_000,
            completedAtMs: 1_900_000_046_000,
            rawModelResponse: null,
            parsedResult: null,
            failureReason: BACKEND_ANALYSIS_FAILURE_REASON.ModelProviderError,
        });
        expect(JSON.stringify(result)).not.toContain('secret details');
    });

    it('returns a ready tail block when the model omits its end', async () => {
        const result = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: makeTranscriptArtifact({
                videoId: 'dQw4w9WgXcQ',
            }),
            durationSec: 120,
            nowMs: 1_900_000_001_000,
            adapter: {
                providerId: 'test_adapter',
                model: 'test-model',
                promptVersion: 'test-prompt',
                analyze: () => Promise.resolve({
                    rawModelResponse:
                            '{"hasPromo":true,"promoBlocks":[{"startSec":100}]}',
                    model: 'test-model',
                }),
            },
        });

        expect(result.terminalResponse).toMatchObject({
            status: 'ready',
            promoBlocks: [{ startSec: 100, endSec: 120 }],
        });
        expect(result.analysisRun).toMatchObject({
            parsedResult: {
                hasPromo: true,
                promoBlocks: [{ startSec: 100 }],
            },
            normalizedPromoBlocks: [{ startSec: 100, endSec: 120 }],
            failureReason: null,
        });
    });

    it.each([
        {
            label: 'an explicit end past the transcript',
            promoBlocks: [
                { startSec: 4, endSec: 24 },
                { startSec: 100, endSec: 130 },
            ],
            expected: [
                { startSec: 4, endSec: 24 },
                { startSec: 100, endSec: 120 },
            ],
        },
        {
            // The gap merge materializes the implied 110 + 30 end.
            label: 'an open-ended tail merged with a nearby block',
            promoBlocks: [{ startSec: 80, endSec: 108 }, { startSec: 110 }],
            expected: [{ startSec: 80, endSec: 120 }],
        },
    ])('returns ready for $label', async ({ promoBlocks, expected }) => {
        const result = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: makeTranscriptArtifact({
                videoId: 'dQw4w9WgXcQ',
            }),
            durationSec: 120,
            nowMs: 1_900_000_001_000,
            adapter: {
                providerId: 'test_adapter',
                model: 'test-model',
                promptVersion: 'test-prompt',
                analyze: () => Promise.resolve({
                    rawModelResponse: JSON.stringify({
                        hasPromo: true,
                        promoBlocks,
                    }),
                    model: 'test-model',
                }),
            },
        });

        expect(result.terminalResponse).toMatchObject({
            status: 'ready',
            promoBlocks: expected,
        });
        expect(result.analysisRun).toMatchObject({
            normalizedPromoBlocks: expected,
            failureReason: null,
        });
    });

    it('keeps the unclamped model output on the analysis run', async () => {
        const result = await BackendPromoAnalysisWorker.analyze({
            transcriptArtifact: makeTranscriptArtifact({
                videoId: 'dQw4w9WgXcQ',
            }),
            durationSec: 120,
            nowMs: 1_900_000_001_000,
            adapter: {
                providerId: 'test_adapter',
                model: 'test-model',
                promptVersion: 'test-prompt',
                analyze: () => Promise.resolve({
                    rawModelResponse:
                            '{"hasPromo":true,"promoBlocks":[{"startSec":100,"endSec":130}]}',
                    model: 'test-model',
                }),
            },
        });

        expect(result.analysisRun).toMatchObject({
            parsedResult: {
                hasPromo: true,
                promoBlocks: [{ startSec: 100, endSec: 130 }],
            },
            normalizedPromoBlocks: [{ startSec: 100, endSec: 120 }],
        });
    });

    it.each([
        {
            raw: 'not json',
            expectedCode: SERVER_ANALYSIS_ERROR_CODE.InvalidModelResponse,
        },
        {
            raw: '{"hasPromo":true,"promoBlocks":[{"startSec":0,"endSec":120}]}',
            expectedCode: SERVER_ANALYSIS_ERROR_CODE.UnsafeModelBlocks,
        },
        {
            raw: '{"hasPromo":true,"promoBlocks":[{"startSec":130,"endSec":140}]}',
            expectedCode: SERVER_ANALYSIS_ERROR_CODE.UnsafeModelBlocks,
        },
    ] as const)(
        'returns terminal error for unsafe output',
        async ({ raw, expectedCode }) => {
            const result = await BackendPromoAnalysisWorker.analyze({
                transcriptArtifact: makeTranscriptArtifact({
                    videoId: 'dQw4w9WgXcQ',
                }),
                durationSec: 120,
                nowMs: 1_900_000_001_000,
                adapter: {
                    providerId: 'test_adapter',
                    model: 'test-model',
                    promptVersion: 'test-prompt',
                    analyze: () => Promise.resolve({
                        rawModelResponse: raw,
                        model: 'test-model',
                    }),
                },
            });

            expect(result.terminalResponse).toMatchObject({
                status: 'error',
                error: { code: expectedCode },
            });
            expect(result.analysisRun.provider).toBe('test_adapter');
            expect(result.terminalResponse).not.toHaveProperty('promoBlocks');
        },
    );
});
