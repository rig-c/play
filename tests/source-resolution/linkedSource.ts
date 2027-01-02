import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { build as viteBuild, defaultClientConditions } from 'vite';
import { COMPOSED_EXPORTS, repoRoot, RESOLVE_ENTRIES, ROOT_EXPORTS, tscBin, type ResolvedEntry } from './constants.js';

export async function checkLinkedSourceMode(): Promise<void> {
  const linkedRoot = mkdtempSync(resolve(tmpdir(), 'play-linked-'));
  try {
    const linkedPlay = resolve(linkedRoot, 'play-checkout');
    const consumerDir = resolve(linkedRoot, 'consumer');
    mkdirSync(resolve(consumerDir, 'node_modules', '@rig-c'), { recursive: true });
    mkdirSync(linkedPlay, { recursive: true });

    cpSync(resolve(repoRoot, 'package.json'), resolve(linkedPlay, 'package.json'));
    cpSync(resolve(repoRoot, 'src'), resolve(linkedPlay, 'src'), { recursive: true });
    symlinkSync(resolve(repoRoot, 'node_modules'), resolve(linkedPlay, 'node_modules'), 'dir');
    symlinkSync(resolve(repoRoot, 'node_modules', '@types'), resolve(consumerDir, 'node_modules', '@types'), 'dir');
    symlinkSync(linkedPlay, resolve(consumerDir, 'node_modules', '@rig-c', 'play'), 'dir');
    writeFileSync(
      resolve(consumerDir, 'package.json'),
      `${JSON.stringify({ name: 'linked-consumer', private: true, type: 'module' }, null, 2)}\n`,
    );
    assert.equal(existsSync(resolve(linkedPlay, 'dist')), false);

    // Without @rig-c/source, default mode fails when dist/ is absent (never silently falls back to src/).
    const bunWithoutCondition = spawnSync('bun', ['-e', "await import('@rig-c/play')"], {
      cwd: consumerDir,
      encoding: 'utf8',
    });
    assert.notEqual(bunWithoutCondition.status, 0);

    // With @rig-c/source, Bun resolves both source entries without dist/.
    const bunLinked = spawnSync(
      'bun',
      ['--conditions=@rig-c/source', '-e', RESOLVE_ENTRIES],
      { cwd: consumerDir, encoding: 'utf8' },
    );
    assert.equal(bunLinked.status, 0, bunLinked.stderr);
    const [root, composed] = JSON.parse(bunLinked.stdout) as ResolvedEntry[];
    assert.match(root.resolved.replaceAll('\\', '/'), /\/play-checkout\/src\/index\.ts$/);
    assert.deepEqual(root.keys, ROOT_EXPORTS);
    assert.match(composed.resolved.replaceAll('\\', '/'), /\/play-checkout\/src\/composed-take\.ts$/);
    assert.deepEqual(composed.keys, COMPOSED_EXPORTS);

    // Synthetic source-edit observation in the temp copy (no dist/, no build, no pack, real src/ untouched).
    const tempIndex = resolve(linkedPlay, 'src', 'index.ts');
    const baseIndex = readFileSync(tempIndex, 'utf8');
    writeFileSync(
      tempIndex,
      `${baseIndex}\nexport const __SYNTHETIC_SOURCE_EDIT__ = 'observed-without-dist-build' as const;\n`,
    );
    assert.equal(existsSync(resolve(linkedPlay, 'dist')), false);

    const bunEdited = spawnSync(
      'bun',
      [
        '--conditions=@rig-c/source',
        '-e',
        "const { __SYNTHETIC_SOURCE_EDIT__ } = await import('@rig-c/play'); console.log(__SYNTHETIC_SOURCE_EDIT__);",
      ],
      { cwd: consumerDir, encoding: 'utf8' },
    );
    assert.equal(bunEdited.status, 0, bunEdited.stderr);
    assert.equal(bunEdited.stdout.trim(), 'observed-without-dist-build');

    writeFileSync(
      resolve(consumerDir, 'linked-entry.ts'),
      [
        "import { __SYNTHETIC_SOURCE_EDIT__, RigPlayer } from '@rig-c/play';",
        "import { mountComposedTake } from '@rig-c/play/composed-take';",
        "export const observed: 'observed-without-dist-build' = __SYNTHETIC_SOURCE_EDIT__;",
        'export const player = RigPlayer;',
        'export const mountTake = mountComposedTake;',
        '',
      ].join('\n'),
    );
    const linkedTsconfig = resolve(consumerDir, 'tsconfig.linked.json');
    writeFileSync(
      linkedTsconfig,
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          customConditions: ['@rig-c/source'],
          allowImportingTsExtensions: true,
          types: ['node'],
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        files: ['linked-entry.ts'],
      }),
    );
    const tscEdited = spawnSync('node', [tscBin, '--noEmit', '--listFiles', '-p', linkedTsconfig], {
      cwd: consumerDir,
      encoding: 'utf8',
    });
    assert.equal(tscEdited.status, 0, tscEdited.stdout + tscEdited.stderr);
    assert.match(tscEdited.stdout.replaceAll('\\', '/'), /\/play-checkout\/src\/index\.ts/);
    assert.match(tscEdited.stdout.replaceAll('\\', '/'), /\/play-checkout\/src\/composed-take\.ts/);
    assert.doesNotMatch(tscEdited.stdout.replaceAll('\\', '/'), /\/play-checkout\/dist\//);

    const viteOut = await viteBuild({
      root: consumerDir,
      configFile: false,
      logLevel: 'silent',
      resolve: { conditions: ['@rig-c/source', ...defaultClientConditions] },
      build: {
        write: false,
        minify: false,
        lib: {
          entry: resolve(consumerDir, 'linked-entry.ts'),
          formats: ['es'],
          fileName: () => 'bundle.js',
        },
      },
    });
    const chunks = Array.isArray(viteOut) ? viteOut : [viteOut];
    const bundleCode = chunks
      .flatMap((r) => ('output' in r ? r.output : []))
      .map((o) => ('code' in o ? o.code : ''))
      .join('\n');
    assert.match(bundleCode, /observed-without-dist-build/);
    assert.match(bundleCode, /class RigPlayer/);

    // TypeScript refuses a linked checkout with neither source nor dist.
    rmSync(tempIndex);
    const tscLinkedMissing = spawnSync('node', [tscBin, '--noEmit', '-p', linkedTsconfig], {
      cwd: consumerDir,
      encoding: 'utf8',
    });
    assert.notEqual(tscLinkedMissing.status, 0);
    assert.match(tscLinkedMissing.stdout + tscLinkedMissing.stderr, /Cannot find module '@rig-c\/play'/);
  } finally {
    rmSync(linkedRoot, { recursive: true, force: true });
  }
}
