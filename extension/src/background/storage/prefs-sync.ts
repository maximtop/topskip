/**
 * @file Owns reading, validating, repairing and writing user preferences in
 * `browser.storage.local`; the only module that touches that key.
 */

import * as v from 'valibot';

import { PrefsBroadcast } from '@/background/messaging/broadcast-prefs-updated';
import { PrefsPortHub } from '@/background/messaging/prefs-port-hub';
import { BackgroundStorageAccess } from '@/background/storage/background-storage-access';
import { OpenRouterStorage } from '@/background/storage/openrouter-storage';
import browser from '@/shared/browser';
import {
    ANALYSIS_MODE,
    DEFAULT_PROVIDER_ID,
    STORAGE_KEY_PREFS,
    THEME_PREFERENCE,
    userPreferencesSchema,
    type UserPreferences,
} from '@/shared/constants';
import {
    buildOpenRouterModelId,
    CHROME_BUILTIN_MODEL_ID,
    DEFAULT_DETECTION_MODEL_ID,
    isPresetModelId,
    resolveDetectionModel,
} from '@/shared/detection-models';
import { PROVIDER_ID } from '@/shared/providers';

/**
 * Namespace for `browser.storage.local` prefs (query + command); not
 * instantiable.
 */
export class PrefsSyncStorage {
    /**
     * Fallback prefs when storage is empty or repaired.
     */
    private static readonly defaultPrefs: UserPreferences = {
        enabled: true,
        providerId: DEFAULT_PROVIDER_ID,
        activeModelId: DEFAULT_DETECTION_MODEL_ID,
        analysisMode: ANALYSIS_MODE.Server,
        theme: THEME_PREFERENCE.System,
    };

    /**
     * Single-flight guard for one-time storage listener wiring.
     */
    private static initPromise: Promise<void> | null = null;

    /**
     * Resolve legacy and custom selections separately from schema validation so a
     * catalog read failure cannot be mistaken for corrupt preferences.
     *
     * @param raw Stored row before schema defaults.
     * @param parsed Validated preferences.
     */
    private static async resolveStoredPrefs(
        raw: unknown,
        parsed: UserPreferences,
    ): Promise<{ prefs: UserPreferences; replacedChrome: boolean }> {
        const rawActiveModelId = PrefsSyncStorage.readRawActiveModelId(raw);
        const activeModelId = rawActiveModelId !== undefined && rawActiveModelId.length > 0
            ? rawActiveModelId
            : PrefsSyncStorage.legacyProviderToModelId(parsed.providerId);
        const needsCatalog = activeModelId.startsWith(`${PROVIDER_ID.OpenRouter}:`)
            && !isPresetModelId(PROVIDER_ID.OpenRouter, activeModelId);
        const slugs = needsCatalog ? await OpenRouterStorage.loadCustomModelSlugs() : [];
        const model = resolveDetectionModel(activeModelId, slugs);
        const providerId = model?.providerId
            ?? PrefsSyncStorage.providerIdFromModelId(activeModelId);
        const prefs = {
            enabled: parsed.enabled,
            providerId,
            activeModelId: model?.id ?? activeModelId,
            analysisMode: parsed.analysisMode,
            theme: parsed.theme,
        };
        // Both explicit and legacy selections pass through the build's selectable catalog.
        const replacedChrome = activeModelId === CHROME_BUILTIN_MODEL_ID && prefs.activeModelId !== activeModelId;
        return { prefs, replacedChrome };
    }

    /**
     * Reads the stored active model before Valibot fallback hides whether a
     * legacy row had no model-first field.
     *
     * @param raw Untrusted storage value.
     *
     * @returns Raw active model id when present.
     */
    private static readRawActiveModelId(raw: unknown): string | undefined {
        if (
            raw === null
            || typeof raw !== 'object'
            || !('activeModelId' in raw)
            || typeof raw.activeModelId !== 'string'
        ) {
            return undefined;
        }
        return raw.activeModelId;
    }

    /**
     * Checks whether the untrusted storage row already matches normalized prefs.
     *
     * @param raw Previous storage value.
     * @param prefs Normalized preferences.
     *
     * @returns Whether a repair write is unnecessary.
     */
    private static storedPrefsMatch(
        raw: unknown,
        prefs: UserPreferences,
    ): boolean {
        return (
            raw !== null
            && typeof raw === 'object'
            && 'enabled' in raw
            && 'providerId' in raw
            && 'activeModelId' in raw
            && 'analysisMode' in raw
            && 'theme' in raw
            && raw.enabled === prefs.enabled
            && raw.providerId === prefs.providerId
            && raw.activeModelId === prefs.activeModelId
            && raw.analysisMode === prefs.analysisMode
            && raw.theme === prefs.theme
        );
    }

    /**
     * Legacy provider-only prefs need a model ID so model-first UI has a
     * stable selection after upgrade.
     *
     * @param providerId Legacy provider id.
     *
     * @returns Equivalent default model id.
     */
    private static legacyProviderToModelId(providerId: string): string {
        if (providerId === PROVIDER_ID.ChromePromptApi) {
            return CHROME_BUILTIN_MODEL_ID;
        }
        return DEFAULT_DETECTION_MODEL_ID;
    }

