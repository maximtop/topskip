/**
 * @file Sends a runtime message to the background with a bounded timeout so
 * a lost MV3 reply cannot hold popup UI state indefinitely.
 */

import browser from '@/shared/browser';
import { withReplyTimeout } from '@/ui/with-reply-timeout';

import type { TopSkipRuntimeMessage } from '@/shared/messages';

/**
 * Bounds popup-to-worker requests so a lost MV3 reply cannot hold UI state
 * indefinitely, while clearing the timer on every ordinary completion path.
 *
 * @param message - Typed runtime message sent to the background worker.
 * @param timeoutMs - Maximum time to wait for the worker reply.
 * @param timeoutErrorMessage - Safe diagnostic used when the bound expires.
 *
 * @returns Opaque worker response before the bounded timeout.
 */
export function requestPopupRuntimeMessage(
    message: TopSkipRuntimeMessage,
    timeoutMs: number,
    timeoutErrorMessage: string,
): Promise<unknown> {
    return withReplyTimeout(
        () => browser.runtime.sendMessage(message),
        timeoutMs,
        timeoutErrorMessage,
    );
}
