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

const mocks = vi.hoisted(() => ({
    tabsSendMessage: vi.fn(),
    tabsReload: vi.fn(),
    tabsCreate: vi.fn(),
    openOptionsPage: vi.fn(),
}));

vi.mock('@/shared/browser', () => ({
    default: {
        tabs: {
            sendMessage: mocks.tabsSendMessage,
            reload: mocks.tabsReload,
            create: mocks.tabsCreate,
        },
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
        mocks.tabsCreate.mockResolvedValue(undefined);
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

    it('retries in the page without reloading when the route restarts', async () => {
        mocks.tabsSendMessage.mockResolvedValue({ ok: true, restarted: true });

        await PopupTabActions.retryAnalysis(TAB_ID);

        expect(mocks.tabsSendMessage).toHaveBeenCalledWith(TAB_ID, {
            type: TOPSKIP_MESSAGE.RETRY_ANALYSIS,
        });
        expect(mocks.tabsReload).not.toHaveBeenCalled();
    });

    it.each([
        ['no route to restart', { ok: true, restarted: false }],
        ['an orphaned page', undefined],
    ])('reloads the tab for %s', async (_label, reply) => {
        mocks.tabsSendMessage.mockResolvedValue(reply);

        await PopupTabActions.retryAnalysis(TAB_ID);

        expect(mocks.tabsReload).toHaveBeenCalledWith(TAB_ID);
    });

    it('deep-links settings sections and opens the page otherwise', async () => {
        await PopupTabActions.openOptions('diagnostics');
        expect(mocks.tabsCreate).toHaveBeenCalledWith({
            url: 'chrome-extension://id/options.html#diagnostics',
        });

        await PopupTabActions.openOptions();
        expect(mocks.openOptionsPage).toHaveBeenCalledOnce();
    });
});
