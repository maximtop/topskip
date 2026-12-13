/**
 * @file Bounded requests from the toolbar to the active watch tab.
 */

import { POPUP_TAB_REQUEST_TIMEOUT_MS } from '@/popup/constants';
import browser from '@/shared/browser';
import {
    OPTIONS_PAGE_PATH,
    type OptionsSection,
} from '@/shared/constants';
import {
    TOPSKIP_MESSAGE,
    type RetryAnalysisResponse,
    type PlaybackPositionResponse,
} from '@/shared/messages';
import { withReplyTimeout } from '@/ui/with-reply-timeout';

/**
 * Popup actions that reach the active tab or open settings. The tab id comes
 * from the background's detection reply, so the popup needs no `tabs`
 * permission: `tabs.sendMessage`, `tabs.reload` and `tabs.create` work
 * without it. Static API only.
 */
export class PopupTabActions {
    /**
     * Sends one message to the tab's content script; a missing listener (an
     * orphaned or never-injected page) and a lost reply both resolve `null`.
     *
     * @param tabId - Active tab reported by the background.
     * @param type - Content message type.
     *
     * @returns Raw reply, or `null` when nothing answered in time.
     */
    private static async request(
        tabId: number,
        type: typeof TOPSKIP_MESSAGE.GET_PLAYBACK_POSITION | typeof TOPSKIP_MESSAGE.RETRY_ANALYSIS,
    ): Promise<unknown> {
        try {
            return await withReplyTimeout(
                () => browser.tabs.sendMessage(tabId, { type }),
                POPUP_TAB_REQUEST_TIMEOUT_MS,
                'Tab request timed out.',
            ) ?? null;
        } catch {
            return null;
        }
    }

    /**
     * Reads the player position for the popup timeline.
     *
     * @param tabId - Active tab reported by the background.
     *
     * @returns Position snapshot, or `null` when the page did not answer.
     */
    static async readPlaybackPosition(
        tabId: number,
    ): Promise<PlaybackPositionResponse | null> {
        const reply = await PopupTabActions.request(
            tabId,
            TOPSKIP_MESSAGE.GET_PLAYBACK_POSITION,
        );
        // The bundled watch script owns this reply.
        return reply as PlaybackPositionResponse | null;
    }

    /**
     * Restarts analysis in the page. When the content script cannot restart
     * (it is gone after an extension update, or it has no route), reloading
     * the page is the only way to run the analysis again.
     *
     * @param tabId - Active tab reported by the background.
     *
     * @returns Promise resolved once the retry or reload was requested.
     */
    static async retryAnalysis(tabId: number): Promise<void> {
        const reply = await PopupTabActions.request(
            tabId,
            TOPSKIP_MESSAGE.RETRY_ANALYSIS,
        );
        // The bundled watch script owns this reply.
        const result = reply as RetryAnalysisResponse | null;
        if (result?.restarted) {
            return;
        }
        await PopupTabActions.reloadTab(tabId);
    }

    /**
     * Reloads the video page so capture starts from a fresh player.
     *
     * @param tabId - Active tab reported by the background.
     *
     * @returns Promise resolved once Chrome accepted the reload.
     */
    static async reloadTab(tabId: number): Promise<void> {
        await browser.tabs.reload(tabId);
    }

    /**
     * Opens settings, optionally at one section. `openOptionsPage` cannot
     * carry a hash, so deep links open the page URL directly.
     *
     * @param section - Section to show, or `undefined` for the default.
     *
     * @returns Promise resolved once the page was requested.
     */
    static async openOptions(section?: OptionsSection): Promise<void> {
        if (section === undefined) {
            await browser.runtime.openOptionsPage();
            return;
        }
        await browser.tabs.create({
            url: browser.runtime.getURL(`${OPTIONS_PAGE_PATH}#${section}`),
        });
    }
}
