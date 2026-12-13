/**
 * @file MobX store synchronizing user preferences with the background
 * service worker over a long-lived port.
 */

import { makeAutoObservable, runInAction } from 'mobx';

import { POPUP_CORE_PREFS_REQUEST_TIMEOUT_MS } from '@/popup/constants';
import { requestPopupRuntimeMessage } from '@/popup/runtime-message-request';
import browser from '@/shared/browser';
import {
    ANALYSIS_MODE,
    DEFAULT_PROVIDER_ID,
    PREFS_PORT_NAME,
    THEME_PREFERENCE,
    type AnalysisMode,
    type ThemePreference,
    type UserPreferences,
} from '@/shared/constants';
import { getErrorMessage } from '@/shared/error';
import { translator } from '@/shared/i18n/translator';
import {
    TOPSKIP_MESSAGE,
    type ConnectionStatus,
    type GetActiveProviderResponse,
    type GetChromePromptApiStatusResponse,
    type GetModelSettingsResponse,
    type GetPrefsResponse,
    type ProviderAvailabilityMessage,
    type SetPrefsResponse,
    isPrefsPortMessage,
} from '@/shared/messages';
import { PROVIDER_HOST_PERMISSION, type ProviderHostAccessStatus } from '@/shared/provider-host-permissions';
import { PROVIDER_ID } from '@/shared/providers';

import type { Runtime } from 'webextension-polyfill/namespaces/runtime';

/**
 * Saved-key and host-grant state of the provider behind the active BYOK
 * model; `null` when the model needs no connection.
 */
export interface ActiveConnectionState {
    /**
     * Whether the provider has a saved key.
     */
    status: ConnectionStatus;

    /**
     * Browser grant independent of the saved key.
     */
    hostAccessStatus: ProviderHostAccessStatus;

    /**
     * Host named in the permission prompt.
     */
    hostLabel: string;
}

const CORE_PREFS_TIMEOUT_ERROR = 'Core preferences request timed out.';

/**
 * Type guard for a successful GET_PREFS response from the background page.
 *
 * @param res Untyped `runtime.sendMessage` result.
 *
 * @returns Whether `res` is `{ ok: true, prefs }` with a boolean `enabled`.
 */
function isGetPrefsOk(
    res: unknown,
): res is Extract<GetPrefsResponse, { ok: true }> {
    return (
        typeof res === 'object'
        && res !== null
        && 'ok' in res
        && (res as { ok: boolean }).ok === true
        && 'prefs' in res
        && typeof (res as { prefs: { enabled?: boolean } }).prefs?.enabled
            === 'boolean'
    );
}

/**
 * Type guard for a successful SET_PREFS response from the background page.
 *
 * @param res Untyped `runtime.sendMessage` result.
 *
 * @returns Whether `res` is `{ ok: true }`.
 */
function isSetPrefsOk(
    res: unknown,
): res is Extract<SetPrefsResponse, { ok: true }> {
    return (
        typeof res === 'object'
        && res !== null
        && 'ok' in res
        && (res as { ok: boolean }).ok === true
    );
}

// FIXME use valibot for checking shapes

/**
 * Type guard for a successful GET_ACTIVE_PROVIDER response.
 *
 * @param res - Untyped `runtime.sendMessage` result.
 *
 * @returns Whether `res` is `{ ok: true, providerId, displayName, modelName }`.
 */
function isGetActiveProviderOk(
    res: unknown,
): res is Extract<GetActiveProviderResponse, { ok: true }> {
    return (
        typeof res === 'object'
        && res !== null
        && 'ok' in res
        && (res as { ok: boolean }).ok === true
        && 'displayName' in res
        && typeof (res as { displayName: unknown }).displayName === 'string'
    );
}

/**
 * Type guard for successful model-first settings response.
 *
 * @param res - Untyped `runtime.sendMessage` result.
 *
 * @returns Whether `res` includes active model and model list.
 */
