import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { CONSUMER_SOURCE, writeConsumer } from './package/consumer.js';
import { checkCoreImports, checkManifest, checkOracleImports, checkOracleRefusals } from './package/dependencies.js';
import { checkLibraryFiles, checkRuntimeNames, checkSharedRuntime } from './package/distribution.js';
import { node, nodeAsync } from './package/node.js';
import { checkAliasTarball, checkIncompleteRelease, checkReleaseTarball } from './package/tarballs.js';

/**
 * What npm ships, checked the way a consumer meets it — node-side, no browser.
 *
 * The package is DOM-only at *run* time, but an *import* must succeed outside
 * a browser: anything that leaves @rig-c/play external and hands it to Node (a
 * server-side render pass importing a module that imports it, a test runner in
 * a node environment, a plain script) resolves it with Node's ESM resolver,
 * which — unlike every bundler — requires an explicit file extension on a
 * relative specifier. That is issue #16: `dist/*.js` carried extensionless
 * specifiers and an `import()` of the package by name died with ERR_MODULE_NOT_FOUND, while
 * the demo, the harness and every browser build resolved it fine.
 *
 * ⚠️ This spec must NEVER build into the repository's own `dist/`. During a
 * Playwright run `vite preview` is serving the demo out of `dist/`, and
 * `build:lib` starts with `rm -rf dist` — a lib build here would pull the
 * ground out from under every other spec in the same run. So the library is
 * built to a temp directory instead, and assembled there into a throwaway
 * installed-package layout (`node_modules/@rig-c/play`, alone), which is
 * also the only way to exercise the `exports` map: resolution by *package
 * name* is the thing under test, and a relative import of `../dist/index.js`
 * would not touch `exports` at all.
 *
 * ## Self-contained, by construction and by test
 *
 * The package poses through `@rig-c/core`, whose entry is TypeScript source — a
 * devDependency that no consumer has installed and no node would load from
 * `node_modules` if they had. So the build (`scripts/build-lib.mjs`) bundles
 * the shared runtime into `_play-runtime.js`. The sandbox installs the built
 * package and **nothing else**: no rig-c, no peer. Every assertion that
 * imports or typechecks the package by name is therefore also the assertion
 * that it needs nothing beside it.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tscBin = resolve(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');

/** The throwaway consumer directory; `node_modules/@rig-c/play` lives under it. */
let sandbox = '';
/** The built package's `dist` inside that sandbox. */
let pkgDist = '';

/** Writes a probe module into the sandbox and runs it there. */
function probe(name: string, source: string) {
  const file = resolve(sandbox, name);
  writeFileSync(file, source);
  return node([file], sandbox);
}

test.beforeAll(() => {
  sandbox = mkdtempSync(resolve(tmpdir(), 'play-pkg-'));
  const pkgRoot = resolve(sandbox, 'node_modules', '@rig-c', 'play');
  pkgDist = resolve(pkgRoot, 'dist');
  mkdirSync(pkgRoot, { recursive: true });

  // One build, shared by every assertion in this file — the same script
  // `bun run build:lib` runs, into the sandbox instead of `dist/`.
  const built = node([resolve(repoRoot, 'scripts', 'build-lib.mjs'), pkgDist], repoRoot);
  expect(built.status, `scripts/build-lib.mjs failed:\n${built.stdout}${built.stderr}`).toBe(0);

  // The repository's real manifest, so the `exports` map under test is the
  // shipped one rather than a copy that can drift from it.
  cpSync(resolve(repoRoot, 'package.json'), resolve(pkgRoot, 'package.json'));

  // Makes the sandbox an ESM package of its own, so nothing above the temp
  // directory can decide how these probes are parsed.
  writeFileSync(
    resolve(sandbox, 'package.json'),
    `${JSON.stringify({ name: 'play-consumer', private: true, type: 'module' }, null, 2)}\n`,
  );

  // Nothing but the package is installed: the claim every import below rests on.
  expect(readdirSync(resolve(sandbox, 'node_modules'))).toEqual(['@rig-c']);
  expect(readdirSync(resolve(sandbox, 'node_modules', '@rig-c'))).toEqual(['play']);
});

test.afterAll(() => {
  if (sandbox) rmSync(sandbox, { recursive: true, force: true });
});

test('the package entry resolves by name in node and exposes its public API', () => {
  const run = probe(
    'probe-index.mjs',
    "const m = await import('@rig-c/play');\nfor (const name of ['setPhysicsParameters', 'readPhysicsParameters', 'clearPhysicsParameters', 'physicsMoved']) { if (typeof m.RigPlayer.prototype[name] !== 'function') throw new Error(name); }\nconsole.log(JSON.stringify(Object.keys(m).sort()));\n",
  );
  expect(run.status, `import('@rig-c/play') failed:\n${run.stderr}`).toBe(0);
  // Exhaustive on purpose: what the root entry exports is the package's API.
  expect(JSON.parse(run.stdout)).toEqual([
    'CanvasRenderer',
    'DomRenderer',
    'RigPlayer',
    'createAtlasRegions',
    'discoverTurnDials',
    'loadModel',
    'normalizedDial',
    'readSetupMesh',
    'revokeRegions',
    'unpackRegions',
  ]);
});

