/**
 * @file Orchestrates BYOK LLM promo analysis after captions arrive: chunk
 * planning, per-chunk adapter calls with tooLarge split-retry, block merging
 * and delivery, and terminal debug-log/status reporting.
 */

import { MAX_TRANSCRIPT_CHARACTER_COUNT } from '@topskip/common/captions/canonical-transcript';
import { PromoBlockBounds, type CaptionBounds } from '@topskip/common/promo-block-bounds';
import { ChunkMerge, type SlicePosition } from '@topskip/common/promo-chunk-merge';
import { ChunkPlanner } from '@topskip/common/promo-chunk-planner';
import { mergePromoBlocksWithGap } from '@topskip/common/promo-dedupe';
import {
    PROMO_DETECTION_STATUS,
    type PromoBlock,
} from '@topskip/common/promo-types';

import { DebugLog } from '@/background/debug-log/debug-log';
import { DevConsole } from '@/background/dev-console';
import {
    BLOCK_MERGE_GAP_SEC,
    CHUNK_BLOCK_TOLERANCE_SEC,
    LOG_CHUNK_TEXT_MAX_CHARS,
    LOG_MERGED_TEXT_MAX_CHARS,
    LOG_RAW_ASSISTANT_MAX_CHARS,
} from '@/background/messaging/chunk-plan-config';
import {
    buildPromoAnalysisLogBundle,
    listTimedLinesFromMergedTranscript,
    LogPromoAnalysis,
    logChunkPromoEntry,
    type ChunkLogOutcome,
    type PromoAnalysisBundleOutcome,
    type PromoUncoveredRange,
} from '@/background/openrouter/log-promo-analysis';
import {
    PROMO_DETECTION_PROMPT_VERSION,
    PROMO_DETECTION_SYSTEM_PROMPT,
} from '@/background/openrouter/promo-detection-system-prompt';
import { PromoDetectionStore } from '@/background/promo-detection-store';
import { defaultRegistry } from '@/background/providers/default-registry';
import {
    PROVIDER_ANALYSIS_FAILURE_CODE,
    type AnalyzeTranscriptResult,
} from '@/background/providers/llm-provider-adapter';
import { PrefsSyncStorage } from '@/background/storage/prefs-sync';
import browser from '@/shared/browser';
import { mergeCaptionSegmentsToTranscript } from '@/shared/captions/merge-transcript';
import { PROVIDER_AVAILABILITY } from '@/shared/chrome-prompt-api';
import { ANALYSIS_MODE } from '@/shared/constants';
import {
    DEBUG_LOG_EVENT,
    formatPromoBlockTimings,
} from '@/shared/debug-log-events';
import { toDebugLogModelName } from '@/shared/detection-models';
import {
    PROMO_DETECTION_SOURCE,
    TOPSKIP_MESSAGE,
    type CaptionsFromContentPayload,
    type LocalDetectionState,
    type TopSkipRuntimeMessage,
} from '@/shared/messages';

import type { ProviderRegistry } from '@/background/providers/provider-registry';
import type { Runtime } from 'webextension-polyfill/namespaces/runtime';

/**
 * Stable code logged for an unexpected BYOK analysis exception (never the
 * free-form provider error, which can embed a response body).
 */
const PROMO_ANALYSIS_FAILED_CODE = 'promo-analysis-failed';

/**
 * Model stand-in written before any adapter call has reported a model name.
 */
const BYOK_MODEL_UNKNOWN = 'unknown';

/**
 * Stable BYOK outcome kinds written to the debug log; never provider
 * text. `byok-run-ended` uses `Success` for both no-promo and promo results
 * (`parsedBlocks` distinguishes them).
 */
const BYOK_OUTCOME = {
    Success: 'success',
    TooLarge: 'too-large',
    ParseError: 'parse-error',
    AdapterError: 'adapter-error',
    Aborted: 'aborted',
    HostAccessRequired: 'host-access-required',
    UnsafeBlocks: 'unsafe-blocks',
} as const;

/**
 * Caption lines both halves of a rejected chunk carry.
 */
const RETRY_SPLIT_OVERLAP_LINES = 3;

/**
 * `host-access-check` outcome when the optional host grant is present.
 */
const HOST_ACCESS_GRANTED_OUTCOME = 'granted';

