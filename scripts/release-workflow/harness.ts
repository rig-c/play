import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordings, recordingsPath, root, source, tagSha, workflow, type Scenario, type Step } from './context.ts';
import { mock } from './mock-cli.ts';

export function createHarness() {
  const sharedEnvDir = mkdtempSync(join(tmpdir(), 'play-release-env-'));
  const bashEnvFile = join(sharedEnvDir, 'mock-env.sh');
  writeFileSync(
    bashEnvFile,
    ['npm', 'gh', 'node', 'bun', 'bunx', 'git']
      .map(cli => `${cli}() { "${process.execPath}" -e "$MOCK_SOURCE" ${cli} "$@"; }`)
      .join('\n') + '\nexport -f npm gh node bun bunx git\n',
  );
  const recoveryEnvFile = join(sharedEnvDir, 'recovery-env.sh');
  writeFileSync(
    recoveryEnvFile,
    `gh() { "${process.execPath}" -e 'console.log(JSON.stringify(process.argv.slice(2)))' gh "$@"; }\nexport -f gh\n`,
  );

  const cleanup = () => {
    rmSync(sharedEnvDir, { recursive: true, force: true });
  };

  function exercise(config: Scenario = {}, workflowFile?: string) {
    const input = workflowFile ? readFileSync(workflowFile, 'utf8') : source;
    const definition = workflowFile ? (Bun.YAML.parse(input) as any) : workflow;
    const recording = config.recording ? recordings.find(r => r.name === config.recording)! : undefined;
    const releaseTag = recording?.tag ?? 'v1.12.0';
    const resolvedSha = recording?.commitSha ?? tagSha;
    const dir = mkdtempSync(join(tmpdir(), 'play-release-mock-'));
    try {
      const home = join(dir, 'home');
      mkdirSync(home);
      const log = join(dir, 'calls.jsonl');
      writeFileSync(log, '');
      const state = join(dir, 'state.json');
      writeFileSync(state, JSON.stringify({ served: config.served ?? [] }));
      const cfg = join(dir, 'config.json');
      writeFileSync(cfg, JSON.stringify(config));
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      manifest.version = config.packageVersion ?? releaseTag.slice(1);
      manifest.name = config.packageName ?? '@rig-c/play';
      writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
      const outputs: Record<string, string> = {};
      const values: Record<string, string> = {
        'github.event_name': config.event ?? 'workflow_dispatch',
        'github.ref': config.ref ?? 'refs/tags/' + releaseTag,
        'github.sha': config.runSha ?? resolvedSha,
        'github.repository': recording?.repo ?? 'rig-c/play',
        'github.token': 'mock-token',
        'inputs.tag': config.tag ?? releaseTag,
        'inputs.alias_version': config.aliasVersion ?? '',
        'inputs.alias_names': config.aliasNames ?? 'rig-play spine-html',
      };
      const expand = (text: string) =>
        text.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, key) => {
          if (!(key in values)) throw Error('unhandled expression: ' + key);
          return values[key];
        });
      const condition = (expression?: string) => {
        if (!expression) return true;
        const match = /^\$\{\{ (.*?) == '(.*?)' \}\}$/.exec(expression);
        if (!match) throw Error('unhandled condition: ' + expression);
        return values[match[1]] === match[2];
      };
      const actions: { uses: string; ref?: string }[] = [];
      const timeline: string[] = [];
      const outputWrites: { step: string; status: number; text: string }[] = [];
      const ran: string[] = [];
      let status = 0;
      let output = '';
      const execute = (step: Step, jobEnv: Record<string, string> = {}) => {
        if (!condition(step.if)) return;
        timeline.push(step.uses ?? step.name ?? step.id ?? 'run');
        if (step.uses) {
          actions.push({ uses: step.uses, ...(step.with?.ref ? { ref: expand(step.with.ref) } : {}) });
          if (step.uses === 'actions/checkout@v4') {
            const current = JSON.parse(readFileSync(state, 'utf8'));
            current.checkedOutRef = expand(step.with!.ref);
            // Simulate a tag moving after resolution. Immutable SHA checkout is
            // unaffected; a regression to a mutable ref receives the moved SHA.
            current.checkoutSha =
              config.headSha ??
              (/^[0-9a-f]{40}$/.test(current.checkedOutRef)
                ? current.checkedOutRef
                : config.movedTagSha ?? config.resolvedSha ?? resolvedSha);
            writeFileSync(state, JSON.stringify(current));
          }
          return;
        }
        if (!step.run) throw Error('missing run');
        ran.push(step.name ?? step.id ?? 'run');
        const outFile = join(dir, 'outputs');
        writeFileSync(outFile, '');
        const env: Record<string, string> = {
          PATH: '/usr/bin:/bin',
          BASH_ENV: bashEnvFile,
          HOME: home,
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: outFile,
          MOCK_SOURCE: mock,
          MOCK_CONFIG: cfg,
          MOCK_STATE: state,
          MOCK_LOG: log,
          MOCK_REAL_NODE: process.execPath,
          MOCK_RECORDINGS: recordingsPath,
        };
        for (const [key, value] of Object.entries({ ...jobEnv, ...step.env })) env[key] = expand(value);
        const result = spawnSync('/bin/bash', ['-e', '-o', 'pipefail', '-c', step.run], {
          cwd: dir,
          env,
          encoding: 'utf8',
          timeout: 10000,
        });
        if (result.error) throw result.error;
        status = result.status ?? 1;
        output += result.stdout + result.stderr;
        outputWrites.push({ step: step.id ?? step.name ?? 'run', status, text: readFileSync(outFile, 'utf8') });
        if (status === 0 && step.id) {
          for (const line of readFileSync(outFile, 'utf8').trim().split('\n').filter(Boolean)) {
            const index = line.indexOf('=');
            const key = line.slice(0, index);
            const value = line.slice(index + 1);
            outputs[key] = value;
            values[`steps.${step.id}.outputs.${key}`] = value;
          }
        }
      };
      for (const step of definition.jobs.release.steps as Step[]) {
        execute(step);
        if (status) break;
      }
      for (const [key, value] of Object.entries(definition.jobs.release.outputs) as [string, string][]) {
        const expression = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(value)![1];
        values[`needs.release.outputs.${key}`] = values[expression] ?? '';
      }
      const aliasRan = status === 0 && condition(definition.jobs.alias.if);
      if (aliasRan) {
        for (const step of definition.jobs.alias.steps as Step[]) {
          execute(step, definition.jobs.alias.env);
          if (status) break;
        }
      }
      const result = {
        status,
        output,
        outputs,
        actions,
        ran,
        aliasRan,
        timeline,
        outputWrites,
        workflowSha256: createHash('sha256').update(input).digest('hex'),
        state: JSON.parse(readFileSync(state, 'utf8')),
        calls: readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line)),
      };
      // Optional private raw evidence; no path is baked into the public tree.
      if (process.env.RELEASE_WORKFLOW_MOCK_LOG) {
        appendFileSync(process.env.RELEASE_WORKFLOW_MOCK_LOG, JSON.stringify({ config, ...result }) + '\n');
      }
      return result;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const published = (r: ReturnType<typeof exercise>) =>
    r.calls.filter(c => c.command === 'published').map(c => c.args[0]);
  const confirmationArgs = (r: ReturnType<typeof exercise>) =>
    r.calls
      .filter(c => c.command === 'node' && c.args[0] === 'scripts/confirm-registry.mjs')
      .map(c => c.args.slice(1));

  function noInstallOrPublish(r: ReturnType<typeof exercise>) {
    expect(
      r.calls.filter(c => (c.command === 'npm' && ['install', 'publish', 'run'].includes(c.args[0])) || c.command === 'bun'),
    ).toEqual([]);
  }

  function refused(config: Scenario, code: string) {
    const r = exercise(config);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain(code);
    expect(published(r)).toEqual([]);
    expect(r.aliasRan).toBe(false);
    noInstallOrPublish(r);
    return r;
  }

  function unresolvedBeforeCheckout(config: Scenario, code: string) {
    const r = refused(config, code);
    expect(r.outputs).toEqual({});
    // Inspect even the failed step's raw output file: ignored failed-step
    // outputs must not conceal an early publish=true or an unsafe checkout ref.
    expect(r.outputWrites.find(w => w.step === 'target')?.text).toBe('');
    expect(
      r.actions.some(
        a =>
          a.uses === 'actions/checkout@v4' ||
          a.uses === 'actions/setup-node@v4' ||
          a.uses === 'oven-sh/setup-bun@v2',
      ),
    ).toBe(false);
    expect(r.calls.some(c => c.command === 'git')).toBe(false);
    return r;
  }

  // Parse a printed recovery hint by running it against an isolated gh recorder.
  // This never dispatches a workflow; every argument is returned as JSON.
  function recoveryArgs(command: string) {
    const dir = mkdtempSync(join(tmpdir(), 'play-recovery-mock-'));
    try {
      const result = spawnSync('/bin/bash', ['-e', '-c', command], {
        cwd: dir,
        env: { PATH: '/usr/bin:/bin', BASH_ENV: recoveryEnvFile },
        encoding: 'utf8',
        timeout: 10000,
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect(existsSync(join(dir, 'injected'))).toBe(false);
      return JSON.parse(result.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  return {
    cleanup,
    exercise,
    published,
    confirmationArgs,
    noInstallOrPublish,
    refused,
    unresolvedBeforeCheckout,
    recoveryArgs,
  };
}

export type ReleaseWorkflowHarness = ReturnType<typeof createHarness>;
