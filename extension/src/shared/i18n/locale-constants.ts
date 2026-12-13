/**
 * @file Locale identity derived from the repository's `.twosky.json`
 * languages configuration.
 */

import twosky from '../../../.twosky.json';

/**
 * Locale code derived from the `.twosky.json` languages object.
 */
export type AvailableLocale = keyof (typeof twosky)[0]['languages'];

/**
 * Base locale used as fallback when translations are missing.
 */
export const BASE_LOCALE: AvailableLocale = 'en';

/**
 * All supported locale codes, derived from `.twosky.json` languages.
 * Sorted alphabetically.
 */
export const AVAILABLE_LOCALES: AvailableLocale[] = (
    Object.keys(twosky[0]!.languages) as AvailableLocale[] // .twosky.json always has one config entry
).sort();
