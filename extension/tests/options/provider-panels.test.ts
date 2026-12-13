import { MantineProvider } from '@mantine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {

    describe,
    expect,
    it,
    vi,
} from 'vitest';

import {
    AboutSettingsSection,
    OptionsSidebar,
} from '@/options/options';
import { topskipTheme } from '@/shared/theme';

vi.mock('@/shared/browser', () => ({
    default: {
        i18n: {
            getMessage: vi.fn((key: string) => {
                const messages: Record<string, string> = {
                    popup_heading: 'TopSkip',
                    options_section_analysis: 'Analysis',
                    options_section_appearance: 'Appearance',
                    options_section_diagnostics: 'Diagnostics',
                    options_section_about: 'About',
                    options_sidebar_nav_aria: 'Settings sections',
                    options_about_platform: 'Platform',
                    options_about_platform_value: 'Chrome extension',
                    options_about_heading: 'About TopSkip',
                    options_about_description:
                        'Automatically skip detected sponsor and promo segments on YouTube.',
                    options_about_version_label: 'Version',
                };
                return messages[key] ?? key;
            }),
        },
        runtime: {
            sendMessage: vi.fn(),
            connect: vi.fn(),
            onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
            openOptionsPage: vi.fn(),
            getManifest: vi.fn(() => ({ version: '0.1.0' })),
        },
    },
}));

function renderWithMantine(element: ReturnType<typeof createElement>): string {
    return renderToStaticMarkup(
        createElement(
            MantineProvider,
            { theme: topskipTheme, defaultColorScheme: 'auto' },
            element,
        ),
    );
}

describe('OptionsSidebar', () => {
    it('renders every section in order with the active one marked', () => {
        const html = renderWithMantine(
            createElement(OptionsSidebar, {
                activeSection: 'analysis',
                onSectionChange: () => {},
            }),
        );

        expect(html).toContain('TopSkip');
        expect(html).toContain('aria-label="Settings sections"');
        const order = ['Analysis', 'Appearance', 'Diagnostics', 'About'].map(
            (label) => html.indexOf(`>${label}<`),
        );
        expect(order.every((index) => index >= 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(html).toContain('aria-current="page"');
        expect(html).not.toContain('Shortcuts');
    });
});

describe('AboutSettingsSection', () => {
    it('renders minimal extension metadata', () => {
        const html = renderWithMantine(
            createElement(AboutSettingsSection, {
                extensionVersion: '2.3.4',
            }),
        );

        expect(html).toContain('About TopSkip');
        expect(html).toContain('Automatically skip detected sponsor');
        expect(html).toContain('Version');
        expect(html).toContain('v2.3.4');
        expect(html).toContain('Chrome extension');
    });
});
