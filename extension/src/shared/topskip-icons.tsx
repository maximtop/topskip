/**
 * @file Inline icons shared by settings and the toolbar.
 */

import type { ReactElement } from 'react';

/**
 * Common dimensions and color accepted by local SVG icons.
 */
export interface TopSkipIconProps {
    /**
     * Width and height in CSS pixels.
     */
    size: number;

    /**
     * Optional override for the inherited foreground color.
     */
    color?: string;
}

/**
 * Compact check mark for positive statuses.
 *
 * @param props - SVG dimensions and optional stroke color.
 *
 * @returns Check icon.
 */
export function CheckIcon(props: TopSkipIconProps): ReactElement {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={props.size}
            height={props.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={props.color ?? 'currentColor'}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M20 6 9 17l-5-5" />
        </svg>
    );
}

/**
 * Info icon used for About and helper callouts.
 *
 * @param props - SVG dimensions and optional stroke color.
 *
 * @returns Info icon.
 */
export function InfoIcon(props: TopSkipIconProps): ReactElement {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={props.size}
            height={props.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={props.color ?? 'currentColor'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 17v-5" />
            <path d="M12 8h.01" />
        </svg>
    );
}

/**
 * Pencil icon for edit actions.
 *
 * @param props - SVG dimensions and optional stroke color.
 *
 * @returns Edit icon.
 */
export function PencilIcon(props: TopSkipIconProps): ReactElement {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={props.size}
            height={props.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={props.color ?? 'currentColor'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
    );
}

/**
 * Trash icon for delete actions.
 *
 * @param props - SVG dimensions and optional stroke color.
 *
 * @returns Delete icon.
 */
export function TrashIcon(props: TopSkipIconProps): ReactElement {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={props.size}
            height={props.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={props.color ?? 'currentColor'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M3 6h18" />
            <path d="M8 6V4h8v2" />
            <path d="m19 6-1 14H6L5 6" />
            <path d="M10 11v5" />
            <path d="M14 11v5" />
        </svg>
    );
}

/**
 * X icon for cancel actions.
 *
 * @param props - SVG dimensions and optional stroke color.
 *
 * @returns Cancel icon.
 */
export function XIcon(props: TopSkipIconProps): ReactElement {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={props.size}
            height={props.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={props.color ?? 'currentColor'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
        </svg>
    );
}

/**
 * External-link icon for navigation actions.
 *
 * @param props - SVG dimensions and optional stroke color.
 *
 * @returns External-link icon.
 */
export function ExternalLinkIcon(props: TopSkipIconProps): ReactElement {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={props.size}
            height={props.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={props.color ?? 'currentColor'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M15 3h6v6" />
            <path d="M10 14 21 3" />
            <path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" />
        </svg>
    );
}

/**
 * Lock icon for local-key storage helper text.
 *
 * @param props - SVG dimensions and optional stroke color.
 *
 * @returns Lock icon.
 */
export function LockIcon(props: TopSkipIconProps): ReactElement {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={props.size}
            height={props.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={props.color ?? 'currentColor'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
    );
}
