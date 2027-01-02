import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type Step = {
  name?: string;
  id?: string;
  uses?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};

export type RecordedResponse = {
  argv: string[];
  recordedAt: string;
  exit: number;
  stdout: string;
  stderr: string;
  httpStatus: number;
  stdoutSha256: string;
  stderrSha256: string;
  rawResponseSha256: string;
};

export type CommitRecording = {
  name: string;
  repo: string;
  tag: string;
  commitSha: string;
  ref: { argv: string[]; stdout: string; stderr: string; exit: number };
  responses: RecordedResponse[];
};

export type Scenario = {
  event?: string;
  tag?: string;
  aliasVersion?: string;
  aliasNames?: string;
  ref?: string;
  served?: string[];
  registryError?: string;
  registryMalformed?: boolean;
  packageVersion?: string;
  packageName?: string;
  buildFails?: boolean;
  packFails?: boolean;
  shallow?: string;
  gitQueryFails?: boolean;
  gitFetchFails?: boolean;
  ancestryStatus?: number;
  runSha?: string;
  headSha?: string;
  headQueryFails?: boolean;
  resolvedSha?: string;
  commitLookupFails?: boolean;
  recording?: string;
  movedTagSha?: string;
  confirmationUnavailable?: boolean;
};

export const root = resolve(import.meta.dir, '../..');
export const source = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
export const workflow = Bun.YAML.parse(source) as any;
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const tagSha = '1111111111111111111111111111111111111111';
export const otherSha = '2222222222222222222222222222222222222222';
export const commitRequest = ['api', 'repos/rig-c/play/commits/refs%2Ftags%2Fv1.12.0', '--jq', '.sha'];
export const recordingsPath = join(root, 'scripts/fixtures/release-commit-responses.json');
export const recordings = JSON.parse(readFileSync(recordingsPath, 'utf8')).cases as CommitRecording[];
export const canonicalRecovery = 'gh workflow run release.yml --repo rig-c/play --ref v1.12.0 -f tag=v1.12.0';
export const aliasRecovery = (names: string) =>
  'gh workflow run release.yml --repo rig-c/play --ref v1.12.0 -f alias_version=1.12.0 -f alias_names=' +
  names.replaceAll(' ', '\\ ');
export const sourceGuard = (s: Step) => s.name === 'Verify the dispatched source commit';
export const resolver = workflow.jobs.release.steps.find((s: Step) => s.id === 'target') as Step;
export const publicationSteps = workflow.jobs.release.steps.filter(
  (s: Step) =>
    !sourceGuard(s) &&
    s.id !== 'release' &&
    s.id !== 'target' &&
    s.name !== 'Verify the retry tag matches the package' &&
    s.name !== 'Verify the retry tag is on main',
);
