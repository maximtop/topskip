/**
 * @file Bounded messaging for the popup and options bundles.
 */

import { getErrorMessage } from '@/shared/error';

/**
 * Prevent a lost reply from keeping a page pending indefinitely.
 *
 * @param send - Starts the request inside the error boundary.
 * @param ms - Deadline in milliseconds.
 * @param message - Diagnostic for a lost reply.
 *
 * @throws {Error} If sending fails or the deadline expires.
 */
export async function withReplyTimeout<T>(
    send: () => Promise<T>,
    ms: number,
    message: string,
): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    try {
        return await Promise.race([send(), deadline]);
    } catch (error) {
        throw error instanceof Error ? error : new Error(getErrorMessage(error));
    } finally {
        clearTimeout(timer);
    }
}