function isGetModelSettingsOk(
    res: unknown,
): res is Extract<GetModelSettingsResponse, { ok: true }> {
    return (
        typeof res === 'object'
        && res !== null
        && 'ok' in res
        && (res as { ok: boolean }).ok === true
        && 'activeModelId' in res
        && typeof (res as { activeModelId: unknown }).activeModelId === 'string'
        && 'models' in res
        && Array.isArray((res as { models: unknown }).models)
    );
}

// FIXME use valibot for checking shapes

/**
 * Type guard for a successful GET_CHROME_PROMPT_API_STATUS response.
 *
 * @param res - Untyped `runtime.sendMessage` result.
 *
 * @returns Whether `res` includes a valid availability payload.
 */
function isGetChromePromptApiStatusOk(
    res: unknown,
): res is Extract<GetChromePromptApiStatusResponse, { ok: true }> {
    return (
        typeof res === 'object'
        && res !== null
        && 'ok' in res
        && (res as { ok: boolean }).ok === true
        && 'availability' in res
        && typeof (res as { availability: unknown }).availability === 'string'
    );
}

/**
 * Popup observable state for the enable switch; persists via background
 * messaging only.
 */
export class PreferencesStore {
    /**
     * Whether TopSkip is enabled for this browser profile.
     */
    enabled = true;

    /**
     * Selected analysis route mirrored from background preferences.
     */
    analysisMode: AnalysisMode = ANALYSIS_MODE.Server;

    /**
     * Active LLM provider id mirrored from background prefs.
     */
    providerId: string = DEFAULT_PROVIDER_ID;

    /**
     * Provider label for the popup header.
     */
    providerDisplayName = '';

    /**
     * Model label (OpenRouter slug or built-in name) when applicable.
     */
    modelDisplayName = '';

    /**
     * Chrome built-in model availability snapshot for inline status.
     */
    chromeModelAvailability: ProviderAvailabilityMessage | null = null;

    /**
     * Interface theme shared with the options page.
     */
    theme: ThemePreference = THEME_PREFERENCE.System;

    /**
     * Whether core preferences were read at least once; until then the switch
     * position is a default, not the user's choice.
     */
    loaded = false;

    /**
     * Key and host-grant state of the provider behind the active BYOK model.
     */
    activeConnection: ActiveConnectionState | null = null;

    /**
     * Registers MobX observables for this store.
     */
    constructor() {
        makeAutoObservable(this);
    }

    /**
     * Long-lived port to the background for live preference updates.
     */
    private port: Runtime.Port | null = null;

    /**
     * Active model id from the last prefs snapshot; a change means provider
     * labels and connection state must be re-read.
     */
    private activeModelId: string | null = null;

    /**
     * Mirrors one validated prefs snapshot into the observables.
     *
     * @param prefs - Preferences read or pushed by the background.
     */
    private applyPrefs(prefs: UserPreferences): void {
        runInAction(() => {
            this.enabled = prefs.enabled;
            this.analysisMode = prefs.analysisMode ?? ANALYSIS_MODE.Server;
            this.providerId = prefs.providerId;
            this.activeModelId = prefs.activeModelId;
            this.theme = prefs.theme;
            this.loaded = true;
        });
    }

    /**
     * Fetches the active model display name and provider metadata from the
     * background and updates the corresponding observables.
     *
     * @returns Promise that resolves when the observables are updated.
     */
    private async refreshProviderDisplay(): Promise<void> {
        const res = await browser.runtime.sendMessage({
            type: TOPSKIP_MESSAGE.GET_MODEL_SETTINGS,
        });
        if (isGetModelSettingsOk(res)) {
            const activeModel = res.models.find(
                (model) => model.id === res.activeModelId,
            );
            if (activeModel) {
                const connection = res.connections.find((entry) => entry.requiredForActiveModel);
                runInAction(() => {
                    this.providerId = activeModel.providerId;
                    this.providerDisplayName = activeModel.providerLabel;
                    this.modelDisplayName = activeModel.label;
                    this.activeConnection = connection === undefined
                        ? null
                        : {
                            status: connection.status,
                            hostAccessStatus: connection.hostAccessStatus,
                            hostLabel:
                                        PROVIDER_HOST_PERMISSION[
                                            connection.providerId
                                        ].hostLabel,
                        };
                });
                return;
            }
        }

        const legacyRes = await browser.runtime.sendMessage({
            type: TOPSKIP_MESSAGE.GET_ACTIVE_PROVIDER,
        });
        if (isGetActiveProviderOk(legacyRes)) {
            runInAction(() => {
                this.providerDisplayName = legacyRes.displayName;
                this.modelDisplayName = legacyRes.modelName;
            });
        }
    }

