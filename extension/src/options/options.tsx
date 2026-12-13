import '@mantine/core/styles.css';
import '@/shared/topskip-design.css';
import '@/options/options.css';

import {
    Alert,
    Box,
    Group,
    MantineProvider,
    Paper,
    Stack,
    Text,
    useMantineColorScheme,
} from '@mantine/core';
import {
    type ReactElement,
    StrictMode,
    useCallback,
    useEffect,
    useState,
} from 'react';
import { createRoot } from 'react-dom/client';

import { getErrorMessage } from '@/shared/error';
import browser from '@/shared/browser';
import { PROVIDER_AVAILABILITY } from '@/shared/chrome-prompt-api';
import {
    ANALYSIS_MODE,
    OPTIONS_SECTION,
    PREFS_PORT_NAME,
    THEME_PREFERENCE,
    type AnalysisMode,
    type OptionsSection,
    type ThemePreference,
} from '@/shared/constants';
import { PROVIDER_ID } from '@/shared/providers';
import {
    CONNECTION_STATUS,
    TOPSKIP_MESSAGE,
    type ConnectionEntryMessage,
    type ConnectionProviderId,
    type DetectionModelMessage,
    type GetActiveProviderResponse,
    type GetModelSettingsResponse,
    type GetOpenRouterConfigResponse,
    type GetPrefsResponse,
    type GetProviderListResponse,
    type MutateOpenRouterCustomModelResponse,
    type ProviderAvailabilityMessage,
    type ProviderListItem,
    type SaveConnectionKeyResponse,
    type SetOpenRouterConfigResponse,
    type SetAnalysisModeResponse,
    type ValidateOpenRouterModelResponse,
    isPrefsPortMessage,
} from '@/shared/messages';
import {
    toMantineColorScheme,
    topskipColorSchemeManager,
    topskipTheme,
} from '@/shared/theme';
import { ErrorBoundary } from '@/shared/ErrorBoundary';
import { i18n } from '@/shared/i18n/i18n';
import { translator } from '@/shared/i18n/translator';
import {
    AnalysisModePanel,
    ServerProcessingPanel,
} from '@/options/AnalysisModePanel';
import { AppearancePanel } from '@/options/AppearancePanel';
import { ChromeModelPanel } from '@/options/ChromeModelPanel';
import {
    ConnectionPanel,
    type ConnectionTestState,
} from '@/options/ConnectionsPanel';
import {
    ProviderHostAccessActions,
    type ProviderHostAccessActionEffects,
    type ProviderHostAccessActionInput,
} from '@/options/provider-host-access-actions';
import { ProviderHostAccessRequest } from '@/options/provider-host-access-request';
import {
    AddModelDialog,
    ModelSelectionPanel,
} from '@/options/ModelSelectionPanel';
import { buildOpenRouterModelId } from '@/shared/detection-models';
import { OPTIONS_SECTION_HASH_PREFIX } from '@/options/constants';
import { DiagnosticsSection } from '@/options/DiagnosticsSection';
import { CheckIcon } from '@/shared/topskip-icons';
import {
    PROVIDER_HOST_ACCESS_REQUEST_OUTCOME,
    PROVIDER_HOST_ACCESS_STATUS,
} from '@/shared/provider-host-permissions';

/**
 * Toolbar icon reused as the settings brand mark.
 */
const BRAND_ICON_PATH = 'icons/icon128.png';

/**
 * Rendered brand mark size in CSS pixels.
 */
const BRAND_ICON_SIZE_PX = 26;

/**
 * Narrows the Chrome model readiness value read from the background.
 *
 * @param value - `availability` field of the status reply.
 * @returns Whether it is a known readiness state.
 */
function isProviderAvailability(
    value: unknown,
): value is ProviderAvailabilityMessage {
    return Object.values(PROVIDER_AVAILABILITY).some(
        (availability) => availability === value,
    );
}

/**
 * Successful OpenRouter config response used after runtime shape narrowing.
 */
