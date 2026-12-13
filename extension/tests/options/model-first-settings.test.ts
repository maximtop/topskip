import { readFileSync } from 'node:fs';
import path from 'node:path';

import { MantineProvider } from '@mantine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {

    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { AnalysisModePanel, ServerProcessingPanel } from '@/options/AnalysisModePanel';
import { AppearancePanel } from '@/options/AppearancePanel';
import { ChromeModelPanel } from '@/options/ChromeModelPanel';
import {
    ConnectionPanel,
    type ConnectionTestState,
} from '@/options/ConnectionsPanel';
import { ModelSelectionPanel } from '@/options/ModelSelectionPanel';
import { applyOptionsMetadata, shouldShowByokSettings } from '@/options/options';
import { PROVIDER_AVAILABILITY } from '@/shared/chrome-prompt-api';
import { ANALYSIS_MODE, THEME_PREFERENCE } from '@/shared/constants';
import { i18n } from '@/shared/i18n/i18n';
import { translator } from '@/shared/i18n/translator';
import { topskipTheme } from '@/shared/theme';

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
            },
        },
    };
});

function render(element: ReturnType<typeof createElement>): string {
    return renderToStaticMarkup(
        createElement(MantineProvider, { theme: topskipTheme }, element),
    );
}

describe('model-first settings panels', () => {
    it('offers download only while the local provider needs it', () => {
        const panel = (availability: typeof PROVIDER_AVAILABILITY[keyof typeof PROVIDER_AVAILABILITY]): string => {
            return render(createElement(ChromeModelPanel, {
                availability,
                downloadBusy: false,
                onDownload: vi.fn(),
            }));
        };
        expect(panel(PROVIDER_AVAILABILITY.DOWNLOADABLE)).toContain('Download model');
        expect(panel(PROVIDER_AVAILABILITY.AVAILABLE)).not.toContain('Download model');
    });

    it.each([
        [ANALYSIS_MODE.Server, 'TopSkip server'],
        [ANALYSIS_MODE.Byok, 'Your API key or local model'],
    ] as const)('renders the explicit %s mode selector', (value, label) => {
        const html = render(
            createElement(AnalysisModePanel, {
                value,
                disabled: false,
                onChange: () => {},
            }),
        );

        expect(html).toContain('Analysis mode');
        expect(html).toContain('TopSkip server');
        expect(html).toContain('Your API key or local model');
        expect(html).toContain(label);
        expect(html).toContain('role="radiogroup"');
        const radios = html.match(/<button\b[^>]*role="radio"[^>]*>.*?<\/button>/gu) ?? [];
        expect(radios).toHaveLength(2);
        for (const radio of radios) {
            expect(radio).toContain(`aria-checked="${radio.includes(label)}"`);
        }
        expect(html).toContain(
            value === ANALYSIS_MODE.Byok
                ? 'Uses your configured provider in this extension.'
                : 'Uses TopSkip analysis and shared cached results.',
        );
    });

    it('reveals retained provider controls only in Private BYOK mode', () => {
        expect(shouldShowByokSettings(ANALYSIS_MODE.Server)).toBe(false);
        expect(shouldShowByokSettings(ANALYSIS_MODE.Byok)).toBe(true);
    });

    const models = [
        {
            id: 'openai:gpt-5.2',
            label: 'GPT-5.2',
            providerId: 'openai',
            providerLabel: 'OpenAI',
            modelName: 'gpt-5.2',
            requiresConnection: true,
            availability: 'available',
        },
        {
            id: 'openrouter:vendor/custom',
            label: 'vendor/custom',
            providerId: 'openrouter',
            providerLabel: 'OpenRouter',
            modelName: 'vendor/custom',
            requiresConnection: true,
            availability: 'available',
        },
    ] as const;

    it('picks a provider and one of its models in one Model card', () => {
        const html = render(
            createElement(ModelSelectionPanel, {
                activeModelId: 'openai:gpt-5.2',
                models: [...models],
                customOpenRouterModels: ['vendor/custom'],
                removeBusySlug: null,
                onModelChange: () => {},
                onAddModel: () => {},
                onRemoveCustomModel: () => {},
            }),
        );
        expect(html).toContain('>Model<');
        expect(html).toContain('>Provider<');
        expect(html).toContain('>Analysis model<');
        expect(html).toContain('>GPT-5.2<');
        // Only the selected provider's models are offered.
        expect(html).not.toContain('>vendor/custom<');
        // Custom models belong to OpenRouter, so OpenAI has no add link.
        expect(html).not.toContain('Add model');
        expect(html).not.toContain('Remove this model');
    });

    it('offers adding and removing custom OpenRouter models', () => {
        const html = render(
            createElement(ModelSelectionPanel, {
                activeModelId: 'openrouter:vendor/preset',
                models: [...models, { ...models[1], id: 'openrouter:vendor/preset', modelName: 'vendor/preset' }],
                customOpenRouterModels: ['vendor/custom', 'vendor/other'],
                removeBusySlug: null,
                onModelChange: () => {},
                onAddModel: () => {},
                onRemoveCustomModel: () => {},
            }),
        );
        expect(html).toContain('+ Add model');
        expect(html).toContain('aria-label="Remove this model vendor/custom"');
        expect(html).toContain('aria-label="Remove this model vendor/other"');
        expect(html).not.toContain('aria-label="Remove this model vendor/preset"');
    });

    it('renders the key and host access of the selected provider', () => {
        const html = render(
            createElement(ConnectionPanel, {
                connection: {
                    providerId: 'openrouter',
                    providerLabel: 'OpenRouter',
                    requiredForActiveModel: true,
                    apiKeyMasked: '****4321',
                    status: 'saved',
                    hostAccessStatus: 'missing',
                },
                draft: '',
                busy: false,
                testState: undefined,
                onDraftChange: () => {},
                onSave: () => {},
                onTest: () => {},
                onGrantHostAccess: () => {},
            }),
        );
        expect(html).toContain('>Connection<');
        expect(html).toContain('Key saved');
        expect(html).toContain('OpenRouter API key');
        expect(html).toContain('placeholder="****4321"');
        expect(html).toContain('Access required');
        expect(html).toContain(
            'OpenRouter needs access to openrouter.ai only for Private BYOK requests.',
        );
        expect(html).toContain('Allow access');
        expect(html).not.toContain('Test connection');
    });

    it('offers a connection test once access is granted', () => {
        const html = render(
            createElement(ConnectionPanel, {
                connection: {
                    providerId: 'openai',
                    providerLabel: 'OpenAI',
                    requiredForActiveModel: true,
                    apiKeyMasked: null,
                    status: 'missing',
                    hostAccessStatus: 'granted',
                },
                draft: '',
                busy: false,
                testState: undefined,
                onDraftChange: () => {},
                onSave: () => {},
                onTest: () => {},
                onGrantHostAccess: () => {},
            }),
        );
        expect(html).toContain('Key missing');
        expect(html).toContain('Access granted');
        expect(html).toContain('Test connection');
        expect(html).not.toContain('Allow access');
    });

    it.each([
        [{ kind: 'access_denied' }, 'Access was not allowed.'],
        [{ kind: 'access_request_failed' }, 'Could not request access.'],
        [
            { kind: 'host_access_required' },
            'Allow provider access before testing this connection.',
        ],
        [{ kind: 'error' }, 'Connection test failed.'],
    ] satisfies [ConnectionTestState, string][])(
        'renders safe localized connection feedback for $kind',
        (testState, expected) => {
            const html = render(
                createElement(ConnectionPanel, {
                    connection: {
                        providerId: 'openrouter',
                        providerLabel: 'OpenRouter',
                        requiredForActiveModel: true,
                        apiKeyMasked: '****4321',
                        status: 'saved',
                        hostAccessStatus: 'missing',
                    },
                    draft: '',
                    busy: false,
                    testState,
                    onDraftChange: () => {},
                    onSave: () => {},
                    onTest: () => {},
                    onGrantHostAccess: () => {},
                }),
            );

            expect(html).toContain(expected);
            expect(html).not.toContain('raw provider failure');
        },
    );
});

