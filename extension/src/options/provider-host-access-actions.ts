/**
 * @file Coordinates user-initiated optional-host permission grants and
 * connection key tests from inside the originating click gesture.
 */

import {
    type ConnectionProviderId,
    type ProviderHostAccessRequiredFailure,
    type TestConnectionKeyResponse,
} from '@/shared/messages';
import {
    PROVIDER_HOST_ACCESS_REQUEST_OUTCOME,
    type HostPermissionProviderId,
    type ProviderHostAccessRequestOutcome,
} from '@/shared/provider-host-permissions';

/**
 * Current row facts needed to choose an explicit access/test route.
 */
export interface ProviderHostAccessActionInput {
    /**
     * Provider the action applies to.
     */
    providerId: ConnectionProviderId;

    /**
     * A draft key or a saved key lets the worker test this provider.
     */
    hasCredential: boolean;
}

/**
 * UI and transport effects keep gesture ordering testable without rendering.
 */
export interface ProviderHostAccessActionEffects {
    request(
        providerId: HostPermissionProviderId,
    ): Promise<ProviderHostAccessRequestOutcome>;
    reload(): Promise<boolean>;
    sendTest(providerId: ConnectionProviderId): Promise<unknown>;
    showKeyRequired(providerId: ConnectionProviderId): void;
    showRequestOutcome(
        providerId: ConnectionProviderId,
        outcome: ProviderHostAccessRequestOutcome,
    ): void;
    applyTestResponse(
        providerId: ConnectionProviderId,
        value: TestConnectionKeyResponse,
    ): void;
    showTestUnavailable(providerId: ConnectionProviderId): void;
    showReloadUnavailable(providerId: ConnectionProviderId): void;
    clearFeedback(providerId: ConnectionProviderId): void;
    markAccessMissing(providerId: ConnectionProviderId): void;
}

/**
 * Coordinates user-initiated grants without introducing a pre-request await.
 *
 * Static API only.
 */
export class ProviderHostAccessActions {
    /**
     * One active action per provider prevents repeated clicks from opening
     * duplicate prompts or provider requests while the first one settles.
     */
    private static readonly activeProviderIds = new Set<ConnectionProviderId>();

    /**
     * Starts a grant synchronously and refreshes settings only after success.
     *
     * @param input - Provider row facts captured by the click handler.
     * @param effects - Injected permission and UI effects.
     *
     * Completion is reflected through effects, not through a return value.
     */
    static grant(
        input: ProviderHostAccessActionInput,
        effects: ProviderHostAccessActionEffects,
    ): void {
        if (ProviderHostAccessActions.isActive(input.providerId)) {
            return;
        }
        const request = effects.request(input.providerId);
        ProviderHostAccessActions.activeProviderIds.add(input.providerId);
        void ProviderHostAccessActions.finishGrant(
            input.providerId,
            request,
            effects,
        );
    }

    /**
     * Only granted rows offer Test. The worker rechecks access in case it
     * was revoked while settings were open.
     *
     * @param input - Provider row facts captured by the click handler.
     * @param effects - Injected transport and UI effects.
     *
     * @returns Resolves when the draft is safe to edit again.
     */
    static test(
        input: ProviderHostAccessActionInput,
        effects: ProviderHostAccessActionEffects,
    ): Promise<void> {
        if (!input.hasCredential) {
            effects.showKeyRequired(input.providerId);
            return Promise.resolve();
        }
        if (ProviderHostAccessActions.isActive(input.providerId)) {
            return Promise.resolve();
        }
        ProviderHostAccessActions.activeProviderIds.add(input.providerId);
        return ProviderHostAccessActions.finishTest(input.providerId, effects);
    }

    /**
     * Reads the provider lock without performing UI, runtime, or permission I/O.
     *
     * @param providerId - Provider selected by the current click.
     *
     * @returns Whether another action already owns that provider row.
     */
    private static isActive(providerId: ConnectionProviderId): boolean {
        return ProviderHostAccessActions.activeProviderIds.has(providerId);
    }

