/**
 * @file Provider and analysis selection with a custom entry dialog.
 */

import { Modal } from '@mantine/core';
import { useId, type FormEvent, type ReactElement } from 'react';

import { translator } from '@/shared/i18n/translator';
import { PROVIDER_ID } from '@/shared/providers';

import type { DetectionModelMessage } from '@/shared/messages';

/**
 * Model card state and callbacks supplied by the options container.
 */
interface ModelSelectionPanelProps {
    /**
     * Persisted selection that also determines the provider.
     */
    activeModelId: string;

    /**
     * Catalog in default selection order.
     */
    models: DetectionModelMessage[];

    /**
     * User entries eligible for removal.
     */
    customOpenRouterModels: string[];

    /**
     * Pending removal target, or null while idle.
     */
    removeBusySlug: string | null;
    onModelChange(modelId: string): void;
    onAddModel(): void;
    onRemoveCustomModel(slug: string): void;
}

/**
 * One provider choice derived from the model catalog.
 */
interface ProviderOption {
    /**
     * Stable provider identifier shared by its catalog entries.
     */
    id: string;

    /**
     * Display name used by the provider picker.
     */
    label: string;
}

/**
 * Providers in catalog order, one entry each; the catalog is model-first, so
 * the provider list is whatever the available models belong to.
 *
 * @param models - Detection model catalog.
 *
 * @returns Distinct providers.
 */
function getProviderOptions(
    models: readonly DetectionModelMessage[],
): ProviderOption[] {
    const seen = new Map<string, ProviderOption>();
    for (const model of models) {
        if (!seen.has(model.providerId)) {
            seen.set(model.providerId, {
                id: model.providerId,
                label: model.providerLabel,
            });
        }
    }
    return [...seen.values()];
}

/**
 * Model card from the design: provider and model pickers side by side, with
 * the OpenRouter custom-model actions under them. Switching the provider
 * selects that provider's first model, because the stored choice is a model.
 *
 * @param props - Catalog, selection and callbacks.
 *
 * @returns Model card.
 */
export function ModelSelectionPanel(
    props: ModelSelectionPanelProps,
): ReactElement {
    const idPrefix = useId();
    const activeModel = props.models.find(
        (model) => model.id === props.activeModelId,
    );
    const providerId = activeModel?.providerId ?? props.models[0]?.providerId;
    const providerModels = props.models.filter(
        (model) => model.providerId === providerId,
    );
    const removeLabel = translator.getMessage('options_remove_model');

    return (
        <section className="ts-card" data-testid="options-model-card">
            <h2>{translator.getMessage('options_model_heading')}</h2>
            <div className="ts-field-grid">
                <div className="ts-field">
                    <label htmlFor={`${idPrefix}-provider`}>
                        {translator.getMessage('options_provider_label')}
                    </label>
                    <select
                        id={`${idPrefix}-provider`}
                        className="ts-input"
                        value={providerId}
                        onChange={(event) => {
                            const first = props.models.find(
                                (model) => model.providerId === event.target.value,
                            );
                            if (first !== undefined) {
                                props.onModelChange(first.id);
                            }
                        }}
                    >
                        {getProviderOptions(props.models).map((provider) => (
                            <option key={provider.id} value={provider.id}>
                                {provider.label}
                            </option>
                        ))}
                    </select>
                </div>
                <div className="ts-field">
                    <label htmlFor={`${idPrefix}-model`}>
                        {translator.getMessage('options_model_label')}
                    </label>
                    <select
                        id={`${idPrefix}-model`}
                        className="ts-input ts-num"
                        value={props.activeModelId}
                        onChange={(event) => {
                            props.onModelChange(event.target.value);
                        }}
                    >
                        {providerModels.map((model) => (
                            <option key={model.id} value={model.id}>
                                {model.label}
                            </option>
                        ))}
                    </select>
                </div>
            </div>
            {providerId === PROVIDER_ID.OpenRouter ? (
                <div className="ts-button-row ts-button-row-tight">
                    <button
                        type="button"
                        className="ts-btn ts-btn-ghost ts-btn-flush"
                        onClick={() => {
                            props.onAddModel();
                        }}
                    >
                        {`+ ${translator.getMessage('options_add_model_link')}`}
                    </button>
                </div>
            ) : null}
            {providerId === PROVIDER_ID.OpenRouter && props.customOpenRouterModels.map((slug) => (
                <div key={slug} className="ts-row-between">
                    <span className="ts-num ts-custom-slug">{slug}</span>
                    <button
                        type="button"
                        className="ts-btn ts-btn-ghost"
                        aria-label={`${removeLabel} ${slug}`}
                        disabled={props.removeBusySlug !== null}
                        onClick={() => {
                            props.onRemoveCustomModel(slug);
                        }}
                    >
                        {removeLabel}
                    </button>
                </div>
            ))}
            <p className="ts-hint">
                {translator.getMessage(
                    activeModel?.requiresConnection === false
                        ? 'options_model_no_key'
                        : 'options_model_uses_key',
                )}
            </p>
        </section>
    );
}

