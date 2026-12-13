/**
 * @file Popup bundle bootstrap: mounts the React app under `#root`.
 */

import '@mantine/core/styles.css';
import '@/shared/topskip-design.css';
import '@/popup/popup.css';

import { MantineProvider } from '@mantine/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ErrorBoundary } from '@/shared/ErrorBoundary';
import { i18n } from '@/shared/i18n/i18n';
import { topskipColorSchemeManager, topskipTheme } from '@/shared/theme';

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
                        <PopupApp />
                    </ErrorBoundary>
                </MantineProvider>
            </StrictMode>,
        );
    }
}
