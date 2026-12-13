/**
 * @file Keyboard navigation shared by the theme and analysis selectors.
 */

import {
    useId,
    useRef,
    type KeyboardEvent,
    type ReactElement,
    type ReactNode,
} from 'react';

/**
 * One option of a {@link ChoiceGroup}.
 */
export interface ChoiceOption<T extends string> {
    /**
     * Stable identifier used for selection and accessible names.
     */
    value: T;

    /**
     * Localized name announced for this choice.
     */
    label: string;

    /**
     * Description announced with the choice.
     */
    hint: string;

    /**
     * Optional decoration displayed alongside the label.
     */
    preview?: ReactNode;
}

/**
 * Keys that move the selection inside a radio group, per the ARIA pattern.
 */
const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown']);
const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp']);

/**
 * Wrap arrow navigation within a radio group and leave other browser shortcuts intact.
 *
 * @param key - Keyboard event key.
 * @param index - Position of the focused choice.
 * @param count - Number of choices in the group.
 *
 * @returns Target index or null when the browser should handle the key.
 */
export function nextChoiceIndex(key: string, index: number, count: number): number | null {
    const last = count - 1;
    if (NEXT_KEYS.has(key)) {
        return index === last ? 0 : index + 1;
    }
    if (PREVIOUS_KEYS.has(key)) {
        return index === 0 ? last : index - 1;
    }
    if (key === 'Home') {
        return 0;
    }
    return key === 'End' ? last : null;
}

/**
 * Card-style radio group shared by the analysis mode and theme pickers so
 * both follow the same keyboard model: one tab stop, arrows move and select.
 *
 * @param props - Options, selected value, change callback and styling hook.
 * @param props.label - Accessible name for the group.
 * @param props.value - Choice that receives focus on entry.
 * @param props.options - Choices in keyboard navigation order.
 * @param props.disabled - Blocks input while the selection is being saved.
 * @param props.className - Layout specific to the calling panel.
 * @param props.testId - Optional selector for browser checks.
 * @param props.onChange - Commits a selection made by pointer or keyboard.
 *
 * @returns Accessible radio group.
 */
export function ChoiceGroup<T extends string>(props: {
    label: string;
    value: T;
    options: readonly ChoiceOption<T>[];
    disabled?: boolean;
    className: string;
    testId?: string;
    onChange(value: T): void;
}): ReactElement {
    const buttons = useRef<(HTMLButtonElement | null)[]>([]);
    const idPrefix = useId();

    const select = (index: number): void => {
        const option = props.options[index];
        if (option === undefined) {
            return;
        }
        buttons.current[index]?.focus();
        props.onChange(option.value);
    };

    const onKeyDown = (event: KeyboardEvent, index: number): void => {
        const next = nextChoiceIndex(event.key, index, props.options.length);
        if (next === null) {
            return;
        }
        event.preventDefault();
        select(next);
    };

    return (
        <div
            role="radiogroup"
            aria-label={props.label}
            className={props.className}
            data-testid={props.testId}
        >
            {props.options.map((option, index) => {
                const checked = option.value === props.value;
                const labelId = `${idPrefix}-${option.value}-label`;
                const hintId = `${idPrefix}-${option.value}-hint`;
                return (
                    <button
                        key={option.value}
                        ref={(element) => {
                            buttons.current[index] = element;
                        }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        aria-labelledby={labelId}
                        aria-describedby={hintId}
                        tabIndex={checked ? 0 : -1}
                        disabled={props.disabled}
                        className="ts-choice"
                        onClick={() => {
                            props.onChange(option.value);
                        }}
                        onKeyDown={(event) => {
                            onKeyDown(event, index);
                        }}
                    >
                        {option.preview}
                        <span className="ts-radio-mark" aria-hidden="true" />
                        <span className="ts-choice-text">
                            <strong id={labelId}>{option.label}</strong>
                            <small id={hintId}>{option.hint}</small>
                        </span>
                    </button>
                );
            })}
        </div>
    );
}