    /**
     * Fetches Chrome model availability when Chrome Built-in is active.
     * Clears availability when another provider is selected.
     *
     * @returns Promise that resolves when availability observable is updated.
     */
    private async refreshChromeModelAvailability(): Promise<void> {
        if (this.providerId !== PROVIDER_ID.ChromePromptApi) {
            runInAction(() => {
                this.chromeModelAvailability = null;
            });
            return;
        }

        const res = await browser.runtime.sendMessage({
            type: TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS,
        });

        runInAction(() => {
            if (isGetChromePromptApiStatusOk(res)) {
                this.chromeModelAvailability = res.availability;
            } else {
                this.chromeModelAvailability = null;
            }
        });
    }

    /**
     * Keeps optional presentation metadata from making validated core
     * preferences unusable when a secondary background read is interrupted.
     *
     * @returns Promise resolved after both best-effort refresh attempts settle.
     */
    private async refreshPresentationMetadata(): Promise<void> {
        await Promise.allSettled([
            this.refreshProviderDisplay(),
            this.refreshChromeModelAvailability(),
        ]);
    }

    /**
     * Opens a long-lived port to the background and listens for preference
     * updates. Call once on mount; call {@link disconnectPort} on unmount.
     */
    connectPort(): void {
        this.port = browser.runtime.connect({ name: PREFS_PORT_NAME });
        this.port.onMessage.addListener((msg: unknown) => {
            if (isPrefsPortMessage(msg)) {
                const prevProviderId = this.providerId;
                const prevModelId = this.activeModelId;
                this.applyPrefs(msg.prefs);
                const routeChanged = msg.prefs.providerId !== prevProviderId
                    || msg.prefs.activeModelId !== prevModelId;
                if (routeChanged) {
                    void this.refreshPresentationMetadata();
                }
            }
        });
    }

    /**
     * Disconnects the live-update port. Safe to call if not connected.
     */
    disconnectPort(): void {
        if (this.port) {
            this.port.disconnect();
            this.port = null;
        }
    }

    /**
     * Loads the current preference from the background service worker.
     *
     * @returns A promise that resolves when `enabled` reflects stored prefs.
     */
    async load(): Promise<void> {
        const prefsRes = await requestPopupRuntimeMessage(
            { type: TOPSKIP_MESSAGE.GET_PREFS },
            POPUP_CORE_PREFS_REQUEST_TIMEOUT_MS,
            CORE_PREFS_TIMEOUT_ERROR,
        );

        // FIXME use valibot for validating; tighten response types so the
        // background contract is checked when message shapes change.
        if (!isGetPrefsOk(prefsRes)) {
            const err = prefsRes && typeof prefsRes === 'object' && 'error' in prefsRes
                ? String((prefsRes as { error: string }).error)
                : translator.getMessage('prefs_error_load');
            throw new Error(err);
        }

        this.applyPrefs(prefsRes.prefs);

        void this.refreshPresentationMetadata();
    }

    /**
     * Updates the enabled flag via the background and reverts on failure.
     *
     * @param value New enabled state for the master switch.
     *
     * @returns A promise that resolves when the preference is saved.
     */
    async setEnabled(value: boolean): Promise<void> {
        const previous = this.enabled;
        runInAction(() => {
            this.enabled = value;
        });
        try {
            const res = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SET_PREFS,
                enabled: value,
            });
            if (!isSetPrefsOk(res)) {
                const err = res && typeof res === 'object' && 'error' in res
                    ? String((res as { error: string }).error)
                    : translator.getMessage('prefs_error_save');
                throw new Error(err);
            }
        } catch (e) {
            runInAction(() => {
                this.enabled = previous;
            });
            throw e instanceof Error ? e : new Error(getErrorMessage(e));
        }
    }
}
