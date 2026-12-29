/**
 * @file Shared cancellation for TopSkip server work, so turning TopSkip off or
 * leaving Server mode also stops requests that already passed their mode check.
 */

/**
 * Owns the abort signal shared by running Server requests; static API only.
 */
export class ServerRequestScope {
    /**
     * Replaced after every abort so later Server requests start unaffected.
     */
    private static controller = new AbortController();

    /**
     * Returns the signal for a new Server operation. Take it before reading the
     * analysis mode, so that a switch made after the read still cancels the
     * operation.
     *
     * @returns Signal aborted when Server mode stops being active.
     */
    static signal(): AbortSignal {
        return ServerRequestScope.controller.signal;
    }

    /**
     * Cancels every Server operation that holds the current signal.
     */
    static abortAll(): void {
        ServerRequestScope.controller.abort();
        ServerRequestScope.controller = new AbortController();
    }
}
