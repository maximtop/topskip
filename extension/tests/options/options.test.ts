// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {

    afterEach,
    beforeEach,
    expect,
    it,
    vi,
} from 'vitest';

import { OptionsApp } from '@/options/options';
import { DEFAULT_DETECTION_MODEL_ID } from '@/shared/detection-models';
import { TOPSKIP_MESSAGE, type TopSkipRuntimeMessage } from '@/shared/messages';

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock('@/shared/browser', () => ({
    default: {
        storage: {
            onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
            session: { get: async () => ({}) },
        },
        runtime: {
            getManifest: () => ({ version: '1' }),
            connect: () => ({ onMessage: { addListener: vi.fn() }, disconnect: vi.fn() }),
            sendMessage,
        },
    },
}));
vi.mock('@/shared/i18n/translator', () => ({ translator: { getMessage: (key: string) => key } }));

const prefs = {
    enabled: true,
    analysisMode: 'byok',
    providerId: 'openrouter',
    activeModelId: DEFAULT_DETECTION_MODEL_ID,
    theme: 'light',
} as const;
let root: Root;

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }));
    sendMessage.mockReset().mockImplementation(async ({ type }: TopSkipRuntimeMessage) => {
        if (type === TOPSKIP_MESSAGE.GET_PREFS) {
            return { ok: true, prefs };
        }
        return {
            ok: true,
            activeModelId: prefs.activeModelId,
            models: [{ id: prefs.activeModelId, providerId: prefs.providerId }],
            customOpenRouterModels: [],
            connections: [{
                requiredForActiveModel: true,
                providerId: prefs.providerId,
                hostAccessStatus: 'granted',
                status: 'saved',
                apiKeyMasked: '****1234',
            }],
        };
    });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => {
        const app = createElement(OptionsApp, { initialPrefs: prefs });
        root.render(createElement(MantineProvider, { env: 'test' }, app));
    });
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});

function button(key: string): HTMLButtonElement {
    const match = [...document.querySelectorAll('button')].find((el) => el.textContent?.includes(key));
    if (!match) {
        throw new Error(key);
    }
    return match;
}

async function typeDraft(selector: string, value: string): Promise<void> {
    const field = document.querySelector(selector);
    if (!(field instanceof HTMLInputElement)) {
        throw new Error(selector);
    }
    await act(async () => {
        // Use the native setter so React observes the input event as a user edit.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

it.each([
    ['invalid_format', 'options_model_invalid_format'],
    ['not_found', 'options_model_not_found'],
])('keeps the dialog locked until validation settles and translates %s', async (reason, key) => {
    await act(async () => button('options_add_model_link').click());
    await typeDraft('[role="dialog"] input', 'vendor/custom');
    let finish = (): void => {};
    sendMessage.mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ ok: true, valid: false, reason });
    }));
    await act(async () => button('options_add_button').click());
    const close = document.querySelector<HTMLButtonElement>('[aria-label="options_close_button"]');
    expect(close?.disabled).toBe(true);
    expect(button('options_cancel_button').disabled).toBe(true);
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.disabled).toBe(true);
    await act(async () => {
        document.querySelector<HTMLElement>('.mantine-Modal-overlay')!.click();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }));
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => finish());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(key);
    expect(close?.disabled).toBe(false);
    await act(async () => close?.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('keeps an unverified submission locked through add and selects it on success', async () => {
    await act(async () => button('options_add_model_link').click());
    await typeDraft('[role="dialog"] input', 'vendor/custom');
    sendMessage.mockResolvedValueOnce({ ok: false, error: 'internal' });
    await act(async () => button('options_add_button').click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('options_error_validate_model');
    let finish = (): void => {};
    sendMessage.mockResolvedValueOnce({ ok: true, valid: true, unverified: true })
        .mockImplementationOnce(() => new Promise((resolve) => {
            finish = () => resolve({ ok: true, customModels: ['vendor/custom'] });
        }));
    await act(async () => button('options_add_button').click());
    expect(button('options_cancel_button').disabled).toBe(true);
    await act(async () => finish());
    expect(sendMessage).toHaveBeenCalledWith({
        type: TOPSKIP_MESSAGE.SET_ACTIVE_MODEL,
        modelId: 'openrouter:vendor/custom',
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
