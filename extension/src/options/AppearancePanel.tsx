/**
 * @file Theme selection and the browser language shown in settings.
 */

import { ChoiceGroup, type ChoiceOption } from '@/options/ChoiceGroup';
import { THEME_PREFERENCE, type ThemePreference } from '@/shared/constants';
import { translator } from '@/shared/i18n/translator';

import type { ReactElement } from 'react';

/**
 * Miniature page drawn in each theme card. Light and dark previews use fixed
 * palettes so they read correctly whichever theme is active.
 *
 * @param props - Theme the preview stands for.
 * @param props.theme - Palette shown by this preview.
 *
 * @returns Decorative preview tile.
 */
function ThemePreview(props: { theme: ThemePreference }): ReactElement {
    return (
        <span
            className={`ts-theme-preview ts-theme-preview-${props.theme}`}
            aria-hidden="true"
        >
            <span className="ts-preview-sidebar" />
            <span>
                <span className="ts-preview-type">
                    {translator.getMessage('options_theme_sample')}
                </span>
                <span className="ts-preview-line" />
                <span className="ts-preview-line ts-preview-line-short" />
            </span>
        </span>
    );
}

/**
 * Theme cards in the order the design shows them.
 *
 * @returns Localized theme options.
 */
function getThemeOptions(): ChoiceOption<ThemePreference>[] {
    return [
        {
            value: THEME_PREFERENCE.Light,
            label: translator.getMessage('options_theme_light'),
            hint: translator.getMessage('options_theme_light_hint'),
            preview: <ThemePreview theme={THEME_PREFERENCE.Light} />,
        },
        {
            value: THEME_PREFERENCE.Dark,
            label: translator.getMessage('options_theme_dark'),
            hint: translator.getMessage('options_theme_dark_hint'),
            preview: <ThemePreview theme={THEME_PREFERENCE.Dark} />,
        },
        {
            value: THEME_PREFERENCE.System,
            label: translator.getMessage('options_theme_system'),
            hint: translator.getMessage('options_theme_system_hint'),
            preview: <ThemePreview theme={THEME_PREFERENCE.System} />,
        },
    ];
}

/**
 * Display name of the UI language in that language, falling back to the
 * locale code where the runtime has no name for it.
 *
 * @param locale - Active UI locale (for example `pt_BR`).
 *
 * @returns Human-readable language name.
 */
export function getLanguageDisplayName(locale: string): string {
    const tag = locale.replace('_', '-');
    try {
        return new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? tag;
    } catch {
        return tag;
    }
}

/**
 * Appearance settings: one theme for the popup and settings, plus the UI
 * language, which follows the browser and is shown for reference.
 *
 * @param props - Stored theme, save state and change callback.
 * @param props.theme - Selected shared theme.
 * @param props.saving - Whether a preference write is pending.
 * @param props.feedback - Outcome of the latest save attempt.
 * @param props.locale - Browser locale used for the language label.
 * @param props.onThemeChange - Persists a newly selected theme.
 *
 * @returns Appearance section content.
 */
export function AppearancePanel(props: {
    theme: ThemePreference;
    saving: boolean;
    feedback: 'saved' | 'error' | null;
    locale: string;
    onThemeChange(theme: ThemePreference): void;
}): ReactElement {
    const heading = translator.getMessage('options_theme_heading');
    return (
        <>
            <section className="ts-card" data-testid="options-appearance-theme">
                <h2>{heading}</h2>
                <p className="ts-card-lead">
                    {translator.getMessage('options_theme_description')}
                </p>
                <ChoiceGroup
                    label={heading}
                    value={props.theme}
                    disabled={props.saving}
                    className="ts-theme-grid"
                    testId="theme-choices"
                    options={getThemeOptions()}
                    onChange={(theme) => {
                        props.onThemeChange(theme);
                    }}
                />
                <p
                    className={
                        props.feedback === 'error'
                            ? 'ts-feedback ts-feedback-error'
                            : 'ts-feedback'
                    }
                    role="status"
                >
                    {props.feedback === null
                        ? null
                        : translator.getMessage(
                            props.feedback === 'saved'
                                ? 'options_theme_saved'
                                : 'options_theme_save_error',
                        )}
                </p>
            </section>
            <section className="ts-card">
                <dl className="ts-definition-list ts-definition-list-flush">
                    <div>
                        <dt>{translator.getMessage('options_language_label')}</dt>
                        <dd>
                            {getLanguageDisplayName(props.locale)}
                            <small>
                                {translator.getMessage('options_language_note')}
                            </small>
                        </dd>
                    </div>
                </dl>
            </section>
        </>
    );
}
