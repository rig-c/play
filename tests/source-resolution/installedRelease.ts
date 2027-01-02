import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build as viteBuild, defaultClientConditions } from 'vite';
import {
  COMPOSED_EXPORTS,
  INSTALLED_EXPORTS,
  RESOLVE_ENTRIES,
  ROOT_EXPORTS,
  tscBin,
  type ResolvedEntry,
} from './constants.js';
import { ensureSandbox } from './sandbox.js';

export async function checkInstalledReleaseResolution(): Promise<void> {
  const sandbox = ensureSandbox();
  const pkg = resolve(sandbox, 'node_modules/@rig-c/play');
  const manifest = JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.exports, INSTALLED_EXPORTS);
  assert.equal(existsSync(resolve(pkg, 'src')), false);
  const entry = resolve(sandbox, 'consumer.ts');
  writeFileSync(entry,
    [
      "import { RigPlayer, type ModelAssets } from '@rig-c/play';",
      "import { mountComposedTake } from '@rig-c/play/composed-take';",
      'export function check(root: HTMLElement, assets: ModelAssets): RigPlayer { return new RigPlayer(root, assets); }',
      'export const mountTake = mountComposedTake;',
      '',
    ].join('\n'),
  );

  for (const source of [false, true]) {
    const flags = source ? ['--conditions=@rig-c/source'] : [];
    for (const [runtime, args] of [['node', ['--input-type=module']], ['bun', []]] as const) {
      const result = spawnSync(runtime, [...flags, ...args, '-e', RESOLVE_ENTRIES], { cwd: sandbox, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const [root, composed] = JSON.parse(result.stdout) as ResolvedEntry[];
      assert.match(root.resolved.replaceAll('\\', '/'), /\/node_modules\/@rig-c\/play\/dist\/index\.js$/);
      assert.deepEqual(root.keys, ROOT_EXPORTS);
      assert.match(composed.resolved.replaceAll('\\', '/'), /\/node_modules\/@rig-c\/play\/dist\/composed-take\.js$/);
      assert.deepEqual(composed.keys, COMPOSED_EXPORTS);
    }

    for (const [moduleResolution, module] of [['bundler', 'ESNext'], ['nodenext', 'NodeNext']] as const) {
      const cfg = resolve(sandbox, 'tsconfig.json');
      writeFileSync(cfg, JSON.stringify({
        compilerOptions: {
          target: 'ES2022', module, moduleResolution, lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          strict: true, noEmit: true, customConditions: source ? ['@rig-c/source'] : [],
        },
        files: ['consumer.ts'],
      }));
      const result = spawnSync('node', [tscBin, '--listFiles', '--traceResolution', '-p', cfg], {
        cwd: sandbox, encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /Module name '@rig-c\/play' was successfully resolved to '.*\/dist\/index\.d\.ts'/);
      assert.match(result.stdout, /Module name '@rig-c\/play\/composed-take' was successfully resolved to '.*\/dist\/composed-take\.d\.ts'/);
      assert.doesNotMatch(result.stdout, /Failed to resolve under condition '@rig-c\/source'/);
    }

    const vite = await viteBuild({
      root: sandbox, configFile: false, logLevel: 'silent',
      resolve: { conditions: source ? ['@rig-c/source', ...defaultClientConditions] : [...defaultClientConditions] },
      build: { write: false, lib: { entry, formats: ['es'], fileName: 'out' } },
    });
    const outputs = Array.isArray(vite) ? vite : [vite];
    const modules = outputs.flatMap(result => 'output' in result
      ? result.output.flatMap(chunk => chunk.type === 'chunk' ? Object.keys(chunk.modules) : []) : []);
    for (const file of ['_play-runtime.js', 'composed-take.js']) {
      assert(modules.some(id => id.endsWith(`/node_modules/@rig-c/play/dist/${file}`)), file);
    }
  }

  // Plant a dangling source condition on each installed entry in turn.
  const manifestPath = resolve(pkg, 'package.json');
  const original = readFileSync(manifestPath, 'utf8');
  try {
    for (const [subpath, source] of [['.', './src/index.ts'], ['./composed-take', './src/composed-take.ts']]) {
      writeFileSync(manifestPath, JSON.stringify({
        ...manifest,
        exports: { ...manifest.exports, [subpath]: { '@rig-c/source': source, ...manifest.exports[subpath] } },
      }));
      const missing = spawnSync('node', ['--conditions=@rig-c/source', '--input-type=module', '-e', RESOLVE_ENTRIES], {
        cwd: sandbox, encoding: 'utf8',
      });
      assert.notEqual(missing.status, 0);
      assert.match(missing.stderr, /ERR_MODULE_NOT_FOUND/);
      assert(missing.stderr.includes(source.slice(2)));
    }
  } finally {
    writeFileSync(manifestPath, original);
  }
}
