/**
 * @file Analysis route selection and server processing details.
 */

import { ChoiceGroup } from '@/options/ChoiceGroup';
import { ANALYSIS_MODE, type AnalysisMode } from '@/shared/constants';
import { translator } from '@/shared/i18n/translator';

import type { ReactElement } from 'react';

/**
 * Analysis mode selector state supplied by the options container.
 */
interface AnalysisModePanelProps {
    /**
     * Currently persisted analysis route.
     */
    value: AnalysisMode;

    /**
     * Prevents overlapping writes during a mode change.
     */
    disabled: boolean;
    onChange(value: AnalysisMode): void;
}

/**
 * Makes the server route explicit and keeps privacy-sensitive BYOK intentional.
 * The BYOK name covers both a cloud key and the local Chrome model, so the
 * popup and settings name the same choice the same way.
 *
 * @param props - Selected route, save state, and mutation callback.
 *
 * @returns Localized analysis mode selector and route disclosure.
 */
export function AnalysisModePanel(props: AnalysisModePanelProps): ReactElement {
    const heading = translator.getMessage('options_analysis_mode_heading');
    return (
        <section className="ts-card" aria-labelledby="ts-analysis-mode-heading">
            <h2 id="ts-analysis-mode-heading">{heading}</h2>
            <ChoiceGroup
                label={heading}
                value={props.value}
                disabled={props.disabled}
                className="ts-mode-choices"
                testId="analysis-mode-choices"
                options={[
                    {
                        value: ANALYSIS_MODE.Server,
                        label: translator.getMessage(
                            'options_analysis_mode_server_name',
                        ),
                        hint: translator.getMessage(
                            'options_analysis_mode_server_hint',
                        ),
                    },
                    {
                        value: ANALYSIS_MODE.Byok,
                        label: translator.getMessage(
                            'options_analysis_mode_byok_name',
                        ),
                        hint: translator.getMessage(
                            'options_analysis_mode_byok_hint',
                        ),
                    },
                ]}
                onChange={(value) => {
                    props.onChange(value);
                }}
            />
            <p className="ts-route-note">
                {translator.getMessage(
                    props.value === ANALYSIS_MODE.Byok
                        ? 'options_analysis_mode_byok_description'
                        : 'options_analysis_mode_server_description',
                )}
            </p>
            {props.value === ANALYSIS_MODE.Byok ? (
                <p className="ts-privacy-note">
                    {translator.getMessage('options_analysis_mode_byok_privacy')}
                </p>
            ) : null}
        </section>
    );
}

/**
 * What the Server route does with captions, so the default choice is as
 * transparent as the private one.
 *
 * @returns Server processing disclosure card.
 */
export function ServerProcessingPanel(): ReactElement {
    const rows = [
        {
            term: 'options_processing_where',
            value: 'options_processing_where_value',
        },
        {
            term: 'options_processing_model',
            value: 'options_processing_model_value',
        },
        {
            term: 'options_processing_data',
            value: 'options_processing_data_value',
        },
        {
            term: 'options_processing_key',
            value: 'options_processing_key_value',
        },
    ] as const;
    return (
        <section className="ts-card" data-testid="server-processing">
            <h2>{translator.getMessage('options_processing_heading')}</h2>
            <dl className="ts-definition-list">
                {rows.map((row) => (
                    <div key={row.term}>
                        <dt>{translator.getMessage(row.term)}</dt>
                        <dd>{translator.getMessage(row.value)}</dd>
                    </div>
                ))}
            </dl>
            <p className="ts-privacy-note">
                {translator.getMessage('options_processing_note')}
            </p>
        </section>
    );
}
