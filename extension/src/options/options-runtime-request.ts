/**
 * @file Sends a runtime message to the background with a bounded timeout so
 * a lost MV3 reply cannot keep the options page pending.
 */

import browser from '@/shared/browser';
import { withReplyTimeout } from '@/ui/with-reply-timeout';

import type { TopSkipRuntimeMessage } from '@/shared/messages';

const OPTIONS_RUNTIME_REQUEST_TIMEOUT_ERROR = 'Options runtime request timed out.';

/**
 * Bounds options-page requests to the worker so a lost MV3 reply cannot keep
 * the Diagnostics section pending, clearing the timer on every ordinary
 * completion path.
 *
 * @param message - Typed runtime message sent to the background worker.
 * @param timeoutMs - Maximum time to wait for the worker reply.
 *
 * @returns Opaque worker response before the bounded timeout.
 */
export function requestOptionsRuntimeMessage(
    message: TopSkipRuntimeMessage,
    timeoutMs: number,
): Promise<unknown> {
    return withReplyTimeout(
        () => browser.runtime.sendMessage(message),
        timeoutMs,
        OPTIONS_RUNTIME_REQUEST_TIMEOUT_ERROR,
    );
}
