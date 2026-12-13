import {

    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { isGetDetectionOk } from '@/popup/PopupApp';

vi.mock('@/shared/browser', () => ({ default: {} }));

describe('isGetDetectionOk', () => {
    it('requires the debug logging flag on a successful reply', () => {
        expect(isGetDetectionOk({ ok: true, tabId: 1, state: null })).toBe(false);
        expect(
            isGetDetectionOk({
                ok: true,
                tabId: 1,
                state: null,
                debugLoggingEnabled: false,
            }),
        ).toBe(true);
        expect(
            isGetDetectionOk({
                ok: true,
                tabId: null,
                state: null,
                debugLoggingEnabled: true,
            }),
        ).toBe(true);
        expect(isGetDetectionOk({ ok: false, error: 'x' })).toBe(false);
    });
});