/**
 * Orchestrates LLM analysis after captions arrive; static API only.
 */
export class PromoAnalysis {
    /**
     * In-flight caption analysis per tab (abort + provider context).
     */
    private static readonly inflight = new Map<
        number,
        { videoId: string; abort: AbortController; providerId: string | null }
    >();

    /**
     * LLM adapters used for `analyzeTranscript` on this worker.
     */
    private static registry: ProviderRegistry = defaultRegistry;

    /**
     * Splits chunk user message on newlines into two halves for a bounded
     * `tooLarge` retry (non-recursive). The second half repeats the last lines
     * of the first, so a promo across the split comes back as overlapping
     * blocks that the merge joins.
     *
     * @param text - Chunk user message
     *
     * @returns Two halves or `null` if not splittable
     */
    private static splitTranscriptLinesInHalf(
        text: string,
    ): [string, string] | null {
        const lines = text.split('\n');
        if (lines.length < 2) {
            return null;
        }
        const mid = Math.ceil(lines.length / 2);
        // The first line is never repeated, so each half is smaller than the chunk.
        const overlap = Math.min(RETRY_SPLIT_OVERLAP_LINES, mid - 1);
        return [lines.slice(0, mid).join('\n'), lines.slice(mid - overlap).join('\n')];
    }

    /**
     * Caption time span covering the timed lines present in one chunk slice.
     *
     * @param chunkText - `[sec] text` lines
     *
     * @returns First and last caption seconds in the slice
     */
    private static timeRangeFromChunkText(chunkText: string): {
        startSec: number;
        endSec: number;
    } {
        const t = listTimedLinesFromMergedTranscript(chunkText);
        if (t.length === 0) {
            return { startSec: 0, endSec: 0 };
        }
        return {
            startSec: t[0]!.sec, // t.length === 0 returned above
            endSec: t[t.length - 1]!.sec,
        };
    }

    /**
     * Time range of timed caption lines after the last planned chunk (chunk-cap
     * tail), if any.
     *
     * @param mergedText - Full merged transcript
     * @param lastChunkLineEndIndex - Inclusive index of the last caption line
     *   included in the final planned chunk
     *
     * @returns First and last seconds of the dropped tail, or `null`
     */
    private static droppedTailRangeSec(
        mergedText: string,
        lastChunkLineEndIndex: number,
    ): { startSec: number; endSec: number } | null {
        const lines = listTimedLinesFromMergedTranscript(mergedText);
        const nextIdx = lastChunkLineEndIndex + 1;
        if (nextIdx >= lines.length) {
            return null;
        }
        const firstLine = lines[nextIdx];
        const lastLine = lines[lines.length - 1];
        if (firstLine === undefined || lastLine === undefined) {
            return null;
        }
        return { startSec: firstLine.sec, endSec: lastLine.sec };
    }

    /**
     * Maps an adapter outcome to a compact chunk log label.
     *
     * @param result - Adapter result
     *
     * @returns Log label
     */
    private static chunkOutcomeForLog(
        result: AnalyzeTranscriptResult,
    ): ChunkLogOutcome {
        // FIXME why not enum? I saw this magic strings in other places too
        if (result.ok) {
            return 'success';
        }
        if (result.tooLarge === true) {
            return 'too_large';
        }
        if (
            result.rawAssistant !== undefined
            && result.rawAssistant.length > 0
        ) {
            return 'parse_error';
        }
        return 'adapter_error';
    }

    /**
     * Separates a revoked optional grant from ordinary provider failures so
     * the run returns to setup-required without consuming remaining chunks.
     *
     * @param result - Provider result inspected before generic error handling.
     *
     * @returns Whether the provider host grant must be restored explicitly.
     */
    private static requiresProviderHostAccess(
        result: AnalyzeTranscriptResult,
    ): boolean {
        return (
            !result.ok
            && result.failureCode
                === PROVIDER_ANALYSIS_FAILURE_CODE.HostAccessRequired
        );
    }

