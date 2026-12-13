/**
 * @file Common branding for settings and the toolbar.
 */

import { translator } from '@/shared/i18n/translator';

import type { ReactElement } from 'react';

const BRAND_ICON_PATH = 'icons/icon128.png';

/**
 * The adjacent name already labels the decorative icon.
 *
 * @param props - Dimensions for the containing header.
 * @param props.size - Icon width and height in pixels.
 */
export function BrandMark(props: { size: number }): ReactElement {
    return (
        <>
            <img className="ts-brand-mark" src={BRAND_ICON_PATH} width={props.size} height={props.size} alt="" />
            <span>{translator.getMessage('popup_heading')}</span>
        </>
    );
}
