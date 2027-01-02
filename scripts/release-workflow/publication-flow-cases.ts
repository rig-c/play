import { expect, test } from 'bun:test';
import { ALIASES } from '../alias-tarball.mjs';
import { commitRequest, tagSha } from './context.ts';
import type { ReleaseWorkflowHarness } from './harness.ts';

export function registerPublicationFlowCases(h: ReleaseWorkflowHarness) {
  test('same-SHA tag-ref retry checks out validated commit, one library build and all three publishes/confirmations without requiring a GitHub release (mock only)', () => {
    const r = h.exercise();
    expect(r.status).toBe(0);
    expect(r.aliasRan).toBe(false);
    expect(h.published(r)).toEqual(['@rig-c/play', ...ALIASES]);
    expect(r.actions.find(a => a.uses === 'actions/checkout@v4')?.ref).toBe(tagSha);
    expect(r.actions.some(a => a.uses === 'googleapis/release-please-action@v4')).toBe(false);
    expect(r.calls.filter(c => c.command === 'gh').map(c => c.args)).toEqual([commitRequest]);
    expect(h.confirmationArgs(r)).toEqual([['1.12.0']]);
    expect(r.calls.filter(c => c.command === 'compared').map(c => c.args)).toEqual(
      ALIASES.map(a => ['@rig-c/play', a, '1.12.0']),
    );
    expect(r.calls.filter(c => c.command === 'npm' && c.args[0] === 'run').map(c => c.args)).toEqual([
      ['run', 'build:lib'],
    ]);
    expect(r.calls.filter(c => c.command === 'node' && c.args[0] === 'scripts/pack-release.mjs')).toHaveLength(1);
  });

  test.each(['true', 'false'])('tag ancestry fetch handles shallow=%s before checking exact HEAD/main ancestry', shallow => {
    const r = h.exercise({ shallow });
    expect(r.status).toBe(0);
    expect(r.calls.filter(c => c.command === 'git').map(c => c.args)).toEqual([
      ['rev-parse', '--is-shallow-repository'],
      ['fetch', '--no-tags', ...(shallow === 'true' ? ['--unshallow'] : []), 'origin', 'refs/heads/main:refs/remotes/origin/main'],
      ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'],
      ['rev-parse', '--verify', 'HEAD^{commit}'],
    ]);
    expect(r.ran.indexOf('Verify the retry tag is on main')).toBeLessThan(
      r.ran.indexOf('Verify the dispatched source commit'),
    );
    expect(r.ran.indexOf('Verify the dispatched source commit')).toBeLessThan(
      r.ran.indexOf('Verify the retry tag matches the package'),
    );
  });

  test.each([
    { scenario: { ancestryStatus: 1 }, code: 'RELEASE_TAG_NOT_ON_MAIN', calls: 3 },
    { scenario: { event: 'push', ancestryStatus: 1 }, code: 'RELEASE_TAG_NOT_ON_MAIN', calls: 3 },
    { scenario: { ancestryStatus: 128 }, code: 'RELEASE_TAG_ANCESTRY_LOOKUP', calls: 3 },
    { scenario: { gitQueryFails: true }, code: 'RELEASE_TAG_ANCESTRY_LOOKUP', calls: 1 },
    { scenario: { shallow: 'unknown' }, code: 'RELEASE_TAG_ANCESTRY_LOOKUP', calls: 1 },
    { scenario: { gitFetchFails: true }, code: 'RELEASE_TAG_MAIN_FETCH', calls: 2 },
  ])('tag ancestry fails closed for %j', ({ scenario, code, calls }) => {
    const r = h.refused(scenario, code);
    expect(r.calls.filter(c => c.command === 'git')).toHaveLength(calls);
    expect(
      r.calls.some(c => (c.command === 'npm' && ['install', 'publish'].includes(c.args[0])) || c.command === 'bun'),
    ).toBe(false);
    expect(r.ran).not.toContain('Verify the retry tag matches the package');
    if (code !== 'RELEASE_TAG_NOT_ON_MAIN') expect(r.output).not.toContain('RELEASE_TAG_NOT_ON_MAIN');
  });

  test.each([
    { packageVersion: '1.11.0' },
    { packageName: 'rig-play' },
    { event: 'push', packageVersion: '1.11.0' },
    { event: 'push', packageName: 'rig-play' },
  ])('checks tagged manifest before installs/publish %j', scenario => {
    const r = h.refused(scenario, 'RELEASE_TAG_VERSION');
    expect(r.calls.some(c => c.command === 'npm' && c.args[0] === 'install')).toBe(false);
  });

  test.each([{ buildFails: true }, { packFails: true }])(
    'canonical build or pack failure prevents all publication %j',
    scenario => {
      const r = h.exercise(scenario);
      expect(r.status).not.toBe(0);
      expect(h.published(r)).toEqual([]);
      expect(h.confirmationArgs(r)).toEqual([]);
      expect(r.calls.some(c => c.command === 'compared' || (c.command === 'npm' && c.args[0] === 'publish'))).toBe(false);
      expect(r.calls.filter(c => c.command === 'npm' && c.args[0] === 'run')).toHaveLength(1);
    },
  );

  test('tag push with same SHA validates ancestry, source commit and manifest before publish and ignores dispatch inputs', () => {
    const r = h.exercise({
      event: 'push',
      ref: 'refs/tags/v1.12.0',
      tag: 'bad-input',
      aliasVersion: 'ignored',
      aliasNames: 'spine-html',
    });
    expect(r.status).toBe(0);
    expect(r.outputs.mode).toBe('tag');
    expect(h.published(r)).toEqual(['@rig-c/play', ...ALIASES]);
    expect(r.actions.find(a => a.uses === 'actions/checkout@v4')?.ref).toBe(tagSha);
    expect(r.actions.some(a => a.uses === 'googleapis/release-please-action@v4')).toBe(false);
    expect(r.calls.filter(c => c.command === 'gh').map(c => c.args)).toEqual([commitRequest]);
    expect(r.ran.indexOf('Verify the retry tag is on main')).toBeLessThan(
      r.ran.indexOf('Verify the dispatched source commit'),
    );
    expect(r.ran.indexOf('Verify the dispatched source commit')).toBeLessThan(
      r.ran.indexOf('Verify the retry tag matches the package'),
    );
    expect(h.confirmationArgs(r)).toEqual([['1.12.0']]);
    expect(r.calls.filter(c => c.command === 'compared').map(c => c.args)).toEqual(
      ALIASES.map(a => ['@rig-c/play', a, '1.12.0']),
    );
  });

  test('same-SHA tag-ref alias-only dispatch uses served canonical, named missing alias, no canonical republish/build', () => {
    const r = h.exercise({
      tag: '',
      aliasVersion: '1.12.0',
      aliasNames: 'spine-html',
      served: ['@rig-c/play', 'rig-play'],
    });
    expect(r.status).toBe(0);
    expect(r.aliasRan).toBe(true);
    expect(h.published(r)).toEqual(['spine-html']);
    expect(r.actions.find(a => a.uses === 'actions/checkout@v4')?.ref).toBe(tagSha);
    expect(r.calls.filter(c => c.command === 'gh').map(c => c.args)).toEqual([commitRequest]);
    expect(
      r.calls.some(
        c =>
          c.command === 'bun' ||
          (c.command === 'npm' && (c.args[0] === 'run' || (c.args[0] === 'install' && !c.args.includes('-g')))),
      ),
    ).toBe(false);
    expect(r.calls.filter(c => c.command === 'git').map(c => c.args)).toEqual([
      ['rev-parse', '--verify', 'HEAD^{commit}'],
    ]);
    expect(r.calls.findIndex(c => c.command === 'git')).toBeLessThan(r.calls.findIndex(c => c.command === 'npm'));
    const pack = r.calls.find(c => c.command === 'node' && c.args[1] === 'pack');
    expect(pack.args).toContain('--tarball');
    expect(h.confirmationArgs(r)).toEqual([['1.12.0', 'spine-html']]);
    expect(r.calls.filter(c => c.command === 'compared').map(c => c.args)).toEqual([
      ['@rig-c/play', 'spine-html', '1.12.0'],
    ]);
  });

  test.each([
    { aliasNames: undefined, served: ['@rig-c/play'], aliases: ALIASES, publishes: ALIASES },
    { aliasNames: '', served: ['@rig-c/play', ...ALIASES], aliases: ALIASES, publishes: [] },
    {
      aliasNames: ' \tspine-html\n  rig-play \t',
      served: ['@rig-c/play'],
      aliases: ['spine-html', 'rig-play'],
      publishes: ['spine-html', 'rig-play'],
    },
  ])('alias repair passes the intended confirmation selection for %j', ({ aliasNames, served, aliases, publishes }) => {
    const r = h.exercise({ tag: '', aliasVersion: '1.12.0', aliasNames, served });
    expect(r.status).toBe(0);
    expect(h.published(r)).toEqual(publishes);
    expect(h.confirmationArgs(r)).toEqual([['1.12.0', ...aliases]]);
    expect(r.calls.filter(c => c.command === 'compared').map(c => c.args)).toEqual(
      aliases.map(a => ['@rig-c/play', a, '1.12.0']),
    );
  });

  test('alias repair refuses a whitespace-only selection before invoking confirmation', () => {
    const r = h.exercise({ tag: '', aliasVersion: '1.12.0', aliasNames: ' \t\n ', served: ['@rig-c/play'] });
    expect(r.status).toBe(2);
    expect(r.output).toContain('alias_names must name at least one alias');
    expect(h.published(r)).toEqual([]);
    expect(h.confirmationArgs(r)).toEqual([]);
  });

  test.each([
    { config: {}, publishes: ['@rig-c/play', ...ALIASES], args: ['1.12.0'] },
    {
      config: { tag: '', aliasVersion: '1.12.0', aliasNames: 'rig-play', served: ['@rig-c/play'] },
      publishes: ['rig-play'],
      args: ['1.12.0', 'rig-play'],
    },
  ])('confirmation exit 3 is reported after publication for %j', ({ config, publishes, args }) => {
    const r = h.exercise({ ...config, confirmationUnavailable: true });
    expect(r.status).toBe(3);
    expect(r.output).toContain('confirmation NOT taken; re-run the confirm');
    expect(h.published(r)).toEqual(publishes);
    expect(h.confirmationArgs(r)).toEqual([args]);
    expect(r.calls.some(c => c.command === 'compared')).toBe(false);
    expect(r.ran).not.toContain('Render the published installation in Chromium');
  });
}
