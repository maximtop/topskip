/**
 * @file Separate key and host access controls for the selected provider.
 */

import { useId, type ReactElement } from 'react';

import { translator } from '@/shared/i18n/translator';
import { CONNECTION_STATUS } from '@/shared/messages';
import {
    PROVIDER_HOST_ACCESS_STATUS,
    PROVIDER_HOST_PERMISSION,
} from '@/shared/provider-host-permissions';

import type { ConnectionEntryMessage } from '@/shared/messages';

/**
 * Last visible validation state for a cloud provider key test.
 */
export type ConnectionTestState = | { kind: 'idle' }
    | { kind: 'save_failed' }
    | { kind: 'valid' }
    | { kind: 'invalid' }
    | { kind: 'key_required' }
    | { kind: 'access_denied' }
    | { kind: 'access_request_failed' }
    | { kind: 'host_access_required' }
    | { kind: 'error' };

/**
 * Safe state-to-copy mapping prevents runtime and provider error text from
 * entering the rendered options page.
 *
 * @param state - Last classified test or access outcome.
 *
 * @returns Localized feedback, or `null` while idle.
 */
function getConnectionFeedback(
    state: ConnectionTestState | undefined,
): { message: string; error: boolean } | null {
    switch (state?.kind) {
        case 'save_failed':
            return { message: translator.getMessage('options_error_save_failed'), error: true };
        case 'valid':
            return {
                message: translator.getMessage(
                    'options_connection_key_valid',
                ),
                error: false,
            };
        case 'key_required':
            return {
                message: translator.getMessage(
                    'options_connection_key_missing',
                ),
                error: true,
            };
        case 'access_denied':
            return {
                message: translator.getMessage(
                    'options_connection_host_access_denied',
                ),
                error: true,
            };
        case 'access_request_failed':
            return {
                message: translator.getMessage(
                    'options_connection_host_access_request_failed',
                ),
                error: true,
            };
        case 'host_access_required':
            return {
                message: translator.getMessage(
                    'options_connection_host_access_required_for_test',
                ),
                error: true,
            };
        case 'invalid':
        case 'error':
            return {
                message: translator.getMessage(
                    'options_connection_test_failed',
                ),
                error: true,
            };
        default:
            return null;
    }
}

/**
 * The selected provider's connection plus key and access actions.
 */
interface ConnectionPanelProps {
    /**
     * Saved key metadata and current host access.
     */
    connection: ConnectionEntryMessage;

    /**
     * Unsaved input for this provider.
     */
    draft: string;

    /**
     * Prevents concurrent key and permission changes.
     */
    busy: boolean;

    /**
     * Last test outcome for this provider, if tested.
     */
    testState: ConnectionTestState | undefined;
    onDraftChange(value: string): void;
    onSave(): void;
    onTest(): void;
    onGrantHostAccess(): void;
}

/**
 * Connection card from the design for the provider of the selected model:
 * the key and Chrome's host grant are separate steps, so each has its own
 * state line and action.
 *
 * @param props - Connection row, draft key and actions.
 *
 * @returns Connection card.
 */
export function ConnectionPanel(props: ConnectionPanelProps): ReactElement {
    const idPrefix = useId();
    const { connection } = props;
    const feedback = getConnectionFeedback(props.testState);
    const { hostLabel } = PROVIDER_HOST_PERMISSION[connection.providerId];
    const canSave = !props.busy && props.draft.trim().length > 0;
    const hasKey = connection.status === CONNECTION_STATUS.Saved;
    const hasHostAccess = connection.hostAccessStatus === PROVIDER_HOST_ACCESS_STATUS.Granted;

    return (
        <section
            className="ts-card"
            data-testid="options-connection-card"
        >
            <div className="ts-row-between">
                <h2>{translator.getMessage('options_connections_heading')}</h2>
                <span className="ts-tag" data-testid="options-connection-key-status">
                    {translator.getMessage(
                        hasKey
                            ? 'options_connection_key_saved'
                            : 'options_connection_key_missing',
                    )}
                </span>
            </div>
            <p className="ts-card-lead">
                {translator.getMessage('options_connection_note')}
            </p>
            <form
                className="ts-key-row"
                noValidate
                onSubmit={(event) => {
                    event.preventDefault();
                    if (canSave) {
                        props.onSave();
                    }
                }}
            >
                <div className="ts-field">
                    <label htmlFor={`${idPrefix}-key`}>
                        {translator.getMessage('options_connection_key_label', {
                            provider: connection.providerLabel,
                        })}
                    </label>
                    <input
                        id={`${idPrefix}-key`}
                        type="password"
                        disabled={props.busy}
                        className="ts-input"
                        autoComplete="off"
                        value={props.draft}
                        placeholder={
                            connection.apiKeyMasked
                            ?? translator.getMessage(
                                'options_connection_key_placeholder',
                            )
                        }
                        aria-describedby={`${idPrefix}-feedback`}
                        onChange={(event) => {
                            props.onDraftChange(event.target.value);
                        }}
                    />
                </div>
                <button
                    type="submit"
                    className="ts-btn ts-btn-primary"
                    disabled={!canSave}
                >
                    {translator.getMessage('options_save_button')}
                </button>
            </form>
            <p
                className={
                    feedback?.error === true
                        ? 'ts-feedback ts-feedback-error'
                        : 'ts-feedback'
                }
                id={`${idPrefix}-feedback`}
                role="status"
            >
                {feedback?.message}
            </p>
            <div className="ts-access-row">
                <div>
                    <strong>
                        {translator.getMessage('options_connection_access_label')}
                    </strong>
                    <p>
                        <span className="ts-num">{hostLabel}</span>
                        {' · '}
                        {translator.getMessage(
                            hasHostAccess
                                ? 'options_connection_host_access_granted_badge'
                                : 'options_connection_host_access_required_badge',
                        )}
                    </p>
                    <p className="ts-hint">
                        {translator.getMessage(
                            'options_connection_host_access_description',
                            {
                                provider: connection.providerLabel,
                                host: hostLabel,
                            },
                        )}
                    </p>
                </div>
                {hasHostAccess ? (
                    <button
                        type="button"
                        className="ts-btn ts-btn-secondary"
                        disabled={props.busy}
                        onClick={() => {
                            props.onTest();
                        }}
                    >
                        {translator.getMessage('options_connection_test_button')}
                    </button>
                ) : (
                    <button
                        type="button"
                        className="ts-btn ts-btn-secondary"
                        disabled={props.busy}
                        onClick={() => {
                            props.onGrantHostAccess();
                        }}
                    >
                        {translator.getMessage(
                            'options_connection_host_access_allow_button',
                        )}
                    </button>
                )}
            </div>
        </section>
    );
}
