import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {

    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { POPUP_TRACK_MODE, type PopupTrackMode } from '@/popup/popup-view-model';
import { PromoTimeline } from '@/popup/PromoTimeline';

vi.mock('@/shared/browser', () => {
    const catalog = JSON.parse(
        readFileSync(path.resolve(__dirname, '../../src/_locales/en/messages.json'), 'utf8'),
    ) as Record<string, { message: string }>;
    return {
        default: {
            i18n: {
                getMessage: (key: string) => catalog[key]?.message ?? '',
                getUILanguage: () => 'en',
            },
        },
    };
});

function renderTimeline(positionSec: number | null, mode: PopupTrackMode): string {
    return renderToStaticMarkup(createElement(PromoTimeline, {
        track: {
            mode,
            durationSec: 300,
            positionSec,
            segments: [{ startSec: 100, endSec: 110, approximate: false }],
        },
    }));
}

describe('PromoTimeline', () => {
    it('shows only the duration while playback time is unknown', () => {
        const html = renderTimeline(null, POPUP_TRACK_MODE.Static);
        expect(html).toContain('Video length 5:00');
        expect(html).not.toContain('0:00');
        expect(html).not.toContain('popup-timeline-playhead');
        expect(html).toContain('popup-timeline-segment');
    });

    it('shows the start and playhead when playback reports zero', () => {
        const html = renderTimeline(0, POPUP_TRACK_MODE.Static);
        expect(html).toContain('Playback at 0:00 of 5:00');
        expect(html).toContain('>0:00<');
        expect(html).toContain('popup-timeline-playhead');
    });

    it('hides marks while scanning', () => {
        expect(renderTimeline(10, POPUP_TRACK_MODE.Scan)).not.toContain('popup-timeline-segment');
    });
});
