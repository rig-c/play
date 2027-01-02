import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALIASES } from '../alias-tarball.mjs';
import {
  aliasRecovery,
  canonicalRecovery,
  commitRequest,
  otherSha,
  recordings,
  root,
  source,
  tagSha,
  type CommitRecording,
  type Scenario,
} from './context.ts';
import type { ReleaseWorkflowHarness } from './harness.ts';

export function registerProvenanceCases(h: ReleaseWorkflowHarness) {
  const dispatchModes: { mode: string; config: Scenario }[] = [
    { mode: 'push', config: { event: 'push', tag: 'ignored-input', aliasVersion: 'ignored-alias' } },
    { mode: 'canonical', config: {} },
    { mode: 'alias', config: { tag: '', aliasVersion: '1.12.0', served: ['@rig-c/play'] } },
  ];
  for (const { mode, config } of dispatchModes) {
    test.each([{ headQueryFails: true }, { headSha: '' }, { headSha: otherSha }])(
      `${mode} source guard fails closed before install/publish for %j`,
      failure => {
        const r = h.exercise({ ...config, ...failure });
        expect(r.status).not.toBe(0);
        expect(h.published(r)).toEqual([]);
        h.noInstallOrPublish(r);
        expect(r.output).toContain(
          'headQueryFails' in failure || failure.headSha === '' ? 'PROVENANCE_SHA_LOOKUP' : 'PROVENANCE_SHA_MISMATCH',
        );
        if (failure.headSha === otherSha) {
          expect(r.output).toContain(otherSha);
          expect(r.output).toContain(tagSha);
          expect(r.output).toContain(mode === 'alias' ? aliasRecovery('rig-play spine-html') : canonicalRecovery);
        }
        expect(r.calls.filter(c => c.command === 'git').at(-1)?.args).toEqual(['rev-parse', '--verify', 'HEAD^{commit}']);
        expect(r.calls.some(c => c.command === 'npm' && c.args[0] === 'pack')).toBe(false);
        expect(r.actions.some(a => a.uses === 'actions/setup-node@v4' || a.uses === 'oven-sh/setup-bun@v2')).toBe(false);
        if (mode !== 'alias') {
          expect(r.ran.indexOf('Verify the retry tag is on main')).toBeLessThan(
            r.ran.indexOf('Verify the dispatched source commit'),
          );
          expect(r.ran).not.toContain('Verify the retry tag matches the package');
        }
      },
    );
  }

  const modes: { mode: string; config: Scenario }[] = [
    { mode: 'push', config: { event: 'push', tag: 'bad-input', aliasVersion: 'ignored' } },
    { mode: 'tag', config: {} },
    { mode: 'alias', config: { tag: '', aliasVersion: '1.12.0', served: ['@rig-c/play'] } },
  ];
  for (const { mode, config } of modes) {
    const recordedScenario = (recording: CommitRecording): Scenario => ({
      ...config,
      recording: recording.name,
      ...(mode === 'alias' ? { aliasVersion: recording.tag.slice(1) } : {}),
    });
    test.each(recordings)(
      `${mode} resolves recorded $name via full refs/tags commit request (offline replay)`,
      recording => {
        const r = h.exercise(recordedScenario(recording));
        const response = recording.responses.find(res => res.argv[2].includes('/refs%2Ftags%2F'))!;
        expect(r.status).toBe(0);
        expect(r.calls.filter(c => c.command === 'gh' && c.args[1]?.includes('/commits/')).map(c => c.args)).toEqual([
          response.argv.slice(1),
        ]);
        expect(r.calls.find(c => c.command === 'commit-response')?.args).toEqual([
          response.argv[2],
          response.stdout,
          response.stderr,
          response.exit,
        ]);
        expect(r.outputs.checkout_ref).toBe(recording.commitSha);
        expect(r.actions.filter(a => a.uses === 'actions/checkout@v4').map(a => a.ref)).toEqual([recording.commitSha]);
        expect(h.published(r)).toEqual(mode === 'alias' ? ALIASES : ['@rig-c/play', ...ALIASES]);
        // A real commit differing from the old synthetic default must still fail
        // both SHA guards when the run context or checked-out HEAD differs.
        const mismatch = h.unresolvedBeforeCheckout(
          { ...recordedScenario(recording), runSha: otherSha },
          'PROVENANCE_SHA_MISMATCH',
        );
        expect(mismatch.output).toContain(otherSha);
        expect(mismatch.output).toContain(recording.commitSha);
        expect(mismatch.output).toContain(`--repo ${recording.repo} --ref ${recording.tag}`);
        const movedHead = h.exercise({ ...recordedScenario(recording), headSha: otherSha });
        expect(movedHead.status).toBe(1);
        expect(movedHead.output).toContain('PROVENANCE_SHA_MISMATCH');
        expect(movedHead.aliasRan).toBe(mode === 'alias');
        expect(h.published(movedHead)).toEqual([]);
        h.noInstallOrPublish(movedHead);
        expect(movedHead.output).toContain(otherSha);
        expect(movedHead.output).toContain(recording.commitSha);
      },
    );

    test.each(recordings)(`${mode} old-prefix planted mutant: recorded $name (offline copied input)`, recording => {
      // Announce before execution; mutate only a separate YAML copy. Never write
      // the candidate. Private evidence may retain the copied input for review.
      const before = readFileSync(join(root, '.github/workflows/release.yml'));
      const candidateHash = createHash('sha256').update(before).digest('hex');
      const dir = mkdtempSync(join(process.env.RELEASE_WORKFLOW_EVIDENCE_DIR ?? tmpdir(), 'play-release-mutant-'));
      try {
        const oldPrefix = 'commits/tags%2F$release_tag';
        const fullPrefix = 'commits/refs%2Ftags%2F$release_tag';
        expect(source.split(fullPrefix)).toHaveLength(2);
        const copiedInput = join(dir, 'release.yml');
        writeFileSync(copiedInput, source.replace(fullPrefix, oldPrefix));
        const r = h.exercise(recordedScenario(recording), copiedInput);
        const response = recording.responses.find(res => res.argv[2].includes('/commits/tags%2F'))!;
        expect(r.calls.find(c => c.command === 'commit-response')?.args).toEqual([
          response.argv[2],
          response.stdout,
          response.stderr,
          response.exit,
        ]);
        if (response.exit !== 0) {
          expect(response.httpStatus).toBe(422);
          expect(r.status).toBe(1);
          expect(r.output).toContain('RELEASE_TAG_UNRESOLVED');
          expect(r.output).toContain('No commit found for SHA: tags/v2.45.0');
          expect(r.outputs).toEqual({});
          expect(r.outputWrites.find(w => w.step === 'target')?.text).toBe('');
          expect(r.actions.some(a => a.uses === 'actions/checkout@v4')).toBe(false);
          expect(r.calls.some(c => c.command === 'git')).toBe(false);
          expect(h.published(r)).toEqual([]);
          expect(r.aliasRan).toBe(false);
          h.noInstallOrPublish(r);
        } else {
          expect(response.httpStatus).toBe(200);
          expect(r.status).toBe(0);
          expect(r.outputs.checkout_ref).toBe(recording.commitSha);
          expect(r.actions.filter(a => a.uses === 'actions/checkout@v4').map(a => a.ref)).toEqual([recording.commitSha]);
          expect(h.published(r)).toEqual(mode === 'alias' ? ALIASES : ['@rig-c/play', ...ALIASES]);
        }
        const after = readFileSync(join(root, '.github/workflows/release.yml'));
        expect(after.equals(before)).toBe(true);
        expect(createHash('sha256').update(after).digest('hex')).toBe(candidateHash);
        if (process.env.RELEASE_WORKFLOW_MOCK_LOG) {
          appendFileSync(
            process.env.RELEASE_WORKFLOW_MOCK_LOG,
            JSON.stringify({
              mutant: 'old-prefix',
              mode,
              recording: recording.name,
              status: r.status,
              failure: response.exit ? 'RELEASE_TAG_UNRESOLVED' : null,
              candidateHashBefore: candidateHash,
              candidateHashAfter: createHash('sha256').update(after).digest('hex'),
              mutantHash: r.workflowSha256,
            }) + '\n',
          );
        }
      } finally {
        if (!process.env.RELEASE_WORKFLOW_EVIDENCE_DIR) rmSync(dir, { recursive: true, force: true });
      }
    });

    test.each([
      { commitLookupFails: true },
      { resolvedSha: '' },
      { resolvedSha: 'null' },
      { resolvedSha: 'not-a-sha' },
      { resolvedSha: 'a'.repeat(39) },
      { resolvedSha: 'a'.repeat(41) },
      { resolvedSha: 'A'.repeat(40) },
      { resolvedSha: ' ' + tagSha },
      { resolvedSha: tagSha + ' ' },
      { resolvedSha: tagSha + '\n' + otherSha },
      { resolvedSha: tagSha + '\npublish=true' },
    ])(`${mode} unresolved commit fails closed before checkout for %j`, failure => {
      const r = h.unresolvedBeforeCheckout({ ...config, ...failure }, 'RELEASE_TAG_UNRESOLVED');
      expect(r.calls.filter(c => c.command === 'gh' && c.args[1]?.includes('/commits/')).map(c => c.args)).toEqual([
        commitRequest,
      ]);
    });

    test.each([otherSha, ''])(
      `${mode} run SHA %j mismatches before checkout and preserves mode-specific recovery`,
      runSha => {
        const r = h.unresolvedBeforeCheckout({ ...config, runSha }, 'PROVENANCE_SHA_MISMATCH');
        expect(r.output).toContain(runSha || '<missing>');
        expect(r.output).toContain(tagSha);
        expect(r.output).toContain('the tag remains cut');
        expect(r.output).toContain(mode === 'alias' ? aliasRecovery('rig-play spine-html') : canonicalRecovery);
        if (mode === 'push') expect(r.timeline).toEqual(['Resolve the release target']);
      },
    );

    test(`${mode} tag movement after resolution cannot change the checkout`, () => {
      const r = h.exercise({ ...config, movedTagSha: otherSha });
      expect(r.status).toBe(0);
      expect(r.state.checkoutSha).toBe(tagSha);
      expect(r.outputs.checkout_ref).toBe(tagSha);
      expect(r.actions.filter(a => a.uses === 'actions/checkout@v4').map(a => a.ref)).toEqual([tagSha]);
    });
  }

  test('tag push with mismatched run SHA refuses before install, canonical and both alias publishes and prints dispatch recovery', () => {
    const r = h.unresolvedBeforeCheckout({ event: 'push', runSha: otherSha }, 'PROVENANCE_SHA_MISMATCH');
    expect(r.output).toContain(otherSha);
    expect(r.output).toContain(tagSha);
    expect(r.output).toContain(canonicalRecovery);
    expect(
      r.calls.filter(c => (c.command === 'npm' && ['install', 'publish'].includes(c.args[0])) || c.command === 'bun'),
    ).toEqual([]);
    expect(h.recoveryArgs(r.output.split('recover with ')[1].trim())).toEqual([
      'workflow',
      'run',
      'release.yml',
      '--repo',
      'rig-c/play',
      '--ref',
      'v1.12.0',
      '-f',
      'tag=v1.12.0',
    ]);
  });

  for (const names of ['spine-html', 'rig-play', 'rig-play spine-html', 'spine-html; $(printf unsafe > injected) "quote"']) {
    for (const afterCheckout of [false, true]) {
      test(`alias recovery preserves safely quoted selection ${JSON.stringify(names)} (${afterCheckout ? 'HEAD' : 'resolver'} mismatch)`, () => {
        const r = h.exercise({
          tag: '',
          aliasVersion: '1.12.0',
          aliasNames: names,
          served: ['@rig-c/play'],
          ...(afterCheckout ? { headSha: otherSha } : { runSha: otherSha }),
        });
        expect(r.status).not.toBe(0);
        h.noInstallOrPublish(r);
        expect(r.output).toContain('PROVENANCE_SHA_MISMATCH');
        expect(r.output).toContain(otherSha);
        expect(r.output).toContain(tagSha);
        const hint = r.output.split('recover with ')[1].trim();
        if (!names.includes(';')) expect(hint).toBe(aliasRecovery(names));
        expect(hint).not.toContain('-f tag=');
        expect(h.recoveryArgs(hint)).toEqual([
          'workflow',
          'run',
          'release.yml',
          '--repo',
          'rig-c/play',
          '--ref',
          'v1.12.0',
          '-f',
          'alias_version=1.12.0',
          '-f',
          `alias_names=${names}`,
        ]);
      });
    }
  }
}
