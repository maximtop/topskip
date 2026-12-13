/**
 * @file Keep direct links and one-shot settings navigation interchangeable.
 */

import { OPTIONS_SECTION, type OptionsSection } from '@/shared/constants';

const HASH_PREFIX = '#';
export const OPTIONS_SECTION_KEY = 'topskipOptionsSection';

/**
 * Preserve the same reference for cold and already open settings.
 *
 * @param section - Destination chosen in the popup.
 */
export function formatSectionHash(section: OptionsSection): string {
    return `${HASH_PREFIX}${section}`;
}

/**
 * Accept old bookmarks as well as links from the current popup.
 *
 * @param hash - A section id with or without its URL prefix.
 */
export function parseOptionsSectionHash(hash: string): OptionsSection | null {
    const id = hash.startsWith(HASH_PREFIX) ? hash.slice(HASH_PREFIX.length) : hash;
    if (id === 'general') {
        return OPTIONS_SECTION.Analysis;
    }
    return Object.values(OPTIONS_SECTION).find((section) => section === id) ?? null;
}
