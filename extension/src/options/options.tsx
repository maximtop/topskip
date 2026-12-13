/**
 * @file Settings navigation, preference synchronization and page bootstrap.
 */

import '@mantine/core/styles.css';
import '@/shared/topskip-design.css';
import '@/options/options.css';

import {
    Alert,
    MantineProvider,
    useMantineColorScheme,
} from '@mantine/core';
import {
    type ReactElement,
    StrictMode,
    useRef,
    useCallback,
    useEffect,
    useState,
} from 'react';
import { createRoot } from 'react-dom/client';

import {
    AnalysisModePanel,
    ServerProcessingPanel,
} from '@/options/AnalysisModePanel';
import { AppearancePanel, type ThemeFeedback } from '@/options/AppearancePanel';
import { ChromeModelPanel } from '@/options/ChromeModelPanel';
import {
    ConnectionPanel,
    type ConnectionTestState,
} from '@/options/ConnectionsPanel';
import { OPTIONS_DIAGNOSTICS_REQUEST_TIMEOUT_MS } from '@/options/constants';
import { DiagnosticsSection } from '@/options/DiagnosticsSection';
import {
    AddModelDialog,
    ModelSelectionPanel,
} from '@/options/ModelSelectionPanel';
import { requestOptionsRuntimeMessage } from '@/options/options-runtime-request';
import {
    ProviderHostAccessActions,
    type ProviderHostAccessActionEffects,
    type ProviderHostAccessActionInput,
} from '@/options/provider-host-access-actions';
import { ProviderHostAccessRequest } from '@/options/provider-host-access-request';
import { BrandMark } from '@/shared/BrandMark';
import browser from '@/shared/browser';
import {
    ANALYSIS_MODE,
    OPTIONS_SECTION,
    PREFS_PORT_NAME,
    THEME_PREFERENCE,
    type AnalysisMode,
    type OptionsSection,
    type ThemePreference,
    type UserPreferences,
} from '@/shared/constants';
import { buildOpenRouterModelId } from '@/shared/detection-models';
import { getErrorMessage } from '@/shared/error';
import { ErrorBoundary } from '@/shared/ErrorBoundary';
import { i18n } from '@/shared/i18n/i18n';
import { translator } from '@/shared/i18n/translator';
import {
    CONNECTION_STATUS,
    TOPSKIP_MESSAGE,
    type ConnectionEntryMessage,
    type ConnectionProviderId,
    type DetectionModelMessage,
    type GetModelSettingsResponse,
    type GetPrefsResponse,
    type SetThemeResponse,
    type GetChromePromptApiStatusResponse,
    type MutateOpenRouterCustomModelResponse,
    type ProviderAvailabilityMessage,
    type SaveConnectionKeyResponse,
    type SetAnalysisModeResponse,
    type ValidateOpenRouterModelResponse,
    isPrefsPortMessage,
} from '@/shared/messages';
import { OPTIONS_SECTION_KEY, parseOptionsSectionHash } from '@/shared/options-section';
import {
    PROVIDER_HOST_ACCESS_REQUEST_OUTCOME,
    PROVIDER_HOST_ACCESS_STATUS,
} from '@/shared/provider-host-permissions';
import { PROVIDER_ID } from '@/shared/providers';
import {
    toMantineColorScheme,
    topskipColorSchemeManager,
    topskipTheme,
} from '@/shared/theme';
import { CheckIcon } from '@/shared/topskip-icons';

/**
 * Rendered brand mark size in CSS pixels.
 */
const BRAND_ICON_SIZE_PX = 26;

/**
 * Sidebar order. Label and description keys stay literal so
 * `pnpm locales info --unused` still recognises them as used.
 */
const OPTIONS_SECTIONS = [
    {
        id: OPTIONS_SECTION.Analysis,
        labelKey: 'options_section_analysis',
        descriptionKey: 'options_section_analysis_description',
    },
    {
        id: OPTIONS_SECTION.Appearance,
        labelKey: 'options_section_appearance',
        descriptionKey: 'options_section_appearance_description',
    },
    {
        id: OPTIONS_SECTION.Diagnostics,
        labelKey: 'options_section_diagnostics',
        descriptionKey: 'options_section_diagnostics_description',
    },
    {
        id: OPTIONS_SECTION.About,
        labelKey: 'options_section_about',
        descriptionKey: 'options_section_about_description',
    },
] as const;