/**
 * Add-model dialog from the design. The model ID is checked by the
 * background before it is saved, and errors stay inside the dialog.
 *
 * @param props - Dialog state and callbacks.
 * @param props.opened - Whether the dialog is visible.
 * @param props.draft - Unvalidated text entered by the user.
 * @param props.busy - Blocks repeated submissions during validation.
 * @param props.error - Localized validation feedback, if any.
 * @param props.onDraftChange - Updates the draft without persisting it.
 * @param props.onSubmit - Validates the entry before saving.
 * @param props.onClose - Dismisses the dialog without submitting.
 *
 * @returns Modal dialog.
 */
export function AddModelDialog(props: {
    opened: boolean;
    draft: string;
    busy: boolean;
    error: string | null;
    onDraftChange(value: string): void;
    onSubmit(): void;
    onClose(): void;
}): ReactElement {
    const idPrefix = useId();
    const onSubmit = (event: FormEvent): void => {
        event.preventDefault();
        if (!props.busy && props.draft.trim()) {
            props.onSubmit();
        }
    };
    return (
        <Modal
            opened={props.opened}
            closeOnEscape={!props.busy}
            closeOnClickOutside={!props.busy}
            closeButtonProps={{
                'aria-label': translator.getMessage('options_close_button'),
                disabled: props.busy,
            }}
            onClose={() => {
                if (!props.busy) {
                    props.onClose();
                }
            }}
            title={translator.getMessage('options_add_model_title')}
            centered
            classNames={{ content: 'ts-dialog', title: 'ts-dialog-title' }}
        >
            <form onSubmit={onSubmit} noValidate>
                <div className="ts-field">
                    <label htmlFor={`${idPrefix}-slug`}>
                        {translator.getMessage('options_custom_model_label')}
                    </label>
                    <input
                        id={`${idPrefix}-slug`}
                        className="ts-input ts-num"
                        disabled={props.busy}
                        data-autofocus
                        value={props.draft}
                        placeholder={translator.getMessage(
                            'options_custom_model_placeholder',
                        )}
                        aria-describedby={`${idPrefix}-help ${idPrefix}-error`}
                        aria-invalid={props.error === null ? undefined : true}
                        onChange={(event) => {
                            props.onDraftChange(event.target.value);
                        }}
                    />
                </div>
                <p className="ts-hint" id={`${idPrefix}-help`}>
                    {translator.getMessage('options_add_model_help')}
                </p>
                <p
                    className="ts-feedback ts-feedback-error"
                    id={`${idPrefix}-error`}
                    role="status"
                >
                    {props.error}
                </p>
                <div className="ts-dialog-actions">
                    <button
                        type="button"
                        disabled={props.busy}
                        className="ts-btn ts-btn-secondary"
                        onClick={() => {
                            props.onClose();
                        }}
                    >
                        {translator.getMessage('options_cancel_button')}
                    </button>
                    <button
                        type="submit"
                        className="ts-btn ts-btn-primary"
                        disabled={props.busy || props.draft.trim() === ''}
                    >
                        {translator.getMessage('options_add_button')}
                    </button>
                </div>
            </form>
        </Modal>
    );
}
