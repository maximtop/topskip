/**
 * @file OpenAI Responses API adapter behind the `LlmProviderAdapter`
 * interface for model-first cloud promo detection.
 */

import { REMOTE_MODEL_CHUNK_PLAN_OPTIONS } from '@topskip/common/promo-chunking-config';

import { callOpenAiResponse } from '@/background/openai/openai-client';
import { parseLlmPromoResponse } from '@/background/openrouter/parse-llm-promo-response';
import { PROMO_DETECTION_SYSTEM_PROMPT } from '@/background/openrouter/promo-detection-system-prompt';
import { ProviderHostAccess } from '@/background/permissions/provider-host-access';
import {
    PROVIDER_ANALYSIS_FAILURE_CODE,
    PROVIDER_AVAILABILITY,
    PROVIDER_HOST_ACCESS_REQUIRED_ERROR,
    PROVIDER_HTTP_STATUS,
    PROVIDER_ID,
    type AnalyzeTranscriptParams,
    type AnalyzeTranscriptResult,
    type LlmProviderAdapter,
    type ProviderAvailability,
} from '@/background/providers/llm-provider-adapter';
import { OpenAiStorage } from '@/background/storage/openai-storage';

import type { ChunkPlanOptions } from '@topskip/common/promo-chunk-planner';

/**
 * Wording that marks a request as too big for the model.
 */
const TOO_LARGE_ERROR_PATTERN = /context|length|token|maximum|too large/i;

/**
 * A 429 is usually a rate limit, and a token rate limit mentions tokens too, so
 * only an explicit size error makes it worth splitting the chunk.
 */
const RATE_LIMITED_TOO_LARGE_ERROR_PATTERN = /request too large/i;

/**
 * OpenAI Responses API adapter for model-first cloud detection.
 */
export class OpenAiAdapter implements LlmProviderAdapter {
    /**
     * Provider id literal for prefs and messaging.
     */
    readonly id = PROVIDER_ID.OpenAI;

    /**
     * Human label for model metadata and connection rows.
     */
    readonly displayName = 'OpenAI';

    /**
     * Plans with the shared remote-model options, so a long transcript is
     * covered by the same chunks as in Server mode instead of one oversized
     * request.
     *
     * @returns Shared remote-model plan options.
     */
    chunkPlanOptions(): Promise<ChunkPlanOptions> {
        return Promise.resolve(REMOTE_MODEL_CHUNK_PLAN_OPTIONS);
    }

    /**
     * Checks OpenAI configuration and its independent optional host grant.
     *
     * @returns Current provider availability.
     */
    async availability(): Promise<ProviderAvailability> {
        const config = await OpenAiStorage.load();
        if (config.apiKey.length === 0 || config.model.length === 0) {
            return PROVIDER_AVAILABILITY.UNAVAILABLE;
        }
        const hasHostAccess = await ProviderHostAccess.isGranted(this.id);
        return hasHostAccess
            ? PROVIDER_AVAILABILITY.AVAILABLE
            : PROVIDER_AVAILABILITY.UNAVAILABLE;
    }

    /**
     * Rechecks the optional grant immediately before the OpenAI request and
     * parses the standard promo JSON response.
     *
     * @param params - Transcript and context.
     *
     * @returns Detection result or error.
     */
    async analyzeTranscript(
        params: AnalyzeTranscriptParams,
    ): Promise<AnalyzeTranscriptResult> {
        const config = await OpenAiStorage.load();
        if (config.apiKey.length === 0 || config.model.length === 0) {
            return { ok: false, error: 'OpenAI is not configured' };
        }

        const hasHostAccess = await ProviderHostAccess.isGranted(this.id);
        if (!hasHostAccess) {
            return {
                ok: false,
                failureCode:
                    PROVIDER_ANALYSIS_FAILURE_CODE.HostAccessRequired,
                error: PROVIDER_HOST_ACCESS_REQUIRED_ERROR,
            };
        }

        const llm = await callOpenAiResponse({
            apiKey: config.apiKey,
            model: config.model,
            instructions: PROMO_DETECTION_SYSTEM_PROMPT,
            input: params.transcript,
            signal: params.signal,
        });
        if (!llm.ok) {
            const tooLargePattern = llm.status === PROVIDER_HTTP_STATUS.TooManyRequests
                ? RATE_LIMITED_TOO_LARGE_ERROR_PATTERN
                : TOO_LARGE_ERROR_PATTERN;
            return {
                ok: false,
                error: llm.error,
                tooLarge: tooLargePattern.test(llm.error),
                accountRejected: llm.status === PROVIDER_HTTP_STATUS.Unauthorized,
                status: llm.status,
                kind: llm.kind,
            };
        }

        const parsed = parseLlmPromoResponse(
            llm.rawContent,
            params.durationSec,
        );
        if (!parsed.ok) {
            return {
                ok: false,
                error: parsed.error,
                rawAssistant: llm.rawContent,
                status: null,
                kind: 'parse',
            };
        }

        const meta = { id: this.id, model: config.model };
        if (!parsed.hasPromo) {
            return {
                ok: true,
                hasPromo: false,
                providerMeta: meta,
                rawAssistant: llm.rawContent,
            };
        }

        return {
            ok: true,
            hasPromo: true,
            blocks: parsed.blocks,
            providerMeta: meta,
            rawAssistant: llm.rawContent,
        };
    }
}