const DEFAULT_OPTIONS_SECTION: OptionsSection = OPTIONS_SECTIONS[0].id;

/**
 * Finds the sidebar entry for a section.
 *
 * @param sectionId - Section to look up.
 *
 * @returns Section entry; unknown ids resolve to the default section.
 */
function getSectionEntry(sectionId: OptionsSection): (typeof OPTIONS_SECTIONS)[number] {
    return (
        OPTIONS_SECTIONS.find((entry) => entry.id === sectionId)
        ?? OPTIONS_SECTIONS[0]
    );
}

/**
 * Keeps provider configuration available only for the intentional BYOK route.
 *
 * @param analysisMode - Current user-selected analysis route.
 *
 * @returns Whether provider, key, and model controls should be rendered.
 */
export function shouldShowByokSettings(analysisMode: AnalysisMode): boolean {
    return analysisMode === ANALYSIS_MODE.Byok;
}

/**
 * `action.openPopup` reached all extensions in Chrome 127; older browsers
 * (the manifest allows 111+) simply do not get the link.
 *
 * @returns Whether settings can open the toolbar popup.
 */
function canOpenPopup(): boolean {
    return typeof Reflect.get(browser.action ?? {}, 'openPopup') === 'function';
}

/**
 * Sidebar navigation for the options page sections.
 *
 * @param props - Active section and navigation callback.
 * @param props.activeSection - Section highlighted in the sidebar.
 * @param props.onSectionChange - Updates navigation when a section is selected.
 *
 * @returns Options sidebar navigation.
 */
export function OptionsSidebar(props: {
    activeSection: OptionsSection;
    onSectionChange(sectionId: OptionsSection): void;
}): ReactElement {
    return (
        <aside className="ts-settings-sidebar" data-testid="options-sidebar">
            <div className="ts-settings-brand">
                <BrandMark size={BRAND_ICON_SIZE_PX} />
            </div>
            <span className="ts-nav-label" aria-hidden="true">
                {translator.getMessage('options_nav_label')}
            </span>
            <nav
                className="ts-settings-nav"
                aria-label={translator.getMessage('options_sidebar_nav_aria')}
            >
                {OPTIONS_SECTIONS.map((section) => {
                    const active = section.id === props.activeSection;
                    return (
                        <button
                            key={section.id}
                            type="button"
                            aria-current={active ? 'page' : undefined}
                            onClick={() => props.onSectionChange(section.id)}
                        >
                            {translator.getMessage(section.labelKey)}
                        </button>
                    );
                })}
            </nav>
            {canOpenPopup() ? (
                <div className="ts-sidebar-bottom">
                    <button
                        type="button"
                        className="ts-text-link"
                        onClick={() => {
                            // Chrome refuses when another window has focus;
                            // the toolbar button still opens the popup then.
                            void browser.action.openPopup().catch(() => undefined);
                        }}
                    >
                        {translator.getMessage('options_open_popup')}
                    </button>
                </div>
            ) : null}
        </aside>
    );
}

/**
 * Section heading with its one-line purpose.
 *
 * @param props - Section being shown.
 * @param props.sectionId - Section whose title and description are displayed.
 *
 * @returns Heading block.
 */
function SectionHeading(props: { sectionId: OptionsSection }): ReactElement {
    const entry = getSectionEntry(props.sectionId);
    return (
        <header className="ts-screen-heading">
            <h1>{translator.getMessage(entry.labelKey)}</h1>
            <p>{translator.getMessage(entry.descriptionKey)}</p>
        </header>
    );
}

/**
 * About content keeps extension metadata out of the compact popup.
 *
 * @param props - Runtime extension metadata.
 * @param props.extensionVersion - Installed version reported by the manifest.
 *
 * @returns Minimal About settings content.
 */