type OpenRouterGetOkPayload = Extract<
    GetOpenRouterConfigResponse,
    { ok: true }
>;

/**
 * Successful active-provider response used by legacy options helpers.
 */
type ActiveProviderGetOkPayload = Extract<
    GetActiveProviderResponse,
    { ok: true }
>;

/**
 * Successful provider-list response used by legacy options helpers.
 */
type ProviderListGetOkPayload = Extract<GetProviderListResponse, { ok: true }>;

/**
 * Sidebar order. Label and description keys stay literal so
 * `pnpm locales info --unused` still recognises them as used.
 */
const OPTIONS_SECTIONS: {
    id: OptionsSection;
    labelKey: string;
    descriptionKey: string;
}[] = [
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
];

const DEFAULT_OPTIONS_SECTION: OptionsSection = OPTIONS_SECTION.Analysis;

/**
 * Hash ids that older builds and bookmarks used for today's sections.
 */
const LEGACY_SECTION_ALIASES: Record<string, OptionsSection> = {
    general: OPTIONS_SECTION.Analysis,
};

/**
 * Finds the sidebar entry for a section.
 *
 * @param sectionId - Section to look up.
 * @returns Section entry; unknown ids resolve to the default section.
 */
function getSectionEntry(sectionId: OptionsSection): (typeof OPTIONS_SECTIONS)[number] {
    return (
        OPTIONS_SECTIONS.find((entry) => entry.id === sectionId) ??
        OPTIONS_SECTIONS[0]
    );
}

/**
 * One localized label per section, shared by the sidebar and section titles.
 *
 * @param sectionId - Section to label.
 * @returns Localized section label.
 */
export function getOptionsSectionLabel(sectionId: OptionsSection): string {
    return translator.getMessage(getSectionEntry(sectionId).labelKey);
}

/**
 * Resolves `options.html#<section>` so a section can be opened directly
 * without changing any setting; unknown hashes fall back to the default.
 *
 * @param hash - `window.location.hash` (with or without the `#`).
 * @returns Matching section id, or `null` when the hash names none.
 */
export function parseOptionsSectionHash(hash: string): OptionsSection | null {
    const id = hash.startsWith(OPTIONS_SECTION_HASH_PREFIX)
        ? hash.slice(OPTIONS_SECTION_HASH_PREFIX.length)
        : hash;
    const section = OPTIONS_SECTIONS.find((entry) => entry.id === id);
    return section?.id ?? LEGACY_SECTION_ALIASES[id] ?? null;
}

/**
 * Keeps provider configuration available only for the intentional BYOK route.
 *
 * @param analysisMode - Current user-selected analysis route.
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
 * @returns Options sidebar navigation.
 */