    /**
     * Maps one adapter result to a stable outcome kind for `byok-chunk`:
     * never the free-form provider error (it never reads `error` or
     * `rawAssistant`, which can embed provider response text).
     *
     * @param result - Adapter result of the chunk call.
     *
     * @returns Stable outcome token.
     */
    private static byokChunkOutcomeForLog(
        result: AnalyzeTranscriptResult,
    ): string {
        if (result.ok) {
            return BYOK_OUTCOME.Success;
        }
        if (
            result.failureCode === PROVIDER_ANALYSIS_FAILURE_CODE.HostAccessRequired
        ) {
            return BYOK_OUTCOME.HostAccessRequired;
        }
        if (result.tooLarge === true) {
            return BYOK_OUTCOME.TooLarge;
        }
        if (result.kind === 'parse') {
            return BYOK_OUTCOME.ParseError;
        }
        if (result.kind === 'aborted') {
            return BYOK_OUTCOME.Aborted;
        }
        return BYOK_OUTCOME.AdapterError;
    }

    /**
     * Records the terminal BYOK metadata summary (no prompt/assistant text).
     *
     * @param input - Terminal run counters and stable outcome.
     * @param input.tabId - Source tab the run analyzed.
     * @param input.videoId - Video id analyzed.
     * @param input.provider - Provider id that ran the analysis.
     * @param input.model - Model name used for the run's chunk calls.
     * @param input.chunks - Total chunks planned for this run.
     * @param input.parsedBlocks - Total promo blocks parsed across chunks.
     * @param input.coverage - Fraction of the transcript covered.
     * @param input.uncovered - Number of uncovered ranges recorded.
     * @param input.blocks - Final merged promo blocks.
     * @param input.totalLatencyMs - Summed adapter call latency for the run.
     * @param input.outcome - Stable terminal outcome token.
     */
    private static recordByokRunEnded(input: {
        tabId: number;
        videoId: string;
        provider: string;
        model: string;
        chunks: number;
        parsedBlocks: number;
        coverage: number;
        uncovered: number;
        blocks: PromoBlock[];
        totalLatencyMs: number;
        outcome: string;
    }): void {
        DebugLog.record(
            DEBUG_LOG_EVENT.ByokRunEnded,
            {
                provider: input.provider,
                model: input.model,
                chunks: input.chunks,
                parsedBlocks: input.parsedBlocks,
                coverage: input.coverage,
                uncovered: input.uncovered,
                blocks: formatPromoBlockTimings(input.blocks),
                totalLatencyMs: Math.round(input.totalLatencyMs),
                outcome: input.outcome,
            },
            { tab: input.tabId, video: input.videoId },
        );
    }

    /**
     * Replaces the registry used for caption-triggered promo analysis.
     *
     * @param registry - Provider registry used for subsequent analysis runs
     */
    static setRegistry(registry: ProviderRegistry): void {
        PromoAnalysis.registry = registry;
    }

    /**
     * Aborts the in-flight LLM run for one tab, if any.
     *
     * @param tabId - Target tab whose current analysis should be aborted
     */
    static abortForTab(tabId: number): void {
        const inflight = PromoAnalysis.inflight.get(tabId);
        if (!inflight) {
            return;
        }
        inflight.abort.abort();
        PromoAnalysis.inflight.delete(tabId);
    }

    /**
     * Aborts the tab's run only if it analyzes this video, so a late message
     * about a video the tab left cannot stop the run that replaced it.
     *
     * @param tabId - Tab that navigated away.
     * @param videoId - Video the tab left.
     */
    static abortForTabVideo(tabId: number, videoId: string): void {
        if (PromoAnalysis.inflight.get(tabId)?.videoId === videoId) {
            PromoAnalysis.abortForTab(tabId);
        }
    }

    /**
     * Invalidates every tab-owned provider run before a global preference
     * transition can make an old same-video result look current again.
     */
    static abortAll(): void {
        for (const tabId of [...PromoAnalysis.inflight.keys()]) {
            PromoAnalysis.abortForTab(tabId);
        }
    }

    /**
     * Turns the own-key runs that a stopped worker left `analyzing` into
     * errors, so the popup offers Retry instead of waiting for a run that no
     * longer exists. Server mode states and the runs of this worker stay.
     *
     * @returns Promise that settles once every orphaned state is replaced.
     */
    static async failInterruptedRuns(): Promise<void> {
        await PromoDetectionStore.ready();
        const orphaned = PromoDetectionStore.entries().filter(([tabId, state]) => {
            return state.source === PROMO_DETECTION_SOURCE.LocalProvider
                && state.status === PROMO_DETECTION_STATUS.Analyzing
                && !PromoAnalysis.inflight.has(tabId);
        });
        await Promise.all(orphaned.map(([tabId, { videoId }]) => {
            return PromoDetectionStore.set(tabId, {
                videoId,
                status: PROMO_DETECTION_STATUS.Error,
                error: 'Analysis was interrupted',
                source: PROMO_DETECTION_SOURCE.LocalProvider,
            });
        }));
    }

