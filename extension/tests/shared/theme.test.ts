import { describe, expect, it } from 'vitest';

import {
    toMantineColorScheme,
    topskipColorSchemeManager,
} from '@/shared/theme';

describe('theme color scheme', () => {
    it('maps the stored theme onto Mantine color schemes', () => {
        expect(toMantineColorScheme('light')).toBe('light');
        expect(toMantineColorScheme('dark')).toBe('dark');
        expect(toMantineColorScheme('system')).toBe('auto');
    });

    it('never persists the scheme outside background prefs', () => {
        expect(topskipColorSchemeManager.get('auto')).toBe('auto');
        topskipColorSchemeManager.set('dark');
        expect(topskipColorSchemeManager.get('light')).toBe('light');
    });
});