export function OptionsSidebar(props: {
    activeSection: OptionsSection;
    onSectionChange(sectionId: OptionsSection): void;
}): ReactElement {
    return (
        <aside className="ts-settings-sidebar" data-testid="options-sidebar">
            <div className="ts-settings-brand">
                <img
                    className="ts-brand-mark"
                    src={BRAND_ICON_PATH}
                    width={BRAND_ICON_SIZE_PX}
                    height={BRAND_ICON_SIZE_PX}
                    alt=""
                />
                <span>{translator.getMessage('popup_heading')}</span>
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
                            {getOptionsSectionLabel(section.id)}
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
 * Accessible provider selection cards.
 *
 * @param props - Provider list, active id, and selection callback.
 * @returns Provider choice card group.
 */
export function ProviderChoiceCards(props: {
    providers: ProviderListItem[];
    activeProviderId: string;
    onProviderChange(providerId: string): void;
}): ReactElement {
    return (
        <Group
            data-testid="provider-selector"
            role="radiogroup"
            gap="md"
            align="stretch"
            wrap="wrap"
        >
            {props.providers.map((provider) => {
                const selected = provider.id === props.activeProviderId;
                const isOpenRouter = provider.id === PROVIDER_ID.OpenRouter;
                const title = isOpenRouter
                    ? 'OpenRouter BYOK'
                    : 'Chrome Built-in Prompt API';
                const description = isOpenRouter
                    ? 'Use OpenRouter with your own API key. Supports many leading models.'
                    : 'Use Chrome built-in on-device Prompt API. No external key required.';
                return (
                    <Paper
                        key={provider.id}
                        component="button"
                        type="button"
                        role="radio"
                        aria-label={title}
                        aria-checked={selected}
                        onClick={() => props.onProviderChange(provider.id)}
                        p="md"
                        radius="md"
                        style={{
                            flex: '1 1 14.5rem',
                            textAlign: 'left',
                            border: selected
                                ? '2px solid var(--ts-accent)'
                                : '1px solid var(--ts-border)',
                            background: selected
                                ? 'var(--ts-accent-soft)'
                                : 'var(--ts-surface)',
                            cursor: 'pointer',
                        }}
                    >
                        <Group align="flex-start" wrap="nowrap" gap="sm">
                            <Box
                                aria-hidden="true"
                                style={{
                                    width: '0.875rem',
                                    height: '0.875rem',
                                    borderRadius: '999px',
                                    border: selected
                                        ? '4px solid var(--ts-accent)'
                                        : '1px solid var(--ts-border)',
                                    marginTop: '0.15rem',
                                    background: 'var(--ts-surface)',
                                    flex: '0 0 auto',
                                }}
                            />
                            <Stack gap={3} style={{ minWidth: 0 }}>
                                <Text fw={700} size="sm">
                                    {title}
                                </Text>
                                <Text size="xs" c="dimmed">
                                    {description}
                                </Text>
                            </Stack>
                        </Group>
                    </Paper>
                );
            })}
        </Group>
    );
}

/**
 * Detects errors where retrying `sendMessage` after SW wake-up may succeed.
 *
 * @param err - Error from `runtime.sendMessage`
 * @returns Whether another attempt may help (cold MV3 service worker).
 */
export function isTransientSendMessageFailure(err: unknown): boolean {
    const msg = getErrorMessage(err).toLowerCase();
    return (
        msg.includes('receiving end does not exist') ||
        msg.includes('could not establish connection') ||
        msg.includes('extension context invalidated')
    );
}

/**
 * GET OpenRouter config, retrying when the service worker is not ready yet.
 *
 * @returns Raw message result from the background script
 */
export async function sendGetOpenRouterConfigWithRetry(): Promise<unknown> {
    const maxAttempts = 10;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
            // FIXME rely on typed background responses; narrow errors at boundary.
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.GET_OPENROUTER_CONFIG,
            });
            if (res !== undefined && res !== null) {
                return res;
            }
        } catch (e) {
            lastErr = e;
            if (
                !isTransientSendMessageFailure(e) ||
                attempt === maxAttempts - 1
            ) {
                throw new Error(getErrorMessage(e), { cause: e });
            }
        }
        await new Promise((r) => {
            setTimeout(r, 40 * (attempt + 1));
        });
    }
    if (lastErr !== undefined) {
        throw new Error(getErrorMessage(lastErr));
    }
    throw new Error(translator.getMessage('options_error_bg_no_response'));
}

// FIXME use valibot at the options↔background boundary; document in AGENTS.md.
/**
 * Narrows GET_OPENROUTER_CONFIG responses to the success payload shape.
 *
 * @param res - Untyped runtime response
 * @returns Parsed success payload, or `null` if shape is unusable
 */
