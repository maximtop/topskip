import { describe, expect, it } from 'vitest';

import { nextChoiceIndex } from '@/options/ChoiceGroup';

describe.each([2, 3])('keyboard navigation with %i choices', (count) => {
    const last = count - 1;

    it.each(['ArrowRight', 'ArrowDown'])('%s advances and wraps to the first choice', (key) => {
        for (let index = 0; index < last; index += 1) {
            expect(nextChoiceIndex(key, index, count)).toBe(index + 1);
        }
        expect(nextChoiceIndex(key, last, count)).toBe(0);
    });

    it.each(['ArrowLeft', 'ArrowUp'])('%s moves back and wraps to the last choice', (key) => {
        for (let index = last; index > 0; index -= 1) {
            expect(nextChoiceIndex(key, index, count)).toBe(index - 1);
        }
        expect(nextChoiceIndex(key, 0, count)).toBe(last);
    });

    it('jumps to the first and last choices with Home and End', () => {
        expect(nextChoiceIndex('Home', last, count)).toBe(0);
        expect(nextChoiceIndex('End', 0, count)).toBe(last);
    });

    it.each(['Tab', 'Enter', ' '])('leaves %j to the browser', (key) => {
        expect(nextChoiceIndex(key, 0, count)).toBeNull();
    });
});
