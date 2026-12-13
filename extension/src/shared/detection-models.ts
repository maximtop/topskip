/**
 * @file Builds the catalog of detection models offered to users: built-in
 * presets per provider plus user-added OpenRouter slugs.
 */

import { CHROME_PROMPT_API_MODEL_NAME } from '@/shared/chrome-prompt-api';
import {
    OPENROUTER_DEFAULT_MODEL_SLUG,
    OPENROUTER_MODEL_PRESETS,
} from '@/shared/openrouter-model-presets';
import {
    PROVIDER_ID,
    PROVIDER_LABEL,
    type ProviderId,
} from '@/shared/providers';

/**
 * Model option shown to users while keeping provider routing metadata hidden.
 */
export interface DetectionModel {
    /**
     * Stable provider-prefixed identifier persisted as the active model.
     */
    id: string;

    /**
     * User-facing model name shown in selection UI.
     */
    label: string;

    /**
     * Provider this model routes through.
     */
    providerId: ProviderId;

    /**
     * User-facing name of the provider this model routes through.
     */
    providerLabel: string;

    /**
     * Provider-native model name (not the prefixed id) sent in requests.
     */
    modelName: string;

    /**
     * Whether using this model requires a configured provider connection.
     */
    requiresConnection: boolean;
}

/**
 * Initial OpenAI presets exposed by model-first settings.
 */
export const OPENAI_MODEL_PRESETS = [
    { value: 'gpt-5.2', label: 'GPT-5.2' },
    { value: 'gpt-5-mini', label: 'GPT-5 mini' },
    { value: 'gpt-5-nano', label: 'GPT-5 nano' },
] as const;

/**
 * Prefixes OpenRouter slugs so active model IDs are provider-unique.
 *
 * @param slug - OpenRouter model slug.
 *
 * @returns Stable model-first ID.
 */
export function buildOpenRouterModelId(slug: string): string {
    return `${PROVIDER_ID.OpenRouter}:${slug}`;
}

/**
 * Prefixes OpenAI model names so active model IDs are provider-unique.
 *
 * @param model - OpenAI model name.
 *
 * @returns Stable model-first ID.
 */
export function buildOpenAiModelId(model: string): string {
    return `${PROVIDER_ID.OpenAI}:${model}`;
}

/**
 * Stable ID for Chrome's built-in Gemini Nano model.
 */
export const CHROME_BUILTIN_MODEL_ID = `${PROVIDER_ID.ChromePromptApi}:gemini-nano`;

/**
 * Default active model for new or repaired installations.
 */
export const DEFAULT_DETECTION_MODEL_ID = buildOpenRouterModelId(
    OPENROUTER_DEFAULT_MODEL_SLUG,
);

/**
 * Previously selected presets remain safe to identify in logs across build changes.
 */
function getAllPresets(): DetectionModel[] {
    return [
        ...OPENROUTER_MODEL_PRESETS.map((model) => ({
            id: buildOpenRouterModelId(model.value),
            label: model.label,
            providerId: PROVIDER_ID.OpenRouter,
            providerLabel: PROVIDER_LABEL.OpenRouter,
            modelName: model.value,
            requiresConnection: true,
        })),
        ...OPENAI_MODEL_PRESETS.map((model) => ({
            id: buildOpenAiModelId(model.value),
            label: model.label,
            providerId: PROVIDER_ID.OpenAI,
            providerLabel: PROVIDER_LABEL.OpenAI,
            modelName: model.value,
            requiresConnection: true,
        })),
        {
            id: CHROME_BUILTIN_MODEL_ID,
            label: CHROME_PROMPT_API_MODEL_NAME,
            providerId: PROVIDER_ID.ChromePromptApi,
            providerLabel: PROVIDER_LABEL.ChromeBuiltIn,
            modelName: 'gemini-nano',
            requiresConnection: false,
        },
    ];
}

/**
 * Keep the diagnostics allowlist independent of the providers available for selection.
 *
 * @param includeChrome - Whether this build can run the local provider.
 *
 * @returns Ordered model catalog.
 */
export function getBuiltinDetectionModels(
    includeChrome: boolean = TOPSKIP_INCLUDE_CHROME_BUILTIN,
): DetectionModel[] {
    const presets = getAllPresets();
    return includeChrome ? presets : presets.filter((model) => model.id !== CHROME_BUILTIN_MODEL_ID);
}

/**
 * Full catalog with user-added OpenRouter models appended after built-ins.
 *
 * @param customOpenRouterModels - Saved custom OpenRouter slugs.
 *
 * @returns Ordered model catalog.
 */
export function getDetectionModels(
    customOpenRouterModels: string[],
): DetectionModel[] {
    const builtins = getBuiltinDetectionModels();
    const seen = new Set(builtins.map((model) => model.id));
    const custom = customOpenRouterModels.flatMap((slug) => {
        const id = buildOpenRouterModelId(slug);
        if (seen.has(id)) {
            return [];
        }
        seen.add(id);
        return [
            {
                id,
                label: slug,
                providerId: PROVIDER_ID.OpenRouter,
                providerLabel: PROVIDER_LABEL.OpenRouter,
                modelName: slug,
                requiresConnection: true,
            },
        ];
    });
    return [...builtins, ...custom];
}

/**
 * Resolves a stored active model ID, falling back to a valid default.
 *
 * @param modelId - Stored or incoming active model ID.
 * @param customOpenRouterModels - Saved custom OpenRouter slugs.
 *
 * @returns Matching model or default model.
 */
export function resolveDetectionModel(
    modelId: string,
    customOpenRouterModels: string[],
): DetectionModel | null {
    return (
        getDetectionModels(customOpenRouterModels).find(
            (model) => model.id === modelId,
        )
        ?? getBuiltinDetectionModels().find(
            (model) => model.id === DEFAULT_DETECTION_MODEL_ID,
        )
        ?? null
    );
}

/**
 * Stand-in written to diagnostics for a model id that is not a built-in
 * preset: custom or fine-tuned slugs can embed organisation names.
 */
export const DEBUG_LOG_CUSTOM_MODEL_ID = 'custom';

/**
 * Whether a model id is one of the built-in presets of the given provider.
 *
 * @param providerId - Provider the model is configured for.
 * @param modelId - Provider-prefixed model id.
 *
 * @returns `true` only for a shipped preset of that provider.
 */
export function isPresetModelId(providerId: string, modelId: string): boolean {
    return getAllPresets().some(
        (model) => model.providerId === providerId && model.id === modelId,
    );
}

/**
 * Model id as it may appear in the debug log: verbatim for presets, the
 * custom stand-in for everything else.
 *
 * @param providerId - Provider the model is configured for.
 * @param modelId - Provider-prefixed model id.
 *
 * @returns Loggable model id.
 */
export function toDebugLogModelId(providerId: string, modelId: string): string {
    return isPresetModelId(providerId, modelId)
        ? modelId
        : DEBUG_LOG_CUSTOM_MODEL_ID;
}

/**
 * Provider-native model name as it may appear in the debug log: verbatim for
 * a shipped preset of that provider, the custom stand-in otherwise (custom or
 * fine-tuned names can embed an organisation name).
 *
 * @param providerId - Provider that produced the model name.
 * @param modelName - Provider-native model name (not the prefixed id).
 *
 * @returns Loggable model name.
 */
export function toDebugLogModelName(
    providerId: string,
    modelName: string,
): string {
    const preset = getAllPresets().some(
        (model) => model.providerId === providerId && model.modelName === modelName,
    );
    return preset ? modelName : DEBUG_LOG_CUSTOM_MODEL_ID;
}