test('the composed take entry resolves by name in node and exposes its runtime exports', () => {
  const run = probe(
    'probe-composed-take.mjs',
    "const m = await import('@rig-c/play/composed-take');\nconsole.log(JSON.stringify(Object.keys(m).sort()));\n",
  );
  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout)).toEqual([
    'ComposedTakeError', 'SCENE_CAMERA_REPORT_MAX_BYTES', 'bindSceneCamera', 'mountComposedTake',
    'renderSceneCameraFrame', 'sceneCameraProjection',
  ]);
});

test('the binary subpath is gone: the package reads compiled models, not Spine exports', () => {
  const run = probe(
    'probe-binary.mjs',
    "try {\n  await import('@rig-c/play/binary');\n  console.log(JSON.stringify({ code: 'RESOLVED' }));\n} catch (error) {\n  console.log(JSON.stringify({ code: error.code }));\n}\n",
  );
  expect(run.status, `probe crashed:\n${run.stderr}`).toBe(0);
  expect(JSON.parse(run.stdout).code).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
});

test('the exports map refuses deep imports, including the shared runtime', () => {
  const run = probe(
    'probe-subpath.mjs',
    [
      "for (const file of ['index.js', 'composed-take.js', '_play-runtime.js']) {",
      "  const code = await import('@rig-c/play/dist/' + file).then(() => 'RESOLVED', error => error.code);",
      '  console.log(code);',
      '}',
    ].join('\n'),
  );
  expect(run.status, `probe crashed:\n${run.stderr}`).toBe(0);
  expect(run.stdout.trim().split(/\r?\n/)).toEqual(Array(3).fill('ERR_PACKAGE_PATH_NOT_EXPORTED'));
});

test('the library build emits those modules and nothing else', () => {
  checkLibraryFiles(repoRoot, pkgDist);
});

test('nothing the package ships names a Spine runtime', () => {
  checkRuntimeNames(pkgDist);
});

test('the manifest keeps Spine dev-only, declares no peer, and pins @rig-c/core, @rig-c/parts and the oracle exactly', () => {
  checkManifest(repoRoot);
});

test('source, test, script and bench files use @rig-c/core and never legacy rig-c paths', () => {
  checkCoreImports(repoRoot);
});

test('the oracle exception refuses runtime promotion, extra runtimes and mismatched pins', () => {
  checkOracleRefusals(repoRoot);
});

test('library source keeps the official oracle outside the shipped import graph', () => {
  checkOracleImports(repoRoot);
});

test('the real tarball includes every library output and shipped reference doc, excludes planted dev assets, and has no dead relative links', () => {
  checkReleaseTarball(repoRoot, sandbox, pkgDist);
});

test('release packing refuses a missing shared runtime or composed entry before creating a tarball', () => {
  checkIncompleteRelease(repoRoot, sandbox, pkgDist);
});

/**
 * The registry names the package shipped under before, kept as aliases (#65,
 * #98): every version of `@rig-c/play` is published again as `rig-play` and as
 * `spine-html`, and each must carry the same files, byte for byte, but for the
 * `name` line of `package.json`. `scripts/alias-tarball.mjs` makes those
 * tarballs and holds each to the package's before `release.yml` publishes it;
 * this runs the script over the temp build for each alias, then reads the
 * tarballs itself rather than taking the script's word, and plants a
 * difference the script has to name.
 */
const ALIASES = ['rig-play', 'spine-html'];
for (const ALIAS of ALIASES) test(`the ${ALIAS} tarball is the package tarball under that earlier name, and nothing else`, () => {
  checkAliasTarball(repoRoot, sandbox, pkgDist, ALIAS);
});

test('both public entries share one self-contained runtime', () => {
  checkSharedRuntime(pkgDist);
});

test('the emitted types resolve under bundler', async () => {
  const result = await nodeAsync(
    [tscBin, '--noEmit', '-p', writeConsumer(sandbox, 'consumer', CONSUMER_SOURCE, 'bundler')],
    sandbox,
  );
  expect(result.status, `tsc under moduleResolution=bundler failed:\n${result.output}`).toBe(0);
});

test('the emitted types resolve under nodenext', async () => {
  // The .js in the source specifiers has to survive into the .d.ts too: a
  // node16/nodenext consumer resolves `./DomTexture.js` to `./DomTexture.d.ts`
  // and rejects the extensionless form with TS2835.
  const result = await nodeAsync(
    [tscBin, '--noEmit', '-p', writeConsumer(sandbox, 'consumer', CONSUMER_SOURCE, 'nodenext')],
    sandbox,
  );
  expect(result.status, `tsc under moduleResolution=nodenext failed:\n${result.output}`).toBe(0);
});