    /**
     * Couples abort state with map identity so an old async continuation cannot
     * reclaim a tab after a same-video replacement has installed its owner.
     *
     * @param tabId - Tab whose provider run is being checked.
     * @param abort - Controller captured by the async continuation.
     *
     * @returns Whether the continuation still owns the live provider route.
     */
    private static isCurrentRun(
        tabId: number,
        abort: AbortController,
    ): boolean {
        return (
            !abort.signal.aborted
            && PromoAnalysis.inflight.get(tabId)?.abort === abort
        );
    }

    /**
     * Stops the runs that a model or provider change left outdated and asks
     * their tabs to analyze again. Adapters read the settings for every chunk,
     * so an old run would mix both models or end without a successor.
     *
     * @param isOutdated - Decides by the run's provider id, which is `null`
     *   until the run has read the preferences. Every run by default.
     */
    static restartRuns(
        isOutdated: (providerId: string | null) => boolean = () => true,
    ): void {
        for (const [tabId, run] of [...PromoAnalysis.inflight]) {
            if (isOutdated(run.providerId)) {
                PromoAnalysis.abortForTab(tabId);
                void PromoAnalysis.requestRetry(tabId);
            }
        }
    }

    /**
     * Restarts a tab's analysis the same way the popup's Retry button does.
     *
     * @param tabId - Tab whose run was stopped.
     *
     * @returns Promise that settles once the content script has been asked.
     */
    private static async requestRetry(tabId: number): Promise<void> {
        try {
            await browser.tabs.sendMessage(tabId, { type: TOPSKIP_MESSAGE.RETRY_ANALYSIS });
        } catch {
            // A tab without a content script asks again when it loads one.
        }
    }

    /**
     * Runs after successful captions from the watch content script (non-blocking
     * for the ack).
     *
     * @param sender - Message sender (must include `tab.id`)
     * @param payload - Successful captions payload
     */
    static onCaptionsReady(
        sender: Runtime.MessageSender,
        payload: Extract<CaptionsFromContentPayload, { ok: true }>,
    ): void {
        const tabId = sender.tab?.id;
        if (tabId === undefined) {
            return;
        }
        void PromoAnalysis.run(tabId, payload);
    }

    /**
     * End-to-end chunked promo detection for one tab’s merged transcript.
     *
     * @param tabId - Target tab
     * @param payload - Caption payload
     *
     * @returns Promise that settles when analysis finishes or aborts
     */
    private static async run(
        tabId: number,
        payload: Extract<CaptionsFromContentPayload, { ok: true }>,
    ): Promise<void> {
        const { videoId, languageCode, segments } = payload;

        PromoAnalysis.abortForTab(tabId);
        const abort = new AbortController();
        PromoAnalysis.inflight.set(tabId, {
            videoId,
            abort,
            providerId: null,
        });

        const runStartedAt = performance.now();

        // `let` widens the literal type to `string`.
        let runProvider = BYOK_MODEL_UNKNOWN;
        let runModel = BYOK_MODEL_UNKNOWN;

        const setStatus = async (
            state: Omit<LocalDetectionState, 'source'>,
        ): Promise<void> => {
            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                return;
            }
            await PromoDetectionStore.set(tabId, {
                ...state,
                source: PROMO_DETECTION_SOURCE.LocalProvider,
            });
        };

