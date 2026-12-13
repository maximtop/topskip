import {

    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { POPUP_TAB_REQUEST_TIMEOUT_MS } from '@/popup/constants';
import { PopupTabActions } from '@/popup/popup-tab-actions';
import { TOPSKIP_MESSAGE } from '@/shared/messages';
import { OPTIONS_SECTION_KEY } from '@/shared/options-section';

const mocks = vi.hoisted(() => ({
    tabsSendMessage: vi.fn(),
    tabsReload: vi.fn(),
    set: vi.fn(),
    remove: vi.fn(),
    openOptionsPage: vi.fn(),
}));

vi.mock('@/shared/browser', () => ({
    default: {
        tabs: {
            sendMessage: mocks.tabsSendMessage,
            reload: mocks.tabsReload,

        },
        storage: { session: { set: mocks.set, remove: mocks.remove } },
        runtime: {
            openOptionsPage: mocks.openOptionsPage,
            getURL: (path: string) => `chrome-extension://id/${path}`,
        },
    },
}));

const TAB_ID = 7;

describe('PopupTabActions', () => {
    beforeEach(() => {
        mocks.tabsReload.mockResolvedValue(undefined);

        mocks.openOptionsPage.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.resetAllMocks();
    });

    it('reads the player position from the tab', async () => {
        const position = {
            ok: true,
            videoId: 'dQw4w9WgXcQ',
            currentTimeSec: 12.5,
            durationSec: 300,
        };
        mocks.tabsSendMessage.mockResolvedValue(position);

        await expect(
            PopupTabActions.readPlaybackPosition(TAB_ID),
        ).resolves.toEqual(position);
        expect(mocks.tabsSendMessage).toHaveBeenCalledWith(TAB_ID, {
            type: TOPSKIP_MESSAGE.GET_PLAYBACK_POSITION,
        });
    });

    it('treats a missing content script as no position', async () => {
        mocks.tabsSendMessage.mockRejectedValue(
            new Error('Receiving end does not exist.'),
        );

        await expect(
            PopupTabActions.readPlaybackPosition(TAB_ID),
        ).resolves.toBeNull();
    });

    it('gives up on a lost reply after the timeout', async () => {
        vi.useFakeTimers();
        mocks.tabsSendMessage.mockReturnValue(new Promise(() => {
            // Keep the tab reply pending so only the timeout can settle the read.
        }));

        const pending = PopupTabActions.readPlaybackPosition(TAB_ID);
        await vi.advanceTimersByTimeAsync(POPUP_TAB_REQUEST_TIMEOUT_MS);

        await expect(pending).resolves.toBeNull();
    });

    it.each([true, false])('keeps the tab in place for restarted=%s', async (restarted) => {
        mocks.tabsSendMessage.mockResolvedValue({ ok: true, restarted });

        await expect(PopupTabActions.retryAnalysis(TAB_ID)).resolves.toBe(restarted);

        expect(mocks.tabsSendMessage).toHaveBeenCalledWith(TAB_ID, {
            type: TOPSKIP_MESSAGE.RETRY_ANALYSIS,
        });
        expect(mocks.tabsReload).not.toHaveBeenCalled();
    });

    it.each([undefined, null])('reloads once for an absent reply (%s)', async (reply) => {
        mocks.tabsSendMessage.mockResolvedValue(reply);

        await expect(PopupTabActions.retryAnalysis(TAB_ID)).resolves.toBeNull();

        expect(mocks.tabsReload).toHaveBeenCalledExactlyOnceWith(TAB_ID);
    });

    it('reloads once if the tab cannot receive the retry', async () => {
        mocks.tabsSendMessage.mockRejectedValue(new Error('No listener'));

        await expect(PopupTabActions.retryAnalysis(TAB_ID)).resolves.toBeNull();

        expect(mocks.tabsReload).toHaveBeenCalledExactlyOnceWith(TAB_ID);
    });

    it('reloads once when the retry goes unanswered', async () => {
        vi.useFakeTimers();
        mocks.tabsSendMessage.mockReturnValue(new Promise(() => {
            // The response is lost even though the tab accepted the request.
        }));

        const pending = PopupTabActions.retryAnalysis(TAB_ID);
        expect(mocks.tabsReload).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(POPUP_TAB_REQUEST_TIMEOUT_MS);

        await expect(pending).resolves.toBeNull();
        expect(mocks.tabsReload).toHaveBeenCalledExactlyOnceWith(TAB_ID);
    });

    it('publishes the section before opening and leaves plain settings alone', async () => {
        await PopupTabActions.openOptions('diagnostics');
        expect(mocks.set).toHaveBeenCalledWith({ [OPTIONS_SECTION_KEY]: '#diagnostics' });
        expect(mocks.set).toHaveBeenCalledBefore(mocks.openOptionsPage);
        await PopupTabActions.openOptions();
        expect(mocks.set).toHaveBeenCalledOnce();
        expect(mocks.openOptionsPage).toHaveBeenCalledTimes(2);
    });

    it('clears an undeliverable destination', async () => {
        mocks.openOptionsPage.mockRejectedValue(new Error('unavailable'));
        await expect(PopupTabActions.openOptions('analysis')).rejects.toThrow('unavailable');
        expect(mocks.remove).toHaveBeenCalledWith(OPTIONS_SECTION_KEY);
    });
});
