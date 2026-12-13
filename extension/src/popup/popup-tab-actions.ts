/**
 * @file Bounded requests from the toolbar to the active watch tab.
 */

import { POPUP_TAB_REQUEST_TIMEOUT_MS } from '@/popup/constants';
import browser from '@/shared/browser';
import {
    TOPSKIP_MESSAGE,
    type RetryAnalysisResponse,
    type PlaybackPositionResponse,
} from '@/shared/messages';
import { OPTIONS_SECTION_KEY, formatSectionHash } from '@/shared/options-section';
import { withReplyTimeout } from '@/ui/with-reply-timeout';

import type { OptionsSection } from '@/shared/constants';

/**
 * Popup actions that reach the active tab or open settings. The tab id comes
 * from the background's detection reply, so the popup needs no `tabs`
 * permission: `tabs.sendMessage`, `tabs.reload` and `runtime.openOptionsPage` work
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
     * A reply from an inactive page is authoritative. Only a missing
     * listener or lost reply needs a reload to restore the route.
     *
     * @param tabId - Active tab reported by the background.
     *
     * @returns Restart decision, or null after requesting a reload.
     */
    static async retryAnalysis(tabId: number): Promise<boolean | null> {
        const reply = await PopupTabActions.request(
            tabId,
            TOPSKIP_MESSAGE.RETRY_ANALYSIS,
        );
        // The bundled watch script owns this reply.
        const result = reply as RetryAnalysisResponse | null;
        if (result !== null) {
            return result.restarted;
        }
        await PopupTabActions.reloadTab(tabId);
        return null;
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
     * Store the target before focus moves and the popup closes.
     *
     * @param section - Omit to keep the current section on an open page.
     *
     * @throws {Error} When the browser cannot open settings.
     */
    static async openOptions(section?: OptionsSection): Promise<void> {
        if (section !== undefined) {
            await browser.storage.session.set({ [OPTIONS_SECTION_KEY]: formatSectionHash(section) });
        }
        try {
            await browser.runtime.openOptionsPage();
        } catch (error) {
            if (section !== undefined) {
                await browser.storage.session.remove(OPTIONS_SECTION_KEY);
            }
            throw error;
        }
    }
}