export function parseGetOpenRouterConfigOk(
    res: unknown,
): OpenRouterGetOkPayload | null {
    if (typeof res !== 'object' || res === null || !('ok' in res)) {
        return null;
    }
    if (Reflect.get(res, 'ok') !== true) {
        return null;
    }
    const model: unknown = Reflect.get(res, 'model');
    if (typeof model !== 'string') {
        return null;
    }
    if (!('apiKeyMasked' in res)) {
        return null;
    }
    const masked: unknown = Reflect.get(res, 'apiKeyMasked');
    if (masked !== null && typeof masked !== 'string') {
        return null;
    }
    let customModels: string[] = [];
    const rawCustomModels: unknown = Reflect.get(res, 'customModels');
    if (Array.isArray(rawCustomModels)) {
        customModels = rawCustomModels.filter(
            (x): x is string => typeof x === 'string',
        );
    }
    return {
        ok: true,
        model,
        apiKeyMasked: masked,
        customModels,
    };
}

/**
 * Narrows GET_ACTIVE_PROVIDER responses to the success payload shape.
 *
 * @param res - Untyped runtime response
 * @returns Parsed active provider payload, or `null` if shape is unusable
 */
export function parseGetActiveProviderOk(
    res: unknown,
): ActiveProviderGetOkPayload | null {
    if (typeof res !== 'object' || res === null || !('ok' in res)) {
        return null;
    }
    if (Reflect.get(res, 'ok') !== true) {
        return null;
    }
    const providerId: unknown = Reflect.get(res, 'providerId');
    const displayName: unknown = Reflect.get(res, 'displayName');
    if (typeof providerId !== 'string' || typeof displayName !== 'string') {
        return null;
    }
    const modelName: unknown = Reflect.get(res, 'modelName');
    return {
        ok: true,
        providerId,
        displayName,
        modelName: typeof modelName === 'string' ? modelName : '',
    };
}

/**
 * Narrows GET_PROVIDER_LIST responses to the success payload shape.
 *
 * @param res - Untyped runtime response
 * @returns Parsed provider list payload, or `null` if shape is unusable
 */
export function parseGetProviderListOk(
    res: unknown,
): ProviderListGetOkPayload | null {
    if (typeof res !== 'object' || res === null || !('ok' in res)) {
        return null;
    }
    if (Reflect.get(res, 'ok') !== true) {
        return null;
    }
    const rawProviders: unknown = Reflect.get(res, 'providers');
    if (!Array.isArray(rawProviders)) {
        return null;
    }
    const providers = rawProviders.flatMap((item) => {
        if (typeof item !== 'object' || item === null) {
            return [];
        }
        const id: unknown = Reflect.get(item, 'id');
        const displayName: unknown = Reflect.get(item, 'displayName');
        const availability: unknown = Reflect.get(item, 'availability');
        if (
            typeof id !== 'string' ||
            typeof displayName !== 'string' ||
            typeof availability !== 'string'
        ) {
            return [];
        }
        return [
            {
                id,
                displayName,
                availability: availability as ProviderAvailabilityMessage,
            } satisfies ProviderListItem,
        ];
    });
    return {
        ok: true,
        providers,
    };
}

/**
 * Type guard for successful SET_OPENROUTER_CONFIG responses.
 *
 * @param res - Untyped runtime response
 * @returns Whether the payload is a successful OpenRouter SET response
 */
export function isSetOpenRouterOk(
    res: unknown,
): res is Extract<SetOpenRouterConfigResponse, { ok: true }> {
    return (
        typeof res === 'object' &&
        res !== null &&
        'ok' in res &&
        (res as { ok: boolean }).ok === true
    );
}

/**
 * Type guard for successful custom model add/remove responses.
 *
 * @param res - Untyped runtime response
 * @returns Whether the payload is a successful add/remove custom model response
 */
export function isMutateOpenRouterCustomModelOk(
    res: unknown,
): res is Extract<MutateOpenRouterCustomModelResponse, { ok: true }> {
    return (
        typeof res === 'object' &&
        res !== null &&
        'ok' in res &&
        (res as { ok: boolean }).ok === true &&
        'customModels' in res &&
        Array.isArray((res as { customModels: unknown }).customModels)
    );
}

/**
 * Type guard for successful VALIDATE_OPENROUTER_MODEL responses.
 *
 * @param res - Untyped runtime response
 * @returns Whether the payload is a successful validation response
 */