export function AboutSettingsSection(props: {
    extensionVersion: string;
}): ReactElement {
    return (
        <section className="ts-card" data-testid="options-about-section">
            <h2>{translator.getMessage('options_about_heading')}</h2>
            <p className="ts-about-intro">
                {translator.getMessage('options_about_description')}
            </p>
            <dl className="ts-definition-list">
                <div>
                    <dt>{translator.getMessage('options_about_platform')}</dt>
                    <dd>
                        {translator.getMessage('options_about_platform_value')}
                    </dd>
                </div>
                <div>
                    <dt>
                        {translator.getMessage('options_about_version_label')}
                    </dt>
                    <dd className="ts-num">{`v${props.extensionVersion}`}</dd>
                </div>
            </dl>
        </section>
    );
}

/**
 * A failed availability check leaves the local status unknown.
 *
 * @returns Validated browser readiness, or null without a usable reply.
 */
async function readChromeAvailability(): Promise<ProviderAvailabilityMessage | null> {
    try {
        const res: unknown = await browser.runtime.sendMessage({
            type: TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS,
        });
        // The worker owns the reply shape.
        const status = res as GetChromePromptApiStatusResponse | undefined;
        return status?.ok ? status.availability : null;
    } catch {
        return null;
    }
}

/**
 * Keep preference reads independent of catalog availability, including
 * during startup when the page cannot yet display an error.
 */
async function readPreferences(): Promise<UserPreferences | null> {
    const raw = await requestOptionsRuntimeMessage(
        { type: TOPSKIP_MESSAGE.GET_PREFS },
        OPTIONS_DIAGNOSTICS_REQUEST_TIMEOUT_MS,
    ).catch(() => null);
    // The worker supplies the preference contract.
    const reply = raw as GetPrefsResponse | null | undefined;
    return reply?.ok ? reply.prefs : null;
}

/**
 * A lost catalog reply must leave the other settings sections usable.
 */
async function readModels(): Promise<GetModelSettingsResponse | null> {
    const raw = await requestOptionsRuntimeMessage(
        { type: TOPSKIP_MESSAGE.GET_MODEL_SETTINGS },
        OPTIONS_DIAGNOSTICS_REQUEST_TIMEOUT_MS,
    ).catch(() => null);
    // The worker supplies the catalog contract.
    return (raw as GetModelSettingsResponse | undefined) ?? null;
}

/**
 * Settings page: analysis route and provider setup, appearance,
 * diagnostics and version details.
 *
 * @param props - Preferences available before first paint.
 * @param props.initialPrefs - Null when the worker did not answer.
 *
 * @returns Options page React tree
 */