    /**
     * Releases only the provider that completed, allowing different providers
     * to remain independent.
     *
     * @param providerId - Provider whose action reached a terminal path.
     */
    private static release(providerId: ConnectionProviderId): void {
        ProviderHostAccessActions.activeProviderIds.delete(providerId);
    }

    /**
     * Names the extension-only stale-grant branch before applying UI effects.
     *
     * @param response - Connection-test response from the worker.
     *
     * @returns Whether background reports that this provider lost host access.
     */
    private static isHostAccessRequired(
        response: TestConnectionKeyResponse,
    ): response is ProviderHostAccessRequiredFailure {
        return !response.ok && 'code' in response;
    }

    /**
     * Converts settings refresh failures into one safe UI effect without
     * exposing runtime response or exception text.
     *
     * @param providerId - Provider whose action requires fresh settings.
     * @param effects - Injected settings and safe-state effects.
     */
    private static async reloadSettings(
        providerId: ConnectionProviderId,
        effects: ProviderHostAccessActionEffects,
    ): Promise<void> {
        try {
            if (await effects.reload()) {
                return;
            }
        } catch {
            // The safe effect below intentionally replaces raw runtime text.
        }
        effects.showReloadUnavailable(providerId);
    }

    /**
     * Keeps denied and failed grants local while a successful grant refreshes
     * the permission snapshot once.
     *
     * @param providerId - Provider whose request is settling.
     * @param request - Promise started synchronously by the public entrypoint.
     * @param effects - Injected settings effects.
     *
     * @returns Promise settled after the chosen UI effect completes.
     */
    private static async finishGrant(
        providerId: ConnectionProviderId,
        request: Promise<ProviderHostAccessRequestOutcome>,
        effects: ProviderHostAccessActionEffects,
    ): Promise<void> {
        try {
            const outcome = await request;
            if (outcome === PROVIDER_HOST_ACCESS_REQUEST_OUTCOME.Granted) {
                effects.clearFeedback(providerId);
                await ProviderHostAccessActions.reloadSettings(
                    providerId,
                    effects,
                );
                return;
            }
            effects.showRequestOutcome(providerId, outcome);
        } finally {
            ProviderHostAccessActions.release(providerId);
        }
    }

    /**
     * Keep the lock until the reply or transport failure reaches the UI.
     *
     * @param providerId - Provider whose credential is tested.
     * @param effects - Injected transport and safe-state effects.
     *
     * @returns Promise settled after the response is classified.
     */
    private static async finishTest(
        providerId: ConnectionProviderId,
        effects: ProviderHostAccessActionEffects,
    ): Promise<void> {
        try {
            await ProviderHostAccessActions.applyTestResult(
                providerId,
                effects,
            );
        } finally {
            ProviderHostAccessActions.release(providerId);
        }
    }

    /**
     * A stale permission should bring back the grant button for that row only.
     *
     * @param providerId - Provider whose credential is tested.
     * @param effects - Injected transport and safe-state effects.
     *
     * @returns Promise settled after the response is classified.
     */
    private static async applyTestResult(
        providerId: ConnectionProviderId,
        effects: ProviderHostAccessActionEffects,
    ): Promise<void> {
        let rawResponse: unknown;
        try {
            rawResponse = await effects.sendTest(providerId);
        } catch {
            effects.showTestUnavailable(providerId);
            return;
        }
        // The worker owns this reply. A lost channel may provide no value.
        const response = rawResponse as TestConnectionKeyResponse | null | undefined;
        if (response === undefined || response === null) {
            effects.showTestUnavailable(providerId);
            return;
        }
        if (ProviderHostAccessActions.isHostAccessRequired(response)) {
            if (response.providerId !== providerId) {
                effects.showTestUnavailable(providerId);
                return;
            }
            effects.markAccessMissing(providerId);
            effects.applyTestResponse(providerId, response);
            return;
        }
        if (!response.ok) {
            effects.showTestUnavailable(providerId);
            return;
        }
        effects.applyTestResponse(providerId, response);
    }
}
