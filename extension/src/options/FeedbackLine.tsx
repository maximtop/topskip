/**
 * @file Persistent live region for settings action results.
 */

import type { ReactElement } from 'react';

/**
 * Mount the region before its first message so assistive technology
 * can observe the text change, including after an idle period.
 *
 * @param props - Localized feedback and optional references.
 * @param props.message - Empty while waiting for a result.
 * @param props.error - Whether the result needs failure styling.
 * @param props.id - Target of the associated input's aria-describedby.
 * @param props.testId - Stable locator for browser checks.
 */
export function FeedbackLine(props: {
    message: string | null;
    error: boolean;
    id?: string;
    testId?: string;
}): ReactElement {
    return (
        <p
            className={props.error ? 'ts-feedback ts-feedback-error' : 'ts-feedback'}
            role="status"
            id={props.id}
            data-testid={props.testId}
        >
            {props.message}
        </p>
    );
}