export function OptionsApp(props: { initialPrefs: UserPreferences | null }): ReactElement {
    const { initialPrefs } = props;
    const loadRevision = useRef(0);
    const [loadFailed, setLoadFailed] = useState(initialPrefs === null);
    const extensionVersion = browser.runtime.getManifest().version;
    const { setColorScheme } = useMantineColorScheme();
    const [theme, setTheme] = useState<ThemePreference>(
        initialPrefs?.theme ?? THEME_PREFERENCE.System,
    );
    const [themeSaving, setThemeSaving] = useState(false);
    const [themeFeedback, setThemeFeedback] = useState<ThemeFeedback>(null);
    const [chromeAvailability, setChromeAvailability] = useState<ProviderAvailabilityMessage | null>(null);
    const [chromeDownloadBusy, setChromeDownloadBusy] = useState(false);
    const [activeModelId, setActiveModelId] = useState('');
    const [analysisMode, setAnalysisMode] = useState<AnalysisMode>(
        initialPrefs?.analysisMode ?? ANALYSIS_MODE.Server,
    );
    const [analysisModeSaving, setAnalysisModeSaving] = useState(false);
    const [models, setModels] = useState<DetectionModelMessage[]>([]);
    const [connections, setConnections] = useState<ConnectionEntryMessage[]>(
        [],
    );
    const [customModels, setCustomModels] = useState<string[]>([]);
    const [newModelDraft, setNewModelDraft] = useState('');
    const [connectionDrafts, setConnectionDrafts] = useState<
        Record<ConnectionProviderId, string>
    >({ openrouter: '', openai: '' });
    const [pending, setPending] = useState<Partial<Record<ConnectionProviderId, boolean>>>({});
    const [testStates, setTestStates] = useState<
        Partial<Record<ConnectionProviderId, ConnectionTestState>>
    >({});
    const [addBusy, setAddBusy] = useState(false);
    const [addModelOpen, setAddModelOpen] = useState(false);
    const [addModelError, setAddModelError] = useState<string | null>(null);
    const [removeBusySlug, setRemoveBusySlug] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [activeSection, setActiveSection] = useState<OptionsSection>(
        () => parseOptionsSectionHash(window.location.hash)
            ?? DEFAULT_OPTIONS_SECTION,
    );

    useEffect(() => {
        setColorScheme(toMantineColorScheme(theme));
    }, [setColorScheme, theme]);

    useEffect(() => {
        let cancelled = false;
        let changed = false;
        const applySection = (value: unknown): void => {
            if (typeof value !== 'string') {
                return;
            }
            const target = parseOptionsSectionHash(value);
            if (target) {
                setActiveSection(target);
            }
        };
        const consume = (value: unknown): void => {
            if (value !== undefined) {
                applySection(value);
                void browser.storage.session.remove(OPTIONS_SECTION_KEY);
            }
        };
        const onChange = (
            changes: Record<string, { newValue?: unknown }>,
            area: string,
        ): void => {
            if (area === 'session' && OPTIONS_SECTION_KEY in changes) {
                changed = true;
                consume(changes[OPTIONS_SECTION_KEY]?.newValue);
            }
        };
        const onHashChange = (): void => {
            applySection(window.location.hash);
        };
        // Subscribe before reading so a newer click wins over a delayed startup read.
        browser.storage.onChanged.addListener(onChange);
        window.addEventListener('hashchange', onHashChange);
        void browser.storage.session.get(OPTIONS_SECTION_KEY).then((values) => {
            if (!cancelled && !changed) {
                consume(values[OPTIONS_SECTION_KEY]);
            }
        });
        return () => {
            cancelled = true;
            browser.storage.onChanged.removeListener(onChange);
            window.removeEventListener('hashchange', onHashChange);
        };
    }, []);

    const activeModel = models.find((model) => model.id === activeModelId);
    const usesChromeModel = analysisMode === ANALYSIS_MODE.Byok
        && activeModel?.providerId === PROVIDER_ID.ChromePromptApi;

    useEffect(() => {
        if (usesChromeModel) {
            void readChromeAvailability().then(setChromeAvailability);
        }
    }, [usesChromeModel]);

    // Only the selected model's provider needs a key, so settings show that
    // one connection instead of every provider's.
    const activeConnection = connections.find((entry) => entry.requiredForActiveModel);

    const showsKeyCard = activeSection === OPTIONS_SECTION.Analysis
        && shouldShowByokSettings(analysisMode)
        && activeConnection !== undefined;

    const loadSettings = useCallback(async (initial = false): Promise<boolean> => {
        loadRevision.current += 1;
        const revision = loadRevision.current;
        const prefsRequest = initial ? Promise.resolve(initialPrefs) : readPreferences();
        const [prefsOk, modelsOk] = await Promise.all([
            prefsRequest.then((prefs) => {
                if (revision !== loadRevision.current || !prefs) {
                    return false;
                }
                if (!initial) {
                    setAnalysisMode(prefs.analysisMode);
                    setTheme(prefs.theme);
                }
                return true;
            }),
            readModels().then((data) => {
                if (revision !== loadRevision.current || !data?.ok) {
                    return false;
                }
                setActiveModelId(data.activeModelId);
                setModels(data.models);
                setConnections(data.connections);
                setCustomModels(data.customOpenRouterModels);
                return true;
            }),
        ]);
        const success = prefsOk && modelsOk;
        if (revision === loadRevision.current) {
            setLoadFailed(!success);
        }
        return success;
    }, [initialPrefs]);

    useEffect(() => {
        void loadSettings(true);
    }, [loadSettings]);

    const reloadSettings = useCallback((): Promise<boolean> => {
        setError(null);
        return loadSettings();
    }, [loadSettings]);

    const onAnalysisModeChange = async (
        nextMode: AnalysisMode,
    ): Promise<void> => {
        if (analysisModeSaving || nextMode === analysisMode) {
            return;
        }
        const previousMode = analysisMode;
        setError(null);
        setAnalysisMode(nextMode);
        setAnalysisModeSaving(true);
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SET_ANALYSIS_MODE,
                analysisMode: nextMode,
            });
            if (
                typeof res !== 'object'
                || res === null
                || Reflect.get(res, 'ok') !== true
            ) {
                const rawError: unknown = typeof res === 'object' && res !== null
                    ? Reflect.get(res, 'error')
                    : undefined;
                setAnalysisMode(previousMode);
                setError(
                    typeof rawError === 'string'
                        ? rawError
                        : translator.getMessage(
                            'options_analysis_mode_save_error',
                        ),
                );
                return;
            }
            const saved = res as Extract<SetAnalysisModeResponse, { ok: true }>;
            setAnalysisMode(saved.prefs.analysisMode);
        } catch (e) {
            setAnalysisMode(previousMode);
            setError(getErrorMessage(e));
        } finally {
            setAnalysisModeSaving(false);
        }
    };

    useEffect(() => {
        const port = browser.runtime.connect({ name: PREFS_PORT_NAME });
        port.onMessage.addListener((msg: unknown) => {
            if (isPrefsPortMessage(msg)) {
                void reloadSettings();
            }
        });
        return () => {
            port.disconnect();
        };
    }, [reloadSettings]);

    const onThemeChange = async (nextTheme: ThemePreference): Promise<void> => {
        if (themeSaving || nextTheme === theme) {
            return;
        }
        const previousTheme = theme;
        setTheme(nextTheme);
        setThemeSaving(true);
        setThemeFeedback(null);
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SET_THEME,
                theme: nextTheme,
            });
            // The worker may explicitly reject a write.
            const saved = (res as SetThemeResponse | undefined)?.ok === true;
            if (!saved) {
                setTheme(previousTheme);
            }
            setThemeFeedback(saved ? 'saved' : 'error');
        } catch {
            setTheme(previousTheme);
            setThemeFeedback('error');
        } finally {
            setThemeSaving(false);
        }
    };

    const onChromeModelDownload = async (): Promise<void> => {
        setChromeDownloadBusy(true);
        try {
            await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.TRIGGER_CHROME_MODEL_DOWNLOAD,
            });
        } catch {
            // The refreshed status below shows whether the download started.
        } finally {
            setChromeDownloadBusy(false);
            setChromeAvailability(await readChromeAvailability());
        }
    };

    const onModelChange = async (modelId: string): Promise<void> => {
        setError(null);
        // The selection and its connection controls must come from the same
        // catalog response, even when refreshing the catalog fails.
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SET_ACTIVE_MODEL,
                modelId,
            });
            if (
                typeof res !== 'object'
                || res === null
                || Reflect.get(res, 'ok') !== true
            ) {
                const rawError: unknown = typeof res === 'object' && res !== null
                    ? Reflect.get(res, 'error')
                    : null;
                setError(
                    typeof rawError === 'string'
                        ? rawError
                        : translator.getMessage('options_error_switch_model'),
                );
                return;
            }
            await reloadSettings();
        } catch (e) {
            setError(getErrorMessage(e));
        }
    };

    // A provider switch must not release another row's unfinished request.
    const withConnectionLock = async (
        providerId: ConnectionProviderId,
        action: (id: ConnectionProviderId) => Promise<void>,
    ): Promise<void> => {
        if (pending[providerId]) {
            return;
        }
        setPending((current) => ({ ...current, [providerId]: true }));
        try {
            await action(providerId);
        } finally {
            setPending((current) => ({ ...current, [providerId]: false }));
        }
    };

    const onConnectionDraftChange = (
        providerId: ConnectionProviderId,
        value: string,
    ): void => {
        if (pending[providerId]) {
            return;
        }
        setConnectionDrafts((current) => ({ ...current, [providerId]: value }));
        setTestStates((current) => ({
            ...current,
            [providerId]: { kind: 'idle' },
        }));
    };

    const onSaveConnection = async (
        providerId: ConnectionProviderId,
    ): Promise<void> => {
        setTestStates((current) => ({ ...current, [providerId]: { kind: 'idle' } }));
        if (!connectionDrafts[providerId].trim()) {
            return;
        }
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SAVE_CONNECTION_KEY,
                providerId,
                apiKey: connectionDrafts[providerId],
            });
            // The worker supplies the saved mask, never the key.
            const saved = res as SaveConnectionKeyResponse | undefined;
            if (!saved?.ok) {
                setTestStates((current) => ({ ...current, [providerId]: { kind: 'save_failed' } }));
                return;
            }
            setConnectionDrafts((current) => ({
                ...current,
                [providerId]: '',
            }));
            setConnections((current) => current.map((entry) => (entry.providerId === providerId
                ? {
                    ...entry,
                    apiKeyMasked: saved.apiKeyMasked,
                    status: saved.apiKeyMasked === null
                        ? CONNECTION_STATUS.Missing
                        : CONNECTION_STATUS.Saved,
                }
                : entry)));
            await reloadSettings();
        } catch {
            setTestStates((current) => ({ ...current, [providerId]: { kind: 'save_failed' } }));
        }
    };

    const createHostAccessActionInput = (
        providerId: ConnectionProviderId,
    ): ProviderHostAccessActionInput => {
        const connection = connections.find(
            (entry) => entry.providerId === providerId,
        );
        return {
            providerId,
            hasCredential:
                connection?.status === CONNECTION_STATUS.Saved
                || connectionDrafts[providerId].trim().length > 0,
        };
    };

    const createHostAccessActionEffects = (): ProviderHostAccessActionEffects => {
        return {
            request: (providerId) => ProviderHostAccessRequest.request(providerId),
            reload: reloadSettings,
            sendTest: (providerId) => browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.TEST_CONNECTION_KEY,
                providerId,
                apiKey: connectionDrafts[providerId],
            }),
            showKeyRequired: (providerId) => {
                setTestStates((current) => ({
                    ...current,
                    [providerId]: {
                        kind: 'key_required',
                    },
                }));
            },
            showRequestOutcome: (providerId, outcome) => {
                const kind = outcome
                        === PROVIDER_HOST_ACCESS_REQUEST_OUTCOME.Denied
                    ? 'access_denied'
                    : 'access_request_failed';
                setTestStates((current) => ({
                    ...current,
                    [providerId]: { kind },
                }));
            },
            applyTestResponse: (providerId, response) => {
                let state: ConnectionTestState;
                if (!response.ok && 'code' in response) {
                    state = { kind: 'host_access_required' };
                } else if (response.ok && response.valid) {
                    state = { kind: 'valid' };
                } else if (response.ok) {
                    state = { kind: 'invalid' };
                } else {
                    state = { kind: 'error' };
                }
                setTestStates((current) => ({
                    ...current,
                    [providerId]: state,
                }));
            },
            showTestUnavailable: (providerId) => {
                setTestStates((current) => ({
                    ...current,
                    [providerId]: { kind: 'error' },
                }));
            },
            showReloadUnavailable: () => {
                setError(
                    translator.getMessage('options_error_load_failed'),
                );
            },
            clearFeedback: (providerId) => {
                setTestStates((current) => ({
                    ...current,
                    [providerId]: { kind: 'idle' },
                }));
            },
            markAccessMissing: (providerId) => {
                setConnections((current) => current.map((entry) => (entry.providerId === providerId
                    ? {
                        ...entry,
                        hostAccessStatus: PROVIDER_HOST_ACCESS_STATUS.Missing,
                    }
                    : entry)));
            },
        };
    };

    const onGrantHostAccess = (
        providerId: ConnectionProviderId,
    ): void => {
        ProviderHostAccessActions.grant(
            createHostAccessActionInput(providerId),
            createHostAccessActionEffects(),
        );
    };

    const onTestConnection = (providerId: ConnectionProviderId): Promise<void> => {
        return ProviderHostAccessActions.test(
            createHostAccessActionInput(providerId),
            createHostAccessActionEffects(),
        );
    };

    const onAddCustomModel = async (): Promise<void> => {
        const slug = newModelDraft.trim();
        if (addBusy || !slug) {
            return;
        }
        setAddModelError(null);
        setAddBusy(true);
        try {
            const validationResReply: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.VALIDATE_OPENROUTER_MODEL,
                slug,
                apiKey: connectionDrafts.openrouter,
            });
            // Only the worker answers this request.
            const validationRes = validationResReply as ValidateOpenRouterModelResponse | undefined;
            if (!validationRes?.ok) {
                setAddModelError(
                    translator.getMessage('options_error_validate_model'),
                );
                return;
            }
            if (!validationRes.valid) {
                setAddModelError(
                    translator.getMessage(validationRes.reason === 'invalid_format'
                        ? 'options_model_invalid_format'
                        : 'options_model_not_found'),
                );
                return;
            }

            const addResReply: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.ADD_OPENROUTER_CUSTOM_MODEL,
                slug,
            });
            // Only the worker answers this request.
            const addRes = addResReply as MutateOpenRouterCustomModelResponse | undefined;
            if (!addRes?.ok) {
                setAddModelError(
                    translator.getMessage('options_error_add_model'),
                );
                return;
            }
            setNewModelDraft('');
            setAddModelOpen(false);
            // The design selects the model the user just added.
            await onModelChange(buildOpenRouterModelId(slug));
        } catch {
            setAddModelError(translator.getMessage('options_error_add_model'));
        } finally {
            setAddBusy(false);
        }
    };

    const onRemoveCustomModel = async (slug: string): Promise<void> => {
        setError(null);
        setRemoveBusySlug(slug);
        try {
            const resReply: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.REMOVE_OPENROUTER_CUSTOM_MODEL,
                slug,
            });
            // Only the worker answers this request.
            const res = resReply as MutateOpenRouterCustomModelResponse | undefined;
            if (!res?.ok) {
                setError(translator.getMessage('options_error_remove_model'));
                return;
            }
            await reloadSettings();
        } catch (e) {
            setError(getErrorMessage(e));
        } finally {
            setRemoveBusySlug(null);
        }
    };

    return (
        <div className="ts-settings-frame" data-testid="options-shell">
            <OptionsSidebar
                activeSection={activeSection}
                onSectionChange={setActiveSection}
            />
            <main className="ts-settings-content">
                <div className="ts-settings-topline">
                    <span>{translator.getMessage('options_topline')}</span>
                    {!showsKeyCard && (
                        <span className="ts-autosave">
                            <CheckIcon size={12} color="currentColor" />
                            {translator.getMessage('options_autosave')}
                        </span>
                    )}
                </div>
                <SectionHeading sectionId={activeSection} />
                {loadFailed ? (
                    <Alert color="error" role="alert" mb="md">
                        {translator.getMessage('options_error_load_failed')}
                    </Alert>
                ) : null}
                {error && activeSection === OPTIONS_SECTION.Analysis ? (
                    <Alert color="error" role="alert" mb="md">
                        {error}
                    </Alert>
                ) : null}
                {activeSection === OPTIONS_SECTION.Analysis ? (
                    <div className="ts-section-stack">
                        <AnalysisModePanel
                            value={analysisMode}
                            disabled={analysisModeSaving}
                            onChange={(value) => {
                                void onAnalysisModeChange(value);
                            }}
                        />
                        {shouldShowByokSettings(analysisMode) ? (
                            <>
                                <ModelSelectionPanel
                                    activeModelId={activeModelId}
                                    models={models}
                                    customOpenRouterModels={customModels}
                                    removeBusySlug={removeBusySlug}
                                    onModelChange={(modelId) => {
                                        void onModelChange(modelId);
                                    }}
                                    onAddModel={() => {
                                        setAddModelError(null);
                                        setAddModelOpen(true);
                                    }}
                                    onRemoveCustomModel={(slug) => {
                                        void onRemoveCustomModel(slug);
                                    }}
                                />
                                {usesChromeModel ? (
                                    <ChromeModelPanel
                                        availability={chromeAvailability}
                                        downloadBusy={chromeDownloadBusy}
                                        onDownload={() => {
                                            void onChromeModelDownload();
                                        }}
                                    />
                                ) : null}
                                {activeConnection === undefined ? null : (
                                    <ConnectionPanel
                                        connection={activeConnection}
                                        draft={
                                            connectionDrafts[
                                                activeConnection.providerId
                                            ]
                                        }
                                        busy={pending[activeConnection.providerId] === true}
                                        testState={
                                            testStates[
                                                activeConnection.providerId
                                            ]
                                        }
                                        onDraftChange={(value) => {
                                            onConnectionDraftChange(
                                                activeConnection.providerId,
                                                value,
                                            );
                                        }}
                                        onSave={() => {
                                            void withConnectionLock(
                                                activeConnection.providerId,
                                                onSaveConnection,
                                            );
                                        }}
                                        onTest={() => {
                                            void withConnectionLock(
                                                activeConnection.providerId,
                                                onTestConnection,
                                            );
                                        }}
                                        onGrantHostAccess={() => {
                                            onGrantHostAccess(
                                                activeConnection.providerId,
                                            );
                                        }}
                                    />
                                )}
                                <AddModelDialog
                                    opened={addModelOpen}
                                    draft={newModelDraft}
                                    busy={addBusy}
                                    error={addModelError}
                                    onDraftChange={(value) => {
                                        setNewModelDraft(value);
                                        setAddModelError(null);
                                    }}
                                    onSubmit={() => {
                                        void onAddCustomModel();
                                    }}
                                    onClose={() => {
                                        setAddModelOpen(false);
                                    }}
                                />
                            </>
                        ) : (
                            <ServerProcessingPanel />
                        )}
                    </div>
                ) : null}
                {activeSection === OPTIONS_SECTION.Appearance ? (
                    <div className="ts-section-stack">
                        <AppearancePanel
                            theme={theme}
                            saving={themeSaving}
                            feedback={themeFeedback}
                            locale={i18n.getUILanguage()}
                            onThemeChange={(nextTheme) => {
                                void onThemeChange(nextTheme);
                            }}
                        />
                    </div>
                ) : null}
                {activeSection === OPTIONS_SECTION.Diagnostics ? (
                    <DiagnosticsSection />
                ) : null}
                {activeSection === OPTIONS_SECTION.About ? (
                    <div className="ts-section-stack">
                        <AboutSettingsSection
                            extensionVersion={extensionVersion}
                        />
                    </div>
                ) : null}
            </main>
        </div>
    );
}

