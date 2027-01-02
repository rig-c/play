import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ALIASES } from '../alias-tarball.mjs';
import {
  digest,
  publicationSteps,
  recordings,
  resolver,
  root,
  source,
  sourceGuard,
  workflow,
  type Step,
} from './context.ts';

export function registerContractCases() {
  test('recorded bytes identify annotated refusal versus lightweight resolution, not synthetic tag labels', () => {
    expect(recordings.map(r => [r.repo, r.tag])).toEqual([
      ['git/git', 'v2.45.0'],
      ['rig-c/play', 'v1.14.0'],
    ]);
    for (const recording of recordings) {
      expect(recording.ref.argv).toEqual(['gh', 'api', `repos/${recording.repo}/git/ref/tags/${recording.tag}`]);
      expect(recording.ref.exit).toBe(0);
      expect(recording.ref.stderr).toBe('');
      const ref = JSON.parse(recording.ref.stdout);
      expect(ref.ref).toBe('refs/tags/' + recording.tag);
      const annotated = recording.repo === 'git/git';
      expect(ref.object.type).toBe(annotated ? 'tag' : 'commit');
      if (annotated) expect(ref.object.sha).not.toBe(recording.commitSha);
      else expect(ref.object.sha).toBe(recording.commitSha);
      expect(recording.responses).toHaveLength(2);
      for (const [index, response] of recording.responses.entries()) {
        expect(response.argv).toEqual([
          'gh',
          'api',
          `repos/${recording.repo}/commits/${index ? 'refs%2Ftags' : 'tags'}%2F${recording.tag}`,
          '--jq',
          '.sha',
        ]);
        for (const stream of ['stdout', 'stderr'] as const) {
          expect(createHash('sha256').update(response[stream]).digest('hex')).toBe(response[`${stream}Sha256`]);
        }
        if (annotated && index === 0) {
          expect(response.httpStatus).toBe(422);
          expect(response.exit).toBe(1);
          expect(JSON.parse(response.stdout)).toEqual({
            message: 'No commit found for SHA: tags/v2.45.0',
            documentation_url: 'https://docs.github.com/rest/commits/commits#get-a-commit',
            status: '422',
          });
          expect(response.stderr).toBe('gh: No commit found for SHA: tags/v2.45.0 (HTTP 422)\n');
        } else {
          expect(response.httpStatus).toBe(200);
          expect(response.exit).toBe(0);
          expect(response.stdout).toBe(recording.commitSha + '\n');
          expect(response.stderr).toBe('');
        }
      }
    }
  });

  test('pins publication bodies, order and alias recovery steps', () => {
    const clean = (s: Step) => {
      const c = structuredClone(s);
      delete c.if;
      if (c.uses === 'actions/checkout@v4') delete c.with!.ref;
      if (c.env) delete c.env.TAG_NAME;
      return c;
    };
    // SHA-256 of parsed publication steps, excluding only routing condition/ref.
    expect(digest(publicationSteps.map(clean))).toBe('9e859854a0741ddcaf4348fcd9dc8ebfe15ec030e38954b03f05b5c85698e608');
    expect(
      digest(
        workflow.jobs.alias.steps
          .filter((s: Step) => !sourceGuard(s))
          .map((s: Step) =>
            s.uses === 'actions/checkout@v4' ? { ...s, with: { ...s.with, ref: 'v${{ inputs.alias_version }}' } } : s,
          ),
      ),
    ).toBe('dfbd602957cfc896d8c8cb268c0992df56057b9b5323a9c198790514b93880dc');
    // Preserve the existing steps in full, including publish conditions and
    // the canonical HEAD-to-main ancestry guard, with release-please removed.
    expect(digest(workflow.jobs.release.steps.filter((s: Step) => s.id !== 'target' && !sourceGuard(s)))).toBe(
      'e2d637cb6840ed2afbee11d9ef73da11daad4067ed960c11425532edb5a58034',
    );
    expect(existsSync(join(root, 'release-please-config.json'))).toBe(false);
    expect(existsSync(join(root, '.release-please-manifest.json'))).toBe(false);
    expect(source).not.toContain('release-please');
    expect(source).not.toContain('/releases/tags/');
    expect(ALIASES).toEqual(['rig-play', 'spine-html']);
    expect(workflow.concurrency).toEqual({ group: 'release-${{ github.ref }}', 'cancel-in-progress': false });
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.release.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(workflow.jobs.alias.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(workflow.jobs.release['runs-on']).toBe('ubuntu-24.04');
    expect(workflow.jobs.alias.needs).toBe('release');
    expect(workflow.on.workflow_dispatch.inputs.tag.required).toBe(false);
    expect(workflow.on.workflow_dispatch.inputs.alias_version.required).toBe(false);
    expect(workflow.on.push).toEqual({ tags: ['v*'] });
    expect(workflow.on.workflow_dispatch.inputs.alias_names).toEqual({
      description: 'Which aliases to publish, space-separated (an alias already at that version would be refused)',
      required: true,
      default: 'rig-play spine-html',
      type: 'string',
    });
    expect(workflow.jobs.release.outputs).toEqual({
      mode: '${{ steps.target.outputs.mode }}',
      checkout_ref: '${{ steps.target.outputs.checkout_ref }}',
    });
    expect(workflow.jobs.alias.steps[0].with.ref).toBe('${{ needs.release.outputs.checkout_ref }}');
    const canonicalGuard = workflow.jobs.release.steps.find(sourceGuard) as Step;
    const aliasGuard = workflow.jobs.alias.steps.find(sourceGuard) as Step;
    const recoveryEnv = {
      REPO: '${{ github.repository }}',
      ALIAS_VERSION: '${{ inputs.alias_version }}',
      ALIAS_NAMES: '${{ inputs.alias_names }}',
    };
    expect(canonicalGuard.env).toEqual({
      RUN_SHA: '${{ github.sha }}',
      TAG_NAME: '${{ steps.target.outputs.tag }}',
      MODE: '${{ steps.target.outputs.mode }}',
      ...recoveryEnv,
    });
    expect(aliasGuard.env).toEqual({
      RUN_SHA: '${{ github.sha }}',
      TAG_NAME: 'v${{ inputs.alias_version }}',
      MODE: 'alias',
      ...recoveryEnv,
    });
    expect(aliasGuard.run).toBe(canonicalGuard.run);
    for (const job of Object.values(workflow.jobs) as any[]) {
      for (const env of [job.env ?? {}, ...job.steps.map((s: Step) => s.env ?? {})]) {
        expect(Object.keys(env).filter(k => k.startsWith('GITHUB_'))).toEqual([]);
      }
      for (const step of job.steps as Step[]) {
        if (step.run) {
          expect(step.run).not.toContain('${{');
          expect(step.run).not.toMatch(/(?:export\s+)?GITHUB_(?:SHA|REF)=/);
        }
      }
    }
    expect(resolver.env!.REF).toBe('${{ github.ref }}');
    expect(resolver.env!.INPUT_TAG).toBe('${{ inputs.tag }}');
    expect(resolver.env!.CREATED).toBeUndefined();
    expect(resolver.env!.CUT_TAG).toBeUndefined();
  });
}
