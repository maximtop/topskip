import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../../src');
const EN = JSON.parse(
    readFileSync(path.join(SRC, '_locales/en/messages.json'), 'utf8'),
) as Record<string, unknown>;

/**
 * Files that resolve Diagnostics / popup-indicator copy through
 * `translator.getMessage('<key>', …)`.
 */
const SOURCES = [
    'options/DiagnosticsPanel.tsx',
    'options/options.tsx',
    'popup/PopupApp.tsx',
    'popup/popup-view-model.ts',
];
const KEY_LITERAL = /getMessage\(\s*'([a-z0-9_]+)'/gu;

/**
 * Keys named in the popup's state layout table rather than inline calls.
 */
const LAYOUT_KEY_LITERAL = /Key: '([a-z0-9_]+)'/gu;

describe('English catalog covers every Diagnostics / popup indicator key (FR-043)', () => {
    it.each(SOURCES)('%s uses only keys present in en', (file) => {
        const text = readFileSync(path.join(SRC, file), 'utf8');
        const used = [
            ...text.matchAll(KEY_LITERAL),
            ...text.matchAll(LAYOUT_KEY_LITERAL),
        ].map((m) => m[1]!); // Both patterns require the key capture.
        expect(used.length).toBeGreaterThan(0);
        for (const key of used) {
            expect(EN, key).toHaveProperty(key);
        }
    });

    it('the Diagnostics heading and popup indicator keys are among the scanned calls', () => {
        const panel = readFileSync(
            path.join(SRC, 'options/DiagnosticsPanel.tsx'),
            'utf8',
        );
        const options = readFileSync(
            path.join(SRC, 'options/options.tsx'),
            'utf8',
        );
        const popup = readFileSync(
            path.join(SRC, 'popup/popup-view-model.ts'),
            'utf8',
        );
        expect(panel).toMatch(
            /getMessage\(\s*'options_diagnostics_switch_label'/u,
        );
        expect(options).toContain("labelKey: 'options_section_diagnostics'");
        expect(popup).toContain("getMessage('popup_debug_logging_on')");
    });
});
