import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    buildBenchmarkMessages,
    buildBenchmarkRequestBody,
    runBenchmarkPreflight,
} from '../../lib/promo-benchmark-core';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

describe('promo benchmark preflight', () => {
    it('passes preflight on the real corpus with the default matrix', () => {
        expect(() => runBenchmarkPreflight({
            repoRoot: REPO_ROOT,
            requestedModelIds: [],
            reasoning: 'default',
        })).not.toThrow();
    });

    it('sends identical messages and omits default reasoning', () => {
        const preflight = runBenchmarkPreflight({
            repoRoot: REPO_ROOT,
            requestedModelIds: ['glm-5.2', 'gpt-5.6-sol'],
            reasoning: 'default',
        });
        const item = preflight.manifest.items[0]!;
        const messages = buildBenchmarkMessages(preflight.corpusRoot, item);
        const first = buildBenchmarkRequestBody({
            model: 'glm-5.2',
            messages,
            reasoning: 'default',
        });
        const second = buildBenchmarkRequestBody({
            model: 'gpt-5.6-sol',
            messages,
            reasoning: 'default',
        });

        expect(first.messages).toEqual(second.messages);
        expect(Object.hasOwn(first, 'reasoning_effort')).toBe(false);
        expect(Object.hasOwn(second, 'reasoning_effort')).toBe(false);
        expect(Object.hasOwn(first, 'max_tokens')).toBe(false);
        expect(Object.hasOwn(second, 'max_tokens')).toBe(false);
    });

    it('rejects an unsupported effort before inference', () => {
        expect(() => runBenchmarkPreflight({
            repoRoot: REPO_ROOT,
            requestedModelIds: ['kimi-k3'],
            reasoning: 'none',
        })).toThrow('Requested reasoning is unsupported.');
    });
});
