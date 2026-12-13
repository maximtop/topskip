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
export type ChoiceOption<T extends string> = {
    value: T;
    label: string;
    hint: string;
    preview?: ReactNode;
};

/**
 * Keys that move the selection inside a radio group, per the ARIA pattern.
 */
const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown']);
const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp']);

/**
 * Card-style radio group shared by the analysis mode and theme pickers so
 * both follow the same keyboard model: one tab stop, arrows move and select.
 *
 * @param props - Options, selected value, change callback and styling hook.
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
        const last = props.options.length - 1;
        let next: number | null = null;
        if (NEXT_KEYS.has(event.key)) {
            next = index === last ? 0 : index + 1;
        } else if (PREVIOUS_KEYS.has(event.key)) {
            next = index === 0 ? last : index - 1;
        } else if (event.key === 'Home') {
            next = 0;
        } else if (event.key === 'End') {
            next = last;
        }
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
