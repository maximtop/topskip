/**
 * @file Persists and validates OpenRouter connection settings in
 * `browser.storage.local`, including the legacy-to-`customModels` migration.
 */

import * as v from 'valibot';

import browser from '@/shared/browser';
import { STORAGE_KEY_OPENROUTER } from '@/shared/constants';
import { isOpenRouterBuiltinModelSlug, OPENROUTER_DEFAULT_MODEL_SLUG } from '@/shared/openrouter-model-presets';

/**
 * Persisted OpenRouter / LLM settings (`browser.storage.local`, background
 * only).
 */
export interface OpenRouterConfig {
    /**
     * Raw OpenRouter API key, or empty string when not configured.
     */
    apiKey: string;

    /**
     * Older installs stored an empty slug for the preselected preset.
     */
    model: string;

    /**
     * User-added model slugs (not built-in presets); deduped, order preserved.
     */
    customModels: string[];
}

const openRouterConfigSchema = v.object({
    apiKey: v.string(),
    model: v.string(),
    customModels: v.fallback(v.array(v.string()), []),
});

/**
 * Namespace for OpenRouter config storage; not instantiable.
 */
export class OpenRouterStorage {
    /**
     * Defaults used when storage is missing or corrupt.
     */
    private static readonly defaultConfig: OpenRouterConfig = {
        apiKey: '',
        model: OPENROUTER_DEFAULT_MODEL_SLUG,
        customModels: [],
    };

    /**
     * Parses stored JSON with Valibot; throws on invalid shape.
     *
     * @param raw - Untrusted value from `browser.storage.local`
     *
     * @returns Validated config
     */
    private static parseStored(raw: unknown): OpenRouterConfig {
        const config = v.parse(openRouterConfigSchema, raw);
        return config.model === '' ? { ...config, model: OPENROUTER_DEFAULT_MODEL_SLUG } : config;
    }

    /**
     * Ensures the active custom-only `model` slug appears in `customModels` for
     * older stored rows before either consumer resolves a selection.
     *
     * @param c - Parsed config
     *
     * @returns Normalized config, retaining identity when no migration is needed
     */
    private static withLegacyModel(
        c: OpenRouterConfig,
    ): OpenRouterConfig {
        const modelTrimmed = c.model.trim();
        if (
            modelTrimmed.length === 0
            || isOpenRouterBuiltinModelSlug(modelTrimmed)
            || c.customModels.includes(modelTrimmed)
        ) {
            return c;
        }
        return {
            ...c,
            customModels: [...c.customModels, modelTrimmed],
        };
    }

    /**
     * Preference reads need the same catalog as settings without triggering provider writes.
     */
    static async loadCustomModelSlugs(): Promise<string[]> {
        const result = await browser.storage.local.get(STORAGE_KEY_OPENROUTER);
        const parsed = v.safeParse(openRouterConfigSchema, result[STORAGE_KEY_OPENROUTER]);
        return parsed.success ? OpenRouterStorage.withLegacyModel(parsed.output).customModels : [];
    }

    /**
     * Reads config from storage, repairs corrupt rows to defaults.
     *
     * @returns Current OpenRouter config
     */
    static async load(): Promise<OpenRouterConfig> {
        const result = await browser.storage.local.get(STORAGE_KEY_OPENROUTER);
        const raw = result[STORAGE_KEY_OPENROUTER];
        if (raw === undefined) {
            return { ...OpenRouterStorage.defaultConfig };
        }
        try {
            const parsed = OpenRouterStorage.parseStored(raw);
            const next = OpenRouterStorage.withLegacyModel(parsed);
            if (next !== parsed) {
                await OpenRouterStorage.save(next);
            }
            return next;
        } catch {
            await browser.storage.local.set({
                [STORAGE_KEY_OPENROUTER]: {
                    ...OpenRouterStorage.defaultConfig,
                },
            });
            return { ...OpenRouterStorage.defaultConfig };
        }
    }

    /**
     * Persists config after validation.
     *
     * @param config - Config to save
     *
     * @returns Promise that resolves when storage write completes
     */
    static async save(config: OpenRouterConfig): Promise<void> {
        const c = v.parse(openRouterConfigSchema, config);
        await browser.storage.local.set({ [STORAGE_KEY_OPENROUTER]: c });
    }

    /**
     * Masks API keys for display in the options UI.
     *
     * @param apiKey - Raw API key from storage
     *
     * @returns Masked key for UI (`****last4`) or `null` if empty
     */
    static maskApiKey(apiKey: string): string | null {
        if (apiKey.length === 0) {
            return null;
        }
        if (apiKey.length <= 4) {
            return '****';
        }
        return `****${apiKey.slice(-4)}`;
    }
}
