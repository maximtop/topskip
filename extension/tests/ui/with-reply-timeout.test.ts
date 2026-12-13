import {

    afterEach,
    expect,
    it,
    vi,
} from 'vitest';

import { withReplyTimeout } from '@/ui/with-reply-timeout';

afterEach(() => {
    vi.useRealTimers();
});

it('ignores a late reply without leaving a pending timer', async () => {
    vi.useFakeTimers();
    const reply = new Promise<number>((resolve) => {
        setTimeout(() => resolve(1), 50);
    });
    const pending = withReplyTimeout(() => reply, 25, 'late');
    const result = expect(pending).rejects.toThrow('late');
    await vi.advanceTimersByTimeAsync(25);
    await vi.advanceTimersByTimeAsync(25);
    await result;
    expect(vi.getTimerCount()).toBe(0);
});

it('normalizes synchronous failures and clears the deadline', async () => {
    vi.useFakeTimers();
    await expect(withReplyTimeout(() => {
        throw new Error('offline');
    }, 25, 'late')).rejects.toThrow('offline');
    expect(vi.getTimerCount()).toBe(0);
});
