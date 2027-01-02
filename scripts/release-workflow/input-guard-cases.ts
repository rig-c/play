import { expect, test } from 'bun:test';
import { otherSha } from './context.ts';
import type { ReleaseWorkflowHarness } from './harness.ts';

export function registerInputGuardCases(h: ReleaseWorkflowHarness) {
  test.each(['v1.12.0;touch injected', 'v1.12.0\npublish=true', '1.12.0', 'v1.12.0-beta.1', 'v01.12.0'])(
    'rejects malformed tag %j before external requests',
    tag => {
      const r = h.unresolvedBeforeCheckout({ tag }, 'RELEASE_TAG_FORM');
      expect(r.calls).toEqual([]);
    },
  );

  for (const event of ['workflow_dispatch', 'push'] as const) {
    test(`${event} canonical already served refuses and never hijacks alias repair`, () => {
      h.unresolvedBeforeCheckout({ event, served: ['@rig-c/play'] }, 'RELEASE_ALREADY_PUBLISHED');
    });
    test.each(['E403', 'E401', 'E500', 'ETIMEDOUT', 'ENOTFOUND'])(
      `${event} registry %s fails closed`,
      registryError => {
        h.unresolvedBeforeCheckout({ event, registryError }, 'RELEASE_REGISTRY_LOOKUP');
      },
    );
    test(`${event} malformed registry failure fails closed`, () => {
      h.unresolvedBeforeCheckout({ event, registryMalformed: true }, 'RELEASE_REGISTRY_LOOKUP');
    });
  }

  test.each([
    { tag: '', aliasVersion: '' },
    { tag: 'v1.12.0', aliasVersion: '1.12.0' },
    { tag: '', aliasVersion: '1.12.0;bad' },
    { tag: '', aliasVersion: '1.12.0-beta.1' },
    { tag: '', aliasVersion: '01.12.0' },
    { event: 'pull_request' },
  ])('rejects ambiguous/empty/invalid mode %j', scenario => {
    const r = h.unresolvedBeforeCheckout(scenario, 'RELEASE_MODE');
    expect(r.calls).toEqual([]);
  });

  test.each([
    { ref: 'refs/heads/main' },
    { ref: 'refs/heads/other' },
    { ref: 'refs/heads/main', runSha: otherSha },
    { ref: 'refs/tags/v1.11.0' },
    { ref: '' },
  ])('canonical dispatch refuses non-matching workflow ref %j before registry/API calls', scenario => {
    const r = h.unresolvedBeforeCheckout(scenario, 'RELEASE_REF_NOT_TAG');
    expect(r.calls).toEqual([]);
  });

  test.each([
    '',
    'refs/heads/main',
    'refs/heads/v1.12.0',
    'refs/pull/1/merge',
    'refs/tags/',
    'refs/tags/1.12.0',
    'refs/tags/v01.12.0',
    'refs/tags/v1.12.0-beta.1',
    'refs/tags/v1.12.0\npublish=true',
    'refs/tags/v1.12.0;bad',
  ])('push refuses non-tag or malformed ref %j without API requests', ref => {
    const r = h.unresolvedBeforeCheckout({ event: 'push', ref }, 'RELEASE_TAG_FORM');
    expect(r.calls).toEqual([]);
  });
}
