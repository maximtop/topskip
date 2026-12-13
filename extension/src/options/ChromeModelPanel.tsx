import { Button } from '@mantine/core';
import type { ReactElement } from 'react';

import { PROVIDER_AVAILABILITY } from '@/shared/chrome-prompt-api';
import { translator } from '@/shared/i18n/translator';
import type { ProviderAvailabilityMessage } from '@/shared/messages';

/**
 * Status line per Chrome model readiness; the popup links here for every
 * non-ready state, so each one needs its own explanation.
 */
const CHROME_MODEL_STATUS_KEY: Record<ProviderAvailabilityMessage, string> = {
    [PROVIDER_AVAILABILITY.AVAILABLE]: 'options_chrome_model_available',
    [PROVIDER_AVAILABILITY.DOWNLOADABLE]: 'options_chrome_model_downloadable',
    [PROVIDER_AVAILABILITY.DOWNLOADING]: 'options_chrome_model_downloading',
    [PROVIDER_AVAILABILITY.UNAVAILABLE]: 'options_chrome_model_unavailable',
};

/**
 * Local Chrome model card shown when the active BYOK model runs in Chrome.
 *
 * @param props - Model readiness and the download trigger.
 * @returns Browser model card.
 */
export function ChromeModelPanel(props: {
    availability: ProviderAvailabilityMessage | null;
    downloadBusy: boolean;
    onDownload(): void;
}): ReactElement {
    return (
        <section className="ts-card" data-testid="chrome-model-panel">
            <h2>{translator.getMessage('options_chrome_model_heading')}</h2>
            <p className="ts-card-lead">
                {translator.getMessage('options_chrome_model_description')}
            </p>
            {props.availability === null ? null : (
                <p className="ts-tag" role="status">
                    {translator.getMessage(
                        CHROME_MODEL_STATUS_KEY[props.availability],
                    )}
                </p>
            )}
            {props.availability === PROVIDER_AVAILABILITY.DOWNLOADABLE ? (
                <Button
                    mt="md"
                    loading={props.downloadBusy}
                    onClick={() => {
                        props.onDownload();
                    }}
                >
                    {translator.getMessage('options_chrome_model_download')}
                </Button>
            ) : null}
        </section>
    );
}