it.each([
    [null, ''],
    ['saved', 'Theme applied'],
    ['error', 'Could not save the theme. Try again.'],
] as const)('announces the theme result for %s', (feedback, message) => {
    const html = render(createElement(AppearancePanel, {
        theme: THEME_PREFERENCE.Light,
        saving: false,
        feedback,
        locale: 'en',
        onThemeChange: () => {},
    }));
    expect(html).toContain(`role="status">${message}</p>`);
});

it.each([
    ['en', 'en', 'TopSkip settings'],
    ['ru', 'ru', 'Настройки TopSkip'],
    ['pt_br', 'pt-BR', 'Configurações do TopSkip'],
])('sets the translated tab title and reading language for %s', (locale, lang, title) => {
    const doc = { title: '', documentElement: { lang: '' } };
    vi.spyOn(i18n, 'getUILanguage').mockReturnValue(locale);
    vi.spyOn(translator, 'getMessage').mockImplementation((key) => (key === 'options_page_title' ? title : ''));
    try {
        applyOptionsMetadata(doc);
        expect(doc).toEqual({ title, documentElement: { lang } });
    } finally {
        vi.restoreAllMocks();
    }
});

it('identifies the caption data sent for server analysis', () => {
    const html = render(createElement(ServerProcessingPanel));
    expect(html).toContain('Timed captions');
    expect(html).toContain('video ID');
    expect(html).toContain('caption language');
});
