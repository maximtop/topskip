import { readFileSync } from 'node:fs';
import path from 'node:path';

import {

    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { chooseMonotonicDetectionSnapshot } from '@/popup/detection-transport-state';
import {
    POPUP_ACTION,
    POPUP_STATE,
    POPUP_TRACK_MODE,
    buildPopupViewModel,
    getTotalSegmentSeconds,
    type PopupViewModelArgs,
} from '@/popup/popup-view-model';
import { isGetDetectionOk } from '@/popup/PopupApp';
import { ANALYSIS_MODE } from '@/shared/constants';

import type {
    PlaybackPositionResponse,
    PromoDetectionStatePayload,
    ServerAnalysisFailureContext,
} from '@/shared/messages';

const SERVER_SESSION_ID = '00000000-0000-4000-8000-000000000001';
const VIDEO_ID = 'dQw4w9WgXcQ';
const OTHER_VIDEO_ID = 'aaaaaaaaaaa';

vi.mock('@/shared/browser', () => {
    // The real English catalog keeps these assertions on shipped copy.
    const catalog = JSON.parse(
        readFileSync(
            path.resolve(__dirname, '../../src/_locales/en/messages.json'),
            'utf8',
        ),
    ) as Record<string, { message: string }>;
    return {
        default: {
            i18n: {
                getMessage: vi.fn((key: string) => catalog[key]?.message ?? ''),
                getUILanguage: vi.fn(() => 'en'),
            },
            runtime: {
                sendMessage: vi.fn(),
                connect: vi.fn(),
                onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
                openOptionsPage: vi.fn(),
            },
        },
    };
});

/**
 * Builds a player snapshot for the test video.
 *
 * @param currentTimeSec - Playback position, or null during ads.
 * @param durationSec - Player duration, or null before metadata arrives.
 * @param videoId - Identity used to test stale detection results.
 */
function playbackAt(
    currentTimeSec: number | null,
    durationSec: number | null = 1471,
    videoId: string | null = VIDEO_ID,
): PlaybackPositionResponse {
    return {

        ok: true,
        videoId,
        currentTimeSec,
        durationSec,
    };
}

const baseArgs: PopupViewModelArgs = {
    prefsLoaded: true,
    detectionLoaded: true,
    enabled: true,
    analysisMode: ANALYSIS_MODE.Server,
    detectionState: null,
    prefsError: null,
    detectionError: null,
    detectionStale: false,
    providerId: 'openrouter',
    providerDisplayName: 'OpenRouter',
    modelDisplayName: 'DeepSeek V4.1 Flash',
    chromeModelAvailability: null,
    activeConnection: null,
    debugLoggingEnabled: null,
    playback: playbackAt(12),
};

const detected: PromoDetectionStatePayload = {
    videoId: VIDEO_ID,
    sessionId: SERVER_SESSION_ID,
    status: 'detected',
    source: 'server',
    durationSec: 1471,
    promoBlocks: [
        { startSec: 536, endSec: 643 },
        { startSec: 208, endSec: 275 },
    ],
};

/**
 * Server snapshot carrying one typed failure code.
 *
 * @param code - Failure returned by the server.
 * @param retryAfterSec - Optional retry delay supplied by the server.
 */
function serverFailure(
    code: ServerAnalysisFailureContext['code'],
    retryAfterSec?: number,
): PromoDetectionStatePayload {
    return {
        videoId: VIDEO_ID,
        sessionId: SERVER_SESSION_ID,
        status: 'unavailable',
        source: 'server',
        serverFailure: {
            code,
            apiVersion: 1,
            extensionVersion: '0.1.0',
            ...(retryAfterSec === undefined ? {} : { retryAfterSec }),
        },
    };
}

describe('buildPopupViewModel', () => {
    it('shows loading until both prefs and detection are known', () => {
        expect(
            buildPopupViewModel({ ...baseArgs, prefsLoaded: false }).state,
        ).toBe(POPUP_STATE.Loading);
        const vm = buildPopupViewModel({ ...baseArgs, detectionLoaded: false });
        expect(vm.state).toBe(POPUP_STATE.Loading);
        expect(vm.sub).toBeNull();
        expect(vm.track).toBeNull();
        expect(vm.staleNote).toBeNull();
    });

    it('shows status unavailable without leaking raw errors', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            prefsError: 'Core preferences request timed out.',
        });
        expect(vm.state).toBe(POPUP_STATE.StatusUnavailable);
        expect(vm.headline).toBe('Status unavailable');
        expect(JSON.stringify(vm)).not.toContain('timed out');
    });

    it('asks for a YouTube video outside a watch page', () => {
        const vm = buildPopupViewModel({ ...baseArgs, playback: null });
        expect(vm.state).toBe(POPUP_STATE.NoVideo);
        expect(vm.headline).toBe('Open a YouTube video');
        expect(vm.track).toBeNull();
    });

    it('treats a watch page without a snapshot yet as capturing', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            playback: playbackAt(12),
        });
        expect(vm.state).toBe(POPUP_STATE.Capturing);
        expect(vm.track?.mode).toBe(POPUP_TRACK_MODE.Scan);
        expect(vm.track?.positionSec).toBe(12);
    });

    it('keeps step names consistent across the two analysis phases', () => {
        const capturing = buildPopupViewModel({
            ...baseArgs,
            detectionState: {
                videoId: VIDEO_ID,
                sessionId: SERVER_SESSION_ID,
                status: 'analyzing',
                source: 'server',
                serverAnalysisPhase: 'caption_acquisition',
            },
        });
        const analyzing = buildPopupViewModel({
            ...baseArgs,
            detectionState: {
                videoId: VIDEO_ID,
                sessionId: SERVER_SESSION_ID,
                status: 'analyzing',
                source: 'server',
                serverAnalysisPhase: 'server_analysis',
            },
        });
        expect(capturing.headline).toBe('Getting captions');
        expect(capturing.sub).toContain('Step 1 of 3');
        expect(analyzing.state).toBe(POPUP_STATE.Analyzing);
        expect(analyzing.headline).toBe('Finding sponsor segments');
        expect(analyzing.sub).toContain('Step 2 of 3');
    });

    it('shows local BYOK analysis as the analysis step', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            analysisMode: ANALYSIS_MODE.Byok,
            detectionState: {
                videoId: VIDEO_ID,
                status: 'analyzing',
                source: 'local_provider',
            },
        });
        expect(vm.state).toBe(POPUP_STATE.Analyzing);
    });

    it('draws real segments, duration and playhead for found results', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: detected,
            playback: playbackAt(372),
        });
        expect(vm.state).toBe(POPUP_STATE.Found);
        expect(vm.headline).toBe('2 sponsor segments on this timeline');
        expect(vm.note).toBeNull();
        expect(vm.track).toEqual({
            mode: POPUP_TRACK_MODE.Static,
            durationSec: 1471,
            positionSec: 372,
            segments: [
                { startSec: 208, endSec: 275, approximate: false },
                { startSec: 536, endSec: 643, approximate: false },
            ],
        });
        expect(vm.segments.map((row) => row.title)).toEqual([
            'Sponsor segment 1',
            'Sponsor segment 2',
        ]);
        expect(vm.segments[0]?.rangeLabel).toBe('3:28–4:35');
        expect(vm.segments[0]?.durationLabel).toBe('67s');
        expect(vm.actions).toEqual([]);
    });

    it('caps the estimated range, length and total at the video duration', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: { ...detected, durationSec: 307, promoBlocks: [{ startSec: 300 }] },
        });
        expect(vm.track?.segments).toEqual([{ startSec: 300, endSec: 307, approximate: true }]);
        expect(vm.headline).toBe('1 sponsor segment on this timeline');
        expect(vm.segments[0]?.rangeLabel).toBe('5:00–~5:07');
        expect(vm.segments[0]?.durationLabel).toBe('~7s');
        expect(vm.sub).toBe('0:07 in total, skipped automatically');
    });

    it('caps an explicit end without marking it approximate', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: { ...detected, durationSec: 307, promoBlocks: [{ startSec: 300, endSec: 340 }] },
        });
        expect(vm.segments[0]?.rangeLabel).toBe('5:00–5:07');
        expect(vm.segments[0]?.durationLabel).toBe('7s');
    });

    it('keeps the estimated length when duration is unknown', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            playback: playbackAt(null, null),
            detectionState: {
                videoId: VIDEO_ID,
                status: 'detected',
                promoBlocks: [{ startSec: 300, endSec: 300 }],
            },
        });
        expect(vm.segments[0]?.rangeLabel).toBe('5:00–~5:30');
        expect(vm.segments[0]?.durationLabel).toBe('~30s');
    });

    it('states the total sponsor time, not a remaining skip time', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: detected,
            playback: playbackAt(600),
        });
        expect(vm.sub).toBe('2:54 in total, skipped automatically');
        expect(vm.sub).not.toMatch(/remaining|left|tap/iu);
    });

    it('counts overlapping segments once in the total', () => {
        expect(
            getTotalSegmentSeconds([
                { startSec: 10, endSec: 30, approximate: false },
                { startSec: 20, endSec: 40, approximate: false },
                { startSec: 50, endSec: 55, approximate: false },
            ]),
        ).toBe(35);
    });

    it('drops a stale result after the player moved to another video', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: detected,
            playback: playbackAt(5, 300, OTHER_VIDEO_ID),
        });
        expect(vm.state).toBe(POPUP_STATE.Capturing);
        expect(vm.track?.segments).toEqual([]);
        expect(vm.track?.durationSec).toBe(300);
    });

    it.each([
        ['an unanswered read', null],
        ['leaving the watch page', playbackAt(null, null, null)],
    ] as const)('hides old results and retry after %s', (_case, playback) => {
        for (const detectionState of [detected, serverFailure('internal_error')]) {
            const vm = buildPopupViewModel({ ...baseArgs, playback, detectionState });
            expect(vm.state).toBe(POPUP_STATE.NoVideo);
            expect(vm.track).toBeNull();
            expect(vm.segments).toEqual([]);
            expect(vm.actions).toEqual([]);
        }
    });

    it('does not offer retry for an error from the previous video', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: serverFailure('internal_error'),
            playback: playbackAt(5, 300, OTHER_VIDEO_ID),
        });
        expect(vm.state).toBe(POPUP_STATE.Capturing);
        expect(vm.actions).toEqual([]);
    });

    it('falls back to the player duration and clamps the playhead', () => {
        const detectionState = { ...detected };
        delete detectionState.durationSec;
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState,
            playback: playbackAt(900, 800),
        });
        expect(vm.track?.durationSec).toBe(800);
        expect(vm.track?.positionSec).toBe(800);
    });

    it('omits the playhead when the player position is unknown', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: detected,
            playback: playbackAt(null, null),
        });
        expect(vm.track?.positionSec).toBeNull();
        expect(vm.track?.durationSec).toBe(1471);
    });

    it('renames the empty result to "No sponsor segments"', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: {
                videoId: VIDEO_ID,
                sessionId: SERVER_SESSION_ID,
                status: 'no_promo',
                source: 'server',
            },
        });
        expect(vm.state).toBe(POPUP_STATE.NoSegments);
        expect(vm.headline).toBe('No sponsor segments');
        expect(vm.sub).toBe('This video has been checked. There is nothing to skip.');
        expect(vm.note).toBeNull();
        expect(vm.track?.mode).toBe(POPUP_TRACK_MODE.Static);
    });

    it('qualifies an empty partial result without promising a complete check', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: {
                videoId: VIDEO_ID,
                status: 'no_promo',
                source: 'local_provider',
                partialCoverage: true,
            },
        });
        expect(vm.state).toBe(POPUP_STATE.NoSegments);
        expect(vm.sub).toBeNull();
        expect(vm.note).toBe('Part of this video could not be checked.');
    });

    it('notes partial coverage on found results', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: { ...detected, partialCoverage: true },
        });
        expect(vm.note).toBe('Part of this video could not be checked.');
    });

    it('pauses with consistent copy and keeps known marks', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            enabled: false,
            detectionState: detected,
        });
        expect(vm.state).toBe(POPUP_STATE.Paused);
        expect(vm.headline).toBe('Auto-skip is paused');
        expect(vm.sub).toBe('Turn auto-skip back on to skip sponsor segments again.');
        expect(vm.note).toBeNull();
        expect(vm.track?.mode).toBe(POPUP_TRACK_MODE.Static);
        expect(vm.track?.segments).toHaveLength(2);
        expect(vm.segments).toEqual([]);
    });

    it.each([
        ['caption_extraction_failed', POPUP_STATE.CaptureError, [
            POPUP_ACTION.Reload,
            POPUP_ACTION.Report,
        ]],
        ['analysis_interrupted', POPUP_STATE.Interrupted, [POPUP_ACTION.Reload]],
        ['internal_error', POPUP_STATE.ServerError, [
            POPUP_ACTION.Retry,
            POPUP_ACTION.Report,
        ]],
        ['rate_limited', POPUP_STATE.ServerBusy, [POPUP_ACTION.Retry]],
        ['client_upgrade_required', POPUP_STATE.UpdateRequired, []],
        ['video_too_long', POPUP_STATE.VideoUnsupported, [POPUP_ACTION.Report]],
    ] as const)('maps server failure %s to %s', (code, state, actions) => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: serverFailure(code),
        });
        expect(vm.state).toBe(state);
        expect(vm.actions.map((action) => action.kind)).toEqual(actions);
    });

    it('labels capture failures for reload and a primary report', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: serverFailure('caption_extraction_failed'),
        });
        expect(vm.headline).toBe("Couldn't read the captions");
        expect(vm.actions.map((action) => action.label)).toEqual([
            'Reload video page',
            'Report on GitHub',
        ]);
    });

    it('tells when to retry a busy server', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: serverFailure('rate_limited', 30),
        });
        expect(vm.sub).toBe('Your settings are working. Try again in 30 s.');
    });

    it('offers retry for a server error status without a typed failure', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: {
                videoId: VIDEO_ID,
                sessionId: SERVER_SESSION_ID,
                status: 'error',
                source: 'server',
                error: 'raw backend text',
            },
        });
        expect(vm.state).toBe(POPUP_STATE.ServerError);
        expect(vm.actions.map((action) => action.kind)).toEqual([
            POPUP_ACTION.Retry,
        ]);
        expect(JSON.stringify(vm)).not.toContain('raw backend text');
    });

    it('distinguishes missing captions from capture errors and later BYOK results', () => {
        const args = { ...baseArgs, analysisMode: ANALYSIS_MODE.Byok, playback: playbackAt(5) };
        const failure = { videoId: VIDEO_ID, source: 'local_provider', status: 'error' } as const;
        const missing = buildPopupViewModel({
            ...args,
            detectionState: { ...failure, captureFailureReason: 'captions-unavailable' },
        });
        expect(missing.state).toBe(POPUP_STATE.VideoUnsupported);
        expect(missing.sub).toMatch(/no captions/i);
        expect(missing.actions).toEqual([]);

        const timeout = buildPopupViewModel({
            ...args,
            detectionState: { ...failure, captureFailureReason: 'capture-timeout' },
        });
        expect(timeout.state).toBe(POPUP_STATE.CaptureError);
        expect(timeout.actions.map((action) => action.kind)).toEqual([POPUP_ACTION.Reload]);

        const recovered = buildPopupViewModel({
            ...args,
            detectionState: { ...failure, status: 'no_promo' },
        });
        expect(recovered.state).toBe(POPUP_STATE.NoSegments);
    });

    it('asks for a missing BYOK key even before a video is open', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            playback: null,
            analysisMode: ANALYSIS_MODE.Byok,
            activeConnection: {
                status: 'missing',
                hostAccessStatus: 'missing',
                hostLabel: 'openrouter.ai',
            },
        });
        expect(vm.state).toBe(POPUP_STATE.ByokKeyMissing);
        expect(vm.sub).toBe(
            'OpenRouter needs an API key before analysis can run.',
        );
        expect(vm.actions.map((action) => action.kind)).toEqual([
            POPUP_ACTION.Settings,
        ]);
    });

    it('shares the route fallback with setup when the provider label is blank', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            analysisMode: ANALYSIS_MODE.Byok,
            providerDisplayName: ' ',
            activeConnection: {
                status: 'missing',
                hostAccessStatus: 'missing',
                hostLabel: 'openrouter.ai',
            },
        });
        expect(vm.routeLabel).toBe('Your API key or local model');
        expect(vm.sub).toBe(`${vm.routeLabel} needs an API key before analysis can run.`);
    });

    it('asks for host access once the key is saved', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            analysisMode: ANALYSIS_MODE.Byok,
            activeConnection: {
                status: 'saved',
                hostAccessStatus: 'missing',
                hostLabel: 'openrouter.ai',
            },
            detectionState: {
                videoId: VIDEO_ID,
                status: 'not_configured',
                source: 'local_provider',
            },
        });
        expect(vm.state).toBe(POPUP_STATE.ByokAccessMissing);
        expect(vm.sub).toContain('openrouter.ai');
    });

    it('keeps a found result visible even when setup changed later', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            analysisMode: ANALYSIS_MODE.Byok,
            activeConnection: {
                status: 'saved',
                hostAccessStatus: 'missing',
                hostLabel: 'openrouter.ai',
            },
            detectionState: {
                videoId: VIDEO_ID,
                status: 'detected',
                source: 'local_provider',
                promoBlocks: [{ startSec: 1, endSec: 20 }],
            },
        });
        expect(vm.state).toBe(POPUP_STATE.Found);
    });

    it.each([
        ['downloadable', POPUP_STATE.ChromeDownloadRequired],
        ['downloading', POPUP_STATE.ChromeDownloading],
        ['unavailable', POPUP_STATE.ChromeUnavailable],
    ] as const)('maps Chrome model %s to %s', (availability, state) => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            analysisMode: ANALYSIS_MODE.Byok,
            providerId: 'chrome-prompt-api',
            providerDisplayName: 'Chrome Built-in',
            chromeModelAvailability: availability,
        });
        expect(vm.state).toBe(state);
        expect(vm.actions.map((action) => action.kind)).toEqual([
            POPUP_ACTION.Settings,
        ]);
    });

    it('ignores Chrome readiness in Server mode', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            providerId: 'chrome-prompt-api',
            chromeModelAvailability: 'unavailable',
            playback: null,
        });
        expect(vm.state).toBe(POPUP_STATE.NoVideo);
    });

    it('offers retry and settings when local analysis fails', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            analysisMode: ANALYSIS_MODE.Byok,
            detectionState: {
                videoId: VIDEO_ID,
                status: 'error',
                source: 'local_provider',
                error: 'provider said no',
            },
        });
        expect(vm.state).toBe(POPUP_STATE.AnalysisFailed);
        expect(vm.actions.map((action) => action.kind)).toEqual([
            POPUP_ACTION.Retry,
            POPUP_ACTION.Settings,
        ]);
        expect(JSON.stringify(vm)).not.toContain('provider said no');
    });

    it('names the route the way settings do', () => {
        expect(buildPopupViewModel(baseArgs).routeLabel).toBe('Server');
        const byok = buildPopupViewModel({
            ...baseArgs,
            analysisMode: ANALYSIS_MODE.Byok,
        });
        expect(byok.routeLabel).toBe('OpenRouter');
        expect(byok.routeTitle).toBe('OpenRouter · DeepSeek V4.1 Flash');
        expect(
            buildPopupViewModel({
                ...baseArgs,
                analysisMode: ANALYSIS_MODE.Byok,
                providerDisplayName: '',
            }).routeLabel,
        ).toBe('Your API key or local model');
    });

    it('shows the debug logging label only when the switch is known to be on', () => {
        expect(buildPopupViewModel(baseArgs).debugLoggingLabel).toBeNull();
        expect(
            buildPopupViewModel({ ...baseArgs, debugLoggingEnabled: false })
                .debugLoggingLabel,
        ).toBeNull();
        expect(
            buildPopupViewModel({ ...baseArgs, debugLoggingEnabled: true })
                .debugLoggingLabel,
        ).toBe('Log · Debug logging on');
    });

    it('keeps the last state visible and flags a delayed update', () => {
        const vm = buildPopupViewModel({
            ...baseArgs,
            detectionState: detected,
            detectionStale: true,
        });
        expect(vm.state).toBe(POPUP_STATE.Found);
        expect(vm.staleNote).toBe('Status update delayed');
    });

    it('never chooses an earlier phase from the same session', () => {
        const acquisition = {
            videoId: VIDEO_ID,
            sessionId: SERVER_SESSION_ID,
            status: 'analyzing',
            source: 'server',
            serverAnalysisPhase: 'caption_acquisition',
        } as const;
        const analysis = {
            ...acquisition,
            serverAnalysisPhase: 'server_analysis',
        } as const;
        const terminal = {
            videoId: VIDEO_ID,
            sessionId: SERVER_SESSION_ID,
            status: 'no_promo',
            source: 'server',
        } as const;

        expect(chooseMonotonicDetectionSnapshot(analysis, acquisition)).toBe(
            analysis,
        );
        expect(chooseMonotonicDetectionSnapshot(terminal, analysis)).toBe(
            terminal,
        );
        expect(chooseMonotonicDetectionSnapshot(acquisition, analysis)).toBe(
            analysis,
        );
        expect(chooseMonotonicDetectionSnapshot(analysis, terminal)).toBe(
            terminal,
        );
    });
});

describe('isGetDetectionOk', () => {
    it('requires the debug logging flag on a successful reply', () => {
        expect(isGetDetectionOk({ ok: true, tabId: 1, state: null })).toBe(false);
        expect(
            isGetDetectionOk({
                ok: true,
                tabId: 1,
                state: null,
                debugLoggingEnabled: false,
            }),
        ).toBe(true);
        expect(
            isGetDetectionOk({
                ok: true,
                tabId: null,
                state: null,
                debugLoggingEnabled: true,
            }),
        ).toBe(true);
        expect(isGetDetectionOk({ ok: false, error: 'x' })).toBe(false);
    });
});
