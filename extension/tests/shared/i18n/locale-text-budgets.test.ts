import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { translate, type Locale } from '@adguard/translate';
import { describe, expect, it } from 'vitest';

import { AVAILABLE_LOCALES } from '@/shared/i18n/locale-constants';

const LOCALES_DIR = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../src/_locales',
);
const MESSAGES_FILE = 'messages.json';

/**
 * Reads one catalog entry; a missing key or field fails the test loudly.
 *
 * @param locale - Locale directory name.
 * @param key - Message key.
 *
 * @returns Localized text, empty when absent.
 *
 * @throws {Error} When the catalog file is not an object or lacks `key`.
 */
function readLocaleEntry(
    locale: string,
    key: string,
): string {
    const file = path.join(LOCALES_DIR, locale, MESSAGES_FILE);
    const catalog: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof catalog !== 'object' || catalog === null) {
        throw new Error(`${file}: not an object`);
    }
    const entry: unknown = Reflect.get(catalog, key);
    if (typeof entry !== 'object' || entry === null) {
        throw new Error(`${file}: missing "${key}"`);
    }
    const message: unknown = Reflect.get(entry, 'message');
    return typeof message === 'string' ? message : '';
}

const TITLE_KEY = 'popup_found_title';
const SEGMENT_COUNTS = [0, 1, 2, 3, 5, 11, 21, 100];

describe('locale plural forms', () => {
    it.each(AVAILABLE_LOCALES)('%s renders a nonblank title for each segment count', (locale) => {
        const message = readLocaleEntry(locale, TITLE_KEY);
        const translator = translate.createTranslator({
            getMessage: () => message,
            // The extension passes lowercase catalog IDs to the plural rules.
            getUILanguage: () => locale.toLowerCase() as Locale,
            // A missing translation must fail rather than silently returning English.
            getBaseMessage: () => '',
            getBaseUILanguage: () => 'en',
        });
        for (const count of SEGMENT_COUNTS) {
            expect(translator.getPlural(TITLE_KEY, count).trim(), `${locale} count ${count}`).not.toBe('');
        }
    });
});