    /**
     * Custom model IDs may not resolve without provider-specific storage, but
     * their prefix still preserves runtime routing.
     *
     * @param modelId Stored active model id.
     *
     * @returns Provider route inferred from the model id.
     */
    private static providerIdFromModelId(modelId: string): string {
        if (modelId.startsWith(`${PROVIDER_ID.OpenAI}:`)) {
            return PROVIDER_ID.OpenAI;
        }
        if (modelId.startsWith(`${PROVIDER_ID.ChromePromptApi}:`)) {
            return PROVIDER_ID.ChromePromptApi;
        }
        return PROVIDER_ID.OpenRouter;
    }

    /**
     * Query: reads preferences from `browser.storage.local`, repairing corrupt
     * data to defaults.
     *
     * @returns The current preferences, or defaults after a repair write.
     */
    static async load(): Promise<UserPreferences> {
        const result = await browser.storage.local.get(STORAGE_KEY_PREFS);
        const raw = result[STORAGE_KEY_PREFS];
        if (raw === undefined) {
            return PrefsSyncStorage.defaultPrefs;
        }
        const parsed = v.safeParse(userPreferencesSchema, raw);
        if (!parsed.success) {
            await PrefsSyncStorage.save(PrefsSyncStorage.defaultPrefs);
            return PrefsSyncStorage.defaultPrefs;
        }
        const { prefs, replacedChrome } = await PrefsSyncStorage.resolveStoredPrefs(raw, parsed.output);
        // A failed upgrade write must never replace valid settings with defaults.
        const repaired = await PrefsSyncStorage.repairIfChanged(raw, prefs).catch(() => false);
        if (repaired && replacedChrome) {
            PrefsPortHub.broadcastPrefsUpdate(prefs);
            // A failed tab query must never reset preferences that were already repaired.
            await PrefsBroadcast.sendUpdatedToAllTabs(prefs).catch(() => undefined);
        }
        return prefs;
    }

    /**
     * Check the persisted selection before normal catalog fallback hides the
     * deleted ID and prevents notification of open tabs and settings pages.
     *
     * @param slug Custom entry already removed from the provider catalog.
     */
    static async repairRemovedModel(slug: string): Promise<void> {
        await PrefsSyncStorage.ready();
        const result = await browser.storage.local.get(STORAGE_KEY_PREFS);
        const row = v.safeParse(userPreferencesSchema, result[STORAGE_KEY_PREFS]);
        if (!row.success || row.output.activeModelId !== buildOpenRouterModelId(slug)) {
            return;
        }
        const prefs = {
            ...row.output,
            providerId: PROVIDER_ID.OpenRouter,
            activeModelId: DEFAULT_DETECTION_MODEL_ID,
        };
        await PrefsSyncStorage.save(prefs);
        PrefsPortHub.broadcastPrefsUpdate(prefs);
        await PrefsBroadcast.sendUpdatedToAllTabs(prefs);
    }

    /**
     * Command: validates and persists preferences under `STORAGE_KEY_PREFS`.
     *
     * @param prefs Preferences to store after validation.
     *
     * @returns A promise that resolves when the value has been written.
     */
    static async save(prefs: UserPreferences): Promise<void> {
        const validated = v.parse(userPreferencesSchema, prefs);
        await browser.storage.local.set({ [STORAGE_KEY_PREFS]: validated });
    }

    /**
     * Persists upgraded prefs only when a legacy or stale row changed shape.
     *
     * @param raw Previous storage value.
     * @param prefs Normalized preferences.
     *
     * @returns Whether this read persisted a change.
     */
    private static async repairIfChanged(
        raw: unknown,
        prefs: UserPreferences,
    ): Promise<boolean> {
        if (PrefsSyncStorage.storedPrefsMatch(raw, prefs)) {
            return false;
        }
        await PrefsSyncStorage.save(prefs);
        return true;
    }

    /**
     * Resolves when `browser.storage.local` has been validated or seeded with
     * defaults (single flight).
     *
     * @returns Promise that resolves when preferences storage is ready for reads
     * and writes.
     */
    static ready(): Promise<void> {
        if (PrefsSyncStorage.initPromise === null) {
            PrefsSyncStorage.initPromise = PrefsSyncStorage.ensureInitialized();
        }
        return PrefsSyncStorage.initPromise;
    }

    /**
     * Command: ensures a valid prefs object exists on first run or after corrupt
     * storage.
     *
     * @returns A promise that resolves when defaults are ensured.
     */
    private static async ensureInitialized(): Promise<void> {
        await BackgroundStorageAccess.ready();
        const result = await browser.storage.local.get(STORAGE_KEY_PREFS);
        const raw = result[STORAGE_KEY_PREFS];
        if (!v.safeParse(userPreferencesSchema, raw).success) {
            await PrefsSyncStorage.save(PrefsSyncStorage.defaultPrefs);
        }
    }
}