/**
 * Match the browser tab and assistive reading language to the resolved catalog.
 *
 * @param doc - Settings document after translation initialization.
 * @param doc.title - Browser tab caption.
 * @param doc.documentElement - Root of the translated page.
 * @param doc.documentElement.lang - Language tag used by screen readers.
 */
export function applyOptionsMetadata(doc: { title: string; documentElement: { lang: string } }): void {
    Object.assign(doc, { title: translator.getMessage('options_page_title') });
    const tag = i18n.getUILanguage().replace('_', '-');
    Object.assign(doc.documentElement, { lang: Intl.getCanonicalLocales(tag)[0] ?? tag });
}

/**
 * Options page root; not instantiable.
 */
export class Options {
    /**
     * Mounts the options React app under `#root`.
     *
     * @returns Promise resolving after i18n init and render
     */
    static async init(): Promise<void> {
        const [, prefs] = await Promise.all([i18n.init(), readPreferences()]);
        applyOptionsMetadata(document);
        const rootEl = document.getElementById('root');
        if (!rootEl) {
            throw new Error('Missing #root');
        }

        createRoot(rootEl).render(
            <StrictMode>
                <MantineProvider
                    theme={topskipTheme}
                    defaultColorScheme={prefs ? toMantineColorScheme(prefs.theme) : 'auto'}
                    colorSchemeManager={topskipColorSchemeManager}
                >
                    <ErrorBoundary>
                        <OptionsApp initialPrefs={prefs} />
                    </ErrorBoundary>
                </MantineProvider>
            </StrictMode>,
        );
    }
}
