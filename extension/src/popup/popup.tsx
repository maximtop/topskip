/**
 * @file Popup bundle bootstrap: mounts the React app under `#root`.
 */

import '@mantine/core/styles.css';
import '@/shared/topskip-design.css';
import '@/popup/popup.css';

import { MantineProvider } from '@mantine/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { PreferencesStore } from '@/popup/preferences-store';
import { ErrorBoundary } from '@/shared/ErrorBoundary';
import { i18n } from '@/shared/i18n/i18n';
import { toMantineColorScheme, topskipColorSchemeManager, topskipTheme } from '@/shared/theme';

import { PopupApp } from './PopupApp';

/**
 * Popup bundle bootstrap; not instantiable.
 */
export class Popup {
    /**
     * Mounts the React app under `#root`.
     *
     * @returns Promise resolving after i18n init and render
     */
    static async init(): Promise<void> {
        const store = new PreferencesStore();
        await Promise.all([i18n.init(), store.load().catch(() => undefined)]);
        const rootEl = document.getElementById('root');
        if (!rootEl) {
            throw new Error('Missing #root');
        }

        createRoot(rootEl).render(
            <StrictMode>
                <MantineProvider
                    theme={topskipTheme}
                    defaultColorScheme={toMantineColorScheme(store.theme)}
                    colorSchemeManager={topskipColorSchemeManager}
                >
                    <ErrorBoundary>
                        <PopupApp store={store} />
                    </ErrorBoundary>
                </MantineProvider>
            </StrictMode>,
        );
    }
}