export function isValidateOpenRouterModelOk(
    res: unknown,
): res is Extract<ValidateOpenRouterModelResponse, { ok: true }> {
    return (
        typeof res === 'object' &&
        res !== null &&
        'ok' in res &&
        (res as { ok: boolean }).ok === true &&
        'valid' in res &&
        typeof (res as { valid: unknown }).valid === 'boolean'
    );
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
        await i18n.init();
        const rootEl = document.getElementById('root');
        if (!rootEl) {
            throw new Error('Missing #root');
        }

        createRoot(rootEl).render(
            <StrictMode>
                <MantineProvider
                    theme={topskipTheme}
                    defaultColorScheme="auto"
                    colorSchemeManager={topskipColorSchemeManager}
                >
                    <ErrorBoundary>
                        <OptionsApp />
                    </ErrorBoundary>
                </MantineProvider>
            </StrictMode>,
        );
    }
}

/**
 * Settings page: analysis route and provider setup, appearance,
 * diagnostics and version details.
 *
 * @returns Options page React tree
 */
function OptionsApp(): ReactElement {
    const extensionVersion = browser.runtime.getManifest().version;
    const { setColorScheme } = useMantineColorScheme();
    const [, setLoading] = useState(true);
    const [theme, setTheme] = useState<ThemePreference>(
        THEME_PREFERENCE.System,
    );
    const [themeSaving, setThemeSaving] = useState(false);
    const [themeFeedback, setThemeFeedback] = useState<
        'saved' | 'error' | null
    >(null);
    const [chromeAvailability, setChromeAvailability] =
        useState<ProviderAvailabilityMessage | null>(null);
    const [chromeDownloadBusy, setChromeDownloadBusy] = useState(false);
    const [activeModelId, setActiveModelId] = useState('');
    const [analysisMode, setAnalysisMode] = useState<AnalysisMode>(
        ANALYSIS_MODE.Server,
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
    const [busyProviderId, setBusyProviderId] =
        useState<ConnectionProviderId | null>(null);
    const [testStates, setTestStates] = useState<
        Partial<Record<ConnectionProviderId, ConnectionTestState>>
    >({});
    const [addBusy, setAddBusy] = useState(false);
    const [addModelOpen, setAddModelOpen] = useState(false);
    const [addModelError, setAddModelError] = useState<string | null>(null);
    const [removeBusySlug, setRemoveBusySlug] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [activeSection, setActiveSection] = useState<OptionsSection>(
        // Read once on load; the page never writes the hash back.
        () =>
            parseOptionsSectionHash(window.location.hash) ??
            DEFAULT_OPTIONS_SECTION,
    );

    useEffect(() => {
        setColorScheme(toMantineColorScheme(theme));
    }, [setColorScheme, theme]);

    const activeModel = models.find((model) => model.id === activeModelId);
    const usesChromeModel =
        analysisMode === ANALYSIS_MODE.Byok &&
        activeModel?.providerId === PROVIDER_ID.ChromePromptApi;

    const refreshChromeAvailability = useCallback(async (): Promise<void> => {
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.GET_CHROME_PROMPT_API_STATUS,
            });
            const availability: unknown =
                typeof res === 'object' && res !== null
                    ? Reflect.get(res, 'availability')
                    : undefined;
            setChromeAvailability(
                isProviderAvailability(availability) ? availability : null,
            );
        } catch {
            setChromeAvailability(null);
        }
    }, []);

    useEffect(() => {
        if (!usesChromeModel) {
            return;
        }
        // The Chrome model card mirrors the background's readiness check.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refreshChromeAvailability();
    }, [refreshChromeAvailability, usesChromeModel]);

    // Only the selected model's provider needs a key, so settings show that
    // one connection instead of every provider's.
    const activeConnection = activeModel?.requiresConnection
        ? connections.find(
                (entry) => entry.providerId === activeModel.providerId,
            )
        : undefined;

    const load = useCallback(async (): Promise<boolean> => {
        setLoading(true);
        setError(null);
        const safeLoadError = translator.getMessage(
            'options_error_load_failed',
        );
        try {
            const [res, prefsRes]: [unknown, unknown] = await Promise.all([
                browser.runtime.sendMessage({
                    type: TOPSKIP_MESSAGE.GET_MODEL_SETTINGS,
                }),
                browser.runtime.sendMessage({
                    type: TOPSKIP_MESSAGE.GET_PREFS,
                }),
            ]);
            if (
                typeof res !== 'object' ||
                res === null ||
                Reflect.get(res, 'ok') !== true
            ) {
                setError(safeLoadError);
                return false;
            }
            const data = res as Extract<GetModelSettingsResponse, { ok: true }>;
            if (
                typeof prefsRes !== 'object' ||
                prefsRes === null ||
                Reflect.get(prefsRes, 'ok') !== true
            ) {
                setError(safeLoadError);
                return false;
            }
            const prefsData = prefsRes as Extract<
                GetPrefsResponse,
                { ok: true }
            >;
            setActiveModelId(data.activeModelId);
            setAnalysisMode(prefsData.prefs.analysisMode);
            setTheme(prefsData.prefs.theme);
            setModels(data.models);
            setConnections(data.connections);
            setCustomModels(data.customOpenRouterModels);
            return true;
        } catch {
            setError(safeLoadError);
            return false;
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        // Initial background synchronization intentionally owns loading state.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load();
    }, [load]);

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
                typeof res !== 'object' ||
                res === null ||
                Reflect.get(res, 'ok') !== true
            ) {
                const rawError: unknown =
                    typeof res === 'object' && res !== null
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
                void load();
            }
        });
        return () => {
            port.disconnect();
        };
    }, [load]);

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
            const saved =
                typeof res === 'object' &&
                res !== null &&
                Reflect.get(res, 'ok') === true;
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
            await refreshChromeAvailability();
        }
    };

    const onModelChange = async (modelId: string): Promise<void> => {
        setError(null);
        const previousModelId = activeModelId;
        setActiveModelId(modelId);
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SET_ACTIVE_MODEL,
                modelId,
            });
            if (
                typeof res !== 'object' ||
                res === null ||
                Reflect.get(res, 'ok') !== true
            ) {
                const rawError: unknown =
                    typeof res === 'object' && res !== null
                        ? Reflect.get(res, 'error')
                        : null;
                setActiveModelId(previousModelId);
                setError(
                    typeof rawError === 'string'
                        ? rawError
                        : translator.getMessage('options_error_switch_model'),
                );
                return;
            }
            await load();
        } catch (e) {
            setActiveModelId(previousModelId);
            setError(getErrorMessage(e));
        }
    };

    const onConnectionDraftChange = (
        providerId: ConnectionProviderId,
        value: string,
    ): void => {
        setConnectionDrafts((current) => ({ ...current, [providerId]: value }));
        setTestStates((current) => ({
            ...current,
            [providerId]: { kind: 'idle' },
        }));
    };

    const onSaveConnection = async (
        providerId: ConnectionProviderId,
    ): Promise<void> => {
        setError(null);
        setBusyProviderId(providerId);
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.SAVE_CONNECTION_KEY,
                providerId,
                apiKey: connectionDrafts[providerId],
            });
            if (
                typeof res !== 'object' ||
                res === null ||
                Reflect.get(res, 'ok') !== true
            ) {
                const rawError: unknown =
                    typeof res === 'object' && res !== null
                        ? Reflect.get(res, 'error')
                        : null;
                setError(
                    typeof rawError === 'string'
                        ? rawError
                        : translator.getMessage('options_error_save_failed'),
                );
                return;
            }
            const saved = res as Extract<
                SaveConnectionKeyResponse,
                { ok: true }
            >;
            setConnectionDrafts((current) => ({
                ...current,
                [providerId]: '',
            }));
            setConnections((current) =>
                current.map((entry) =>
                    entry.providerId === providerId
                        ? {
                                ...entry,
                                apiKeyMasked: saved.apiKeyMasked,
                                status:
                                  saved.apiKeyMasked === null
                                      ? 'missing'
                                      : 'saved',
                            }
                        : entry,
                ),
            );
            await load();
        } catch (e) {
            setError(getErrorMessage(e));
        } finally {
            setBusyProviderId(null);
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
                connection?.status === CONNECTION_STATUS.Saved ||
                connectionDrafts[providerId].trim().length > 0,
            hostAccessStatus:
                connection?.hostAccessStatus ??
                PROVIDER_HOST_ACCESS_STATUS.Missing,
        };
    };

    const createHostAccessActionEffects =
        (): ProviderHostAccessActionEffects => ({
            request: (providerId) =>
                ProviderHostAccessRequest.request(providerId),
            reload: load,
            sendTest: (providerId) =>
                browser.runtime.sendMessage({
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
                const kind =
                    outcome ===
                    PROVIDER_HOST_ACCESS_REQUEST_OUTCOME.Denied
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
                setConnections((current) =>
                    current.map((entry) =>
                        entry.providerId === providerId
                            ? {
                                    ...entry,
                                    hostAccessStatus:
                                        PROVIDER_HOST_ACCESS_STATUS.Missing,
                                }
                            : entry,
                    ),
                );
            },
        });

    const onGrantHostAccess = (
        providerId: ConnectionProviderId,
    ): void => {
        ProviderHostAccessActions.grant(
            createHostAccessActionInput(providerId),
            createHostAccessActionEffects(),
        );
    };

    const onTestConnection = (providerId: ConnectionProviderId): void => {
        ProviderHostAccessActions.test(
            createHostAccessActionInput(providerId),
            createHostAccessActionEffects(),
        );
    };

    const onAddCustomModel = async (): Promise<void> => {
        const slug = newModelDraft.trim();
        setAddModelError(null);
        setAddBusy(true);
        try {
            const validationRes: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.VALIDATE_OPENROUTER_MODEL,
                slug,
                apiKey: connectionDrafts.openrouter,
            });
            if (!isValidateOpenRouterModelOk(validationRes)) {
                setAddModelError(
                    translator.getMessage('options_error_validate_model'),
                );
                return;
            }
            if (!validationRes.valid) {
                setAddModelError(
                    validationRes.error ??
                        translator.getMessage('options_error_add_model'),
                );
                return;
            }

            const addRes: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.ADD_OPENROUTER_CUSTOM_MODEL,
                slug,
            });
            if (!isMutateOpenRouterCustomModelOk(addRes)) {
                setAddModelError(
                    translator.getMessage('options_error_add_model'),
                );
                return;
            }
            setNewModelDraft('');
            setAddModelOpen(false);
            // The design selects the model the user just added.
            await onModelChange(buildOpenRouterModelId(slug));
        } catch (e) {
            setAddModelError(getErrorMessage(e));
        } finally {
            setAddBusy(false);
        }
    };

    const onRemoveCustomModel = async (slug: string): Promise<void> => {
        setError(null);
        setRemoveBusySlug(slug);
        try {
            const res: unknown = await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.REMOVE_OPENROUTER_CUSTOM_MODEL,
                slug,
            });
            if (!isMutateOpenRouterCustomModelOk(res)) {
                setError(translator.getMessage('options_error_remove_model'));
                return;
            }
            await load();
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
                    <span className="ts-autosave">
                        <CheckIcon size={12} color="currentColor" />
                        {translator.getMessage('options_autosave')}
                    </span>
                </div>
                <SectionHeading sectionId={activeSection} />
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
                                        busy={
                                            busyProviderId ===
                                            activeConnection.providerId
                                        }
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
                                            void onSaveConnection(
                                                activeConnection.providerId,
                                            );
                                        }}
                                        onTest={() => {
                                            onTestConnection(
                                                activeConnection.providerId,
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