        try {
            await PrefsSyncStorage.ready();
            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                return;
            }
            const prefs = await PrefsSyncStorage.load();
            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                return;
            }
            if (!prefs.enabled || prefs.analysisMode !== ANALYSIS_MODE.Byok) {
                return;
            }

            const { providerId } = prefs;
            runProvider = providerId;
            DebugLog.record(
                DEBUG_LOG_EVENT.ByokRunStarted,
                { provider: providerId },
                { tab: tabId, video: videoId },
            );
            PromoAnalysis.inflight.set(tabId, {
                videoId,
                abort,
                providerId,
            });

            const adapter = PromoAnalysis.registry.get(providerId);
            if (!adapter) {
                await setStatus({
                    videoId,
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                });
                return;
            }

            const avail = await adapter.availability();
            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                return;
            }
            if (avail === PROVIDER_AVAILABILITY.UNAVAILABLE) {
                await setStatus({
                    videoId,
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                });
                return;
            }

            // The server's transcript limit, so a video Server mode would
            // analyze in full is never cut short here.
            const merged = mergeCaptionSegmentsToTranscript(
                segments,
                MAX_TRANSCRIPT_CHARACTER_COUNT,
            );
            if (segments.length === 0 || merged.text.trim().length === 0) {
                await setStatus({
                    videoId,
                    status: PROMO_DETECTION_STATUS.NoPromo,
                });
                return;
            }

            await setStatus({
                videoId,
                status: PROMO_DETECTION_STATUS.Analyzing,
            });
            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                return;
            }

            const planOptions = await adapter.chunkPlanOptions();
            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                return;
            }
            if (planOptions.budgetChars <= 0) {
                await setStatus({
                    videoId,
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                    error: 'LLM provider has no transcript budget',
                });
                return;
            }

            DebugLog.record(
                DEBUG_LOG_EVENT.HostAccessCheck,
                { provider: providerId, outcome: HOST_ACCESS_GRANTED_OUTCOME },
                { tab: tabId, video: videoId },
            );

            const plan = ChunkPlanner.buildChunkPlan(
                listTimedLinesFromMergedTranscript(merged.text),
                planOptions,
            );
            const uncoveredRanges: PromoUncoveredRange[] = [];
            if (merged.truncated) {
                uncoveredRanges.push({
                    startSec: merged.droppedStartSec,
                    endSec: merged.droppedEndSec,
                    kind: 'transcript_limit',
                });
            }
            if (plan.partialCoverage && plan.chunks.length > 0) {
                const last = plan.chunks[plan.chunks.length - 1];
                if (last !== undefined) {
                    const tail = PromoAnalysis.droppedTailRangeSec(
                        merged.text,
                        last.lineEndIndex,
                    );
                    if (tail !== null) {
                        uncoveredRanges.push({
                            startSec: tail.startSec,
                            endSec: tail.endSec,
                            kind: 'dropped_tail',
                        });
                    }
                }
            }

            // What the model was shown. It saw no captions outside this span, so
            // the server's bounds rules apply to own-key blocks too.
            const captionBounds = {
                transcriptStartSec: plan.chunks[0]?.startSec ?? 0,
                durationSec: segments.reduce(
                    (end, segment) => Math.max(end, segment.startSec + segment.durationSec),
                    0,
                ),
            } satisfies CaptionBounds;
            const baseParams = {
                videoId,
                languageCode,
                durationSec: captionBounds.durationSec,
                signal: abort.signal,
            };

            let mergedBlocks: PromoBlock[] = [];
            // The merged blocks that may reach the player and the popup.
            let promoBlocks: PromoBlock[] = [];
            let rejectedUnsafeBlock = false;
            const isSafe = (block: PromoBlock): boolean => {
                return PromoBlockBounds.isSafe(block, captionBounds);
            };
            let totalAdapterLatencyMs = 0;
            let totalAdapterCalls = 0;
            let succeededCalls = 0;
            let accountRejected = false;
            // Derived when read, so it cannot drift from the recorded gaps.
            const isPartialCoverage = (): boolean => {
                return uncoveredRanges.length > 0;
            };
            // Captions cut by the transcript limit or the chunk cap follow the
            // last chunk, so its upper edge is not the end of the video.
            const planReachesLastCaption = !plan.partialCoverage && !merged.truncated;
            let lastRawAssistant: string | null = null;
            const chunkCount = plan.chunks.length;

            const recordChunk = (input: {
                result: AnalyzeTranscriptResult;
                chunkIndex: number;
                startSec: number;
                endSec: number;
                chars: number;
                latencyMs: number;
            }): void => {
                if (input.result.ok) {
                    runModel = toDebugLogModelName(
                        providerId,
                        input.result.providerMeta.model,
                    );
                }
                let parsedBlocks: number | undefined;
                if (input.result.ok) {
                    parsedBlocks = input.result.hasPromo
                        ? input.result.blocks.length
                        : 0;
                }
                const status: number | null | undefined = input.result.ok
                    ? undefined
                    : input.result.status;
                DebugLog.record(
                    DEBUG_LOG_EVENT.ByokChunk,
                    {
                        provider: providerId,
                        model: runModel,
                        chunk: input.chunkIndex,
                        chunks: chunkCount,
                        startSec: input.startSec,
                        endSec: input.endSec,
                        chars: input.chars,
                        latencyMs: Math.round(input.latencyMs),
                        outcome: PromoAnalysis.byokChunkOutcomeForLog(
                            input.result,
                        ),
                        parsedBlocks,
                        status: status ?? undefined,
                    },
                    { tab: tabId, video: videoId },
                );
            };

            let providerHostAccessRequired = false;

            const stopForMissingProviderHostAccess = async (
                result: AnalyzeTranscriptResult,
            ): Promise<boolean> => {
                if (!PromoAnalysis.requiresProviderHostAccess(result)) {
                    return false;
                }
                providerHostAccessRequired = true;
                DebugLog.record(
                    DEBUG_LOG_EVENT.HostAccessCheck,
                    {
                        provider: providerId,
                        outcome: BYOK_OUTCOME.HostAccessRequired,
                    },
                    { tab: tabId, video: videoId },
                );
                await setStatus({
                    videoId,
                    status: PROMO_DETECTION_STATUS.NotConfigured,
                });
                return true;
            };

            // Makes one provider call. Returns whether the first attempt at a
            // chunk was too large, which the caller answers by splitting it.
            const processSlice = async (
                chunkText: string,
                chunkIndex: number,
                retryLabel: string | undefined,
                position: SlicePosition,
            ): Promise<boolean> => {
                const { startSec: cStart, endSec: cEnd } = PromoAnalysis.timeRangeFromChunkText(chunkText);
                const t0 = performance.now();
                const result = await adapter.analyzeTranscript({
                    ...baseParams,
                    transcript: chunkText,
                });
                if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                    return false;
                }
                const latencyMs = performance.now() - t0;
                totalAdapterCalls += 1;
                totalAdapterLatencyMs += latencyMs;

                recordChunk({
                    result,
                    chunkIndex,
                    startSec: cStart,
                    endSec: cEnd,
                    chars: chunkText.length,
                    latencyMs,
                });

                if (TOPSKIP_INCLUDE_DEV_LOCAL) {
                    if (result.ok) {
                        lastRawAssistant = result.rawAssistant;
                    } else if (result.rawAssistant !== undefined) {
                        lastRawAssistant = result.rawAssistant;
                    }

                    let parsedCount: number | undefined;
                    if (result.ok && result.hasPromo) {
                        parsedCount = result.blocks.length;
                    } else if (result.ok && !result.hasPromo) {
                        parsedCount = 0;
                    }

                    logChunkPromoEntry({
                        chunkIndex,
                        chunkCount,
                        chunkStartSec: cStart,
                        chunkEndSec: cEnd,
                        chunkChars: chunkText.length,
                        promptVersion: PROMO_DETECTION_PROMPT_VERSION,
                        chunkText,
                        chunkTextMaxChars: LOG_CHUNK_TEXT_MAX_CHARS,
                        rawAssistant: result.ok
                            ? result.rawAssistant
                            : (result.rawAssistant ?? null),
                        rawAssistantMaxChars: LOG_RAW_ASSISTANT_MAX_CHARS,
                        adapterLatencyMs: latencyMs,
                        outcome: PromoAnalysis.chunkOutcomeForLog(result),
                        parsedBlockCount: parsedCount,
                        retryLabel,
                    });
                }

                if (await stopForMissingProviderHostAccess(result)) {
                    return false;
                }
                if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                    return false;
                }

                if (!result.ok) {
                    if (result.tooLarge === true && retryLabel === undefined) {
                        return true;
                    }
                    // The other slices still yield skips, but this span stays
                    // unchecked and the result must say so.
                    accountRejected ||= result.accountRejected === true;
                    uncoveredRanges.push({
                        startSec: cStart,
                        endSec: cEnd,
                        kind: 'failed_chunk',
                    });
                    return false;
                }
                succeededCalls += 1;

                if (!result.hasPromo) {
                    return false;
                }

                const filtered = ChunkMerge.filterPromoBlocksForSlice(
                    result.blocks,
                    { startSec: cStart, endSec: cEnd, ...position },
                    CHUNK_BLOCK_TOLERANCE_SEC,
                ).map((block) => PromoBlockBounds.clampEnd(block, captionBounds.durationSec));
                // Dropped before merging, so one bad block cannot swallow the
                // good ones around it.
                const safe = filtered.filter(isSafe);
                rejectedUnsafeBlock ||= safe.length < filtered.length;
                mergedBlocks = mergePromoBlocksWithGap(
                    [...mergedBlocks, ...safe],
                    BLOCK_MERGE_GAP_SEC,
                );
                // Merging can join safe blocks into one that is not.
                promoBlocks = mergedBlocks.filter(isSafe);

                // The stored status stays `Analyzing` until the run ends, so
                // the popup never shows an unfinished run as a finished result.
                try {
                    await browser.tabs.sendMessage(tabId, {
                        type: TOPSKIP_MESSAGE.PROMO_BLOCKS_DETECTED,
                        source: PROMO_DETECTION_SOURCE.LocalProvider,
                        videoId,
                        promoBlocks,
                        partialCoverage: isPartialCoverage(),
                    } satisfies TopSkipRuntimeMessage);
                } catch {
                    // tab closed
                }
                return false;
            };

            for (let i = 0; i < plan.chunks.length; i += 1) {
                const chunk = plan.chunks[i];
                if (chunk !== undefined) {
                    if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                        return;
                    }

                    const startsTranscript = i === 0;
                    const endsTranscript = planReachesLastCaption
                        && i === plan.chunks.length - 1;
                    const tooLarge = await processSlice(chunk.text, i, undefined, {
                        startsTranscript,
                        endsTranscript,
                    });
                    if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                        return;
                    }
                    if (providerHostAccessRequired) {
                        return;
                    }

                    if (tooLarge) {
                        const halves = PromoAnalysis.splitTranscriptLinesInHalf(
                            chunk.text,
                        );
                        if (halves === null) {
                            uncoveredRanges.push({
                                startSec: chunk.startSec,
                                endSec: chunk.endSec,
                                kind: 'irreducible_line',
                            });
                            DevConsole.warn(
                                '[TopSkip] irreducible_chunk: single line exceeds budget',
                                { chunkIndex: i },
                            );
                        } else {
                            const [aText, bText] = halves;
                            await processSlice(aText, i, 'retry-split-a', {
                                startsTranscript,
                                endsTranscript: false,
                            });
                            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                                return;
                            }
                            if (providerHostAccessRequired) {
                                return;
                            }
                            if (accountRejected) {
                                uncoveredRanges.push({
                                    ...PromoAnalysis.timeRangeFromChunkText(bText),
                                    kind: 'not_sent',
                                });
                            } else {
                                await processSlice(bText, i, 'retry-split-b', {
                                    startsTranscript: false,
                                    endsTranscript,
                                });
                                if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                                    return;
                                }
                                if (providerHostAccessRequired) {
                                    return;
                                }
                            }
                        }
                    }

                    if (accountRejected) {
                        const nextChunk = plan.chunks[i + 1];
                        const lastChunk = plan.chunks.at(-1);
                        if (nextChunk !== undefined && lastChunk !== undefined) {
                            uncoveredRanges.push({
                                startSec: nextChunk.startSec,
                                endSec: lastChunk.endSec,
                                kind: 'not_sent',
                            });
                        }
                        break;
                    }
                }
            }

            if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                return;
            }

            const totalWallClockMs = performance.now() - runStartedAt;
            // A chunk retried in two halves is two calls, so only a run without
            // any successful call has failed. Blocks that were all unsafe leave
            // nothing to deliver either, and "nothing to skip" would be false.
            const everyCallFailed = plan.chunks.length > 0 && succeededCalls === 0;
            const onlyUnsafeBlocks = promoBlocks.length === 0
                && (rejectedUnsafeBlock || mergedBlocks.length > 0);
            // The planner only sees the captions the transcript limit kept.
            const coverage = plan.coverageFraction
                * (merged.truncated ? merged.keptTextFraction : 1);

            const logBundle = (outcome: PromoAnalysisBundleOutcome): void => {
                if (!TOPSKIP_INCLUDE_DEV_LOCAL) {
                    return;
                }
                LogPromoAnalysis.logAnalysisBundle(
                    buildPromoAnalysisLogBundle({
                        videoId,
                        languageCode,
                        segmentCount: segments.length,
                        maxTranscriptChars: MAX_TRANSCRIPT_CHARACTER_COUNT,
                        mergedText: merged.text,
                        mergedTruncated: merged.truncated,
                        providerId,
                        model: runModel,
                        rawAssistant: lastRawAssistant,
                        outcome,
                        chunkedMeta: {
                            promptVersion: PROMO_DETECTION_PROMPT_VERSION,
                            systemPromptFull: PROMO_DETECTION_SYSTEM_PROMPT,
                            plannedBudgetChars: planOptions.budgetChars,
                            overlapSec: plan.overlapSec,
                            totalChunks: plan.chunks.length,
                            totalAdapterCalls,
                            coverageFraction: coverage,
                            partialCoverage: isPartialCoverage(),
                            uncoveredRanges:
                                uncoveredRanges.length > 0
                                    ? uncoveredRanges
                                    : undefined,
                            totalAdapterLatencyMs,
                            totalWallClockMs,
                            globalTruncated: merged.truncated,
                            mergedTextLogMaxChars: LOG_MERGED_TEXT_MAX_CHARS,
                        },
                    }),
                );
            };
            const recordRunEnded = (outcome: string): void => {
                PromoAnalysis.recordByokRunEnded({
                    tabId,
                    videoId,
                    provider: providerId,
                    model: runModel,
                    chunks: plan.chunks.length,
                    parsedBlocks: promoBlocks.length,
                    coverage,
                    uncovered: uncoveredRanges.length,
                    blocks: promoBlocks,
                    totalLatencyMs: totalAdapterLatencyMs,
                    outcome,
                });
            };

            if (everyCallFailed || onlyUnsafeBlocks) {
                const error = everyCallFailed
                    ? 'All transcript chunks failed'
                    : 'The model returned only unsafe promo blocks';
                await setStatus({
                    videoId,
                    status: PROMO_DETECTION_STATUS.Error,
                    error,
                    partialCoverage: isPartialCoverage(),
                });
                if (!PromoAnalysis.isCurrentRun(tabId, abort)) {
                    return;
                }
                logBundle({ type: 'adapter_error', error });
                recordRunEnded(
                    everyCallFailed
                        ? BYOK_OUTCOME.AdapterError
                        : BYOK_OUTCOME.UnsafeBlocks,
                );
                return;
            }

            if (promoBlocks.length === 0) {
                logBundle({ type: 'no_promo' });
                recordRunEnded(BYOK_OUTCOME.Success);
                await setStatus({
                    videoId,
                    status: PROMO_DETECTION_STATUS.NoPromo,
                    partialCoverage: isPartialCoverage(),
                });
                return;
            }

            logBundle({ type: 'promo_blocks', blocks: promoBlocks });
            recordRunEnded(BYOK_OUTCOME.Success);
            await setStatus({
                videoId,
                status: PROMO_DETECTION_STATUS.Detected,
                promoBlocks,
                partialCoverage: isPartialCoverage(),
            });
        } catch (e) {
            if (
                !PromoAnalysis.isCurrentRun(tabId, abort)
                || (e instanceof DOMException && e.name === 'AbortError')
            ) {
                return;
            }
            const msg = e instanceof Error ? e.message : String(e);
            if (TOPSKIP_INCLUDE_DEV_LOCAL) {
                console.error('[TopSkip] Promo analysis failed', msg);
            } else {
                console.error(
                    '[TopSkip] Promo analysis failed',
                    PROMO_ANALYSIS_FAILED_CODE,
                );
            }
            DebugLog.record(
                DEBUG_LOG_EVENT.ByokRunEnded,
                {
                    provider: runProvider,
                    model: runModel,
                    outcome: BYOK_OUTCOME.AdapterError,
                },
                { tab: tabId, video: videoId },
            );
            await setStatus({
                videoId,
                status: PROMO_DETECTION_STATUS.Error,
                error: msg,
            });
        } finally {
            const cur = PromoAnalysis.inflight.get(tabId);
            if (cur?.abort === abort) {
                PromoAnalysis.inflight.delete(tabId);
            }
        }
    }
}
