import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { expect } from '@playwright/test';
import { PACKED_EXPORTS } from './dependencies.js';
import { deadShippedDocLinks, relativeLinksInText, trackedFiles } from './docLinks.js';
import { node } from './node.js';

const SHIPPED_DOCS = ['docs/MIGRATION.md', 'docs/REFERENCE.md', 'docs/STABILITY.md'];
const NPM_ALWAYS_SHIPS = ['LICENSE', 'README.md', 'package.json'];

/** What `tar -xzf` puts in `into`, as sorted relative file paths. */
function unpack(tgz: string, into: string): string[] {
  mkdirSync(into, { recursive: true });
  const r = spawnSync('tar', ['-xzf', tgz, '-C', into], { encoding: 'utf8' });
  expect(r.status, `tar -xzf ${tgz}: ${r.stderr}`).toBe(0);
  return readdirSync(into, { recursive: true })
    .map((entry) => String(entry).split(sep).join('/'))
    .filter((path) => !statSync(resolve(into, path)).isDirectory())
    .sort();
}

export function checkReleaseTarball(repoRoot: string, sandbox: string, pkgDist: string): void {
  const source = resolve(sandbox, 'contaminated-package');
  mkdirSync(source, { recursive: true });
  cpSync(pkgDist, resolve(source, 'dist'), { recursive: true });
  cpSync(resolve(repoRoot, 'skills'), resolve(source, 'skills'), { recursive: true });
  for (const file of [...NPM_ALWAYS_SHIPS, 'NOTICE.md', ...SHIPPED_DOCS]) {
    const dest = resolve(source, file);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(resolve(repoRoot, file), dest);
  }
  // A clean build alone cannot hold the npm allowlist: the checkout can have
  // a Vite demo build, whose official oracle bundle must never be published.
  // Plant both bundled JS and declarations outside the library's exact set,
  // plus repository-only docs that must stay out of the tarball.
  for (const [file, content] of [
    ['dist/assets/official-runtime.js', "export class SkeletonJson {} // dev oracle sentinel\n"],
    ['dist/officialOracle.d.ts', "export { SkeletonJson } from '@esotericsoftware/spine-webgl';\n"],
    ['dist/main.d.ts', 'export declare const demo: true;\n'],
    ['dist/oracle.html', '<script src="assets/official-runtime.js"></script>\n'],
    ['dist/rigs/fixture/skeleton.json', '{"skeleton":{"spine":"4.3.13"}}\n'],
    ['docs/TESTING.md', '# Testing\n'],
    ['docs/BENCHMARK.md', '# Benchmark\n'],
    ['RELEASING.md', '# Releasing\n'],
  ]) {
    const path = resolve(source, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const destination = resolve(sandbox, 'contaminated-tarball');
  const packed = node([resolve(repoRoot, 'scripts/pack-release.mjs'), destination, source], sandbox);
  expect(packed.status, `${packed.stdout}${packed.stderr}`).toBe(0);
  const libraryFiles = readdirSync(pkgDist).map(String).sort();
  const expected = [
    ...NPM_ALWAYS_SHIPS,
    'NOTICE.md',
    ...SHIPPED_DOCS,
    'skills/rig-play/SKILL.md',
    ...libraryFiles.map((file) => `dist/${file}`),
  ].sort();
  const extracted = resolve(sandbox, 'contaminated-read');
  const actual = unpack(packed.stdout.trim(), extracted);
  expect(actual).toEqual(expected.map((file) => `package/${file}`));

  // Relative link control across every packed markdown document (PKG02 / PKG03).
  // README.md is rendered against the repository on the package page, so its
  // relative links are checked against tracked repository files; every other
  // shipped doc is read from an installed copy and must target a packed file
  // or use an absolute URL.
  const packedSet = new Set(actual.map((file) => file.replace(/^package\//u, '')));
  const trackedSet = new Set(trackedFiles(repoRoot));
  const shipsInTarball = (path: string) =>
    packedSet.has(path) || [...packedSet].some((file) => file.startsWith(`${path}/`));
  const inRepository = (path: string) =>
    trackedSet.has(path) || [...trackedSet].some((file) => file.startsWith(`${path}/`));

  const packedDocs = [...packedSet].filter((file) => file.endsWith('.md')).sort();
  expect(packedDocs).toEqual(['NOTICE.md', 'README.md', ...SHIPPED_DOCS, 'skills/rig-play/SKILL.md'].sort());
  const links = packedDocs.flatMap((doc) =>
    relativeLinksInText(repoRoot, doc, readFileSync(resolve(extracted, 'package', doc), 'utf8')),
  );
  expect(links.length).toBeGreaterThan(0);
  expect(links.some((link) => link.doc === 'README.md' && !shipsInTarball(link.resolved ?? ''))).toBe(true);
  expect(links.some((link) => link.doc !== 'README.md' && shipsInTarball(link.resolved ?? ''))).toBe(true);
  const dead = deadShippedDocLinks(links, shipsInTarball, inRepository);
  expect(
    dead.map((link) => `${link.doc}:${link.line} ${link.target} -> ${String(link.resolved)}`),
  ).toEqual([]);

  // Planted red controls for each rule:
  // 1. README.md relative link to an unshipped but tracked file passes; an untracked path or escape turns red.
  // 2. Any other shipped doc relative link to a tracked-but-unshipped file or escape turns red.
  const plantedLinks = [
    ...relativeLinksInText(
      repoRoot,
      'README.md',
      '[shipped](docs/REFERENCE.md) [tracked-only](docs/BENCHMARK.md#measured) [untracked](docs/NO_SUCH_DOC.md) [escape](../outside.md)',
    ),
    ...relativeLinksInText(
      repoRoot,
      'docs/REFERENCE.md',
      '[shipped](STABILITY.md#turn-dials) [unshipped](TESTING.md) [sample](../samples/composed-take.ts) [escape](../../outside.md)',
    ),
  ];
  expect(
    deadShippedDocLinks(plantedLinks, shipsInTarball, inRepository).map(
      (link) => `${link.doc} -> ${link.target} (${String(link.resolved)})`,
    ),
  ).toEqual([
    'README.md -> docs/NO_SUCH_DOC.md (docs/NO_SUCH_DOC.md)',
    'README.md -> ../outside.md (null)',
    'docs/REFERENCE.md -> TESTING.md (docs/TESTING.md)',
    'docs/REFERENCE.md -> ../samples/composed-take.ts (samples/composed-take.ts)',
    'docs/REFERENCE.md -> ../../outside.md (null)',
  ]);

  const checkoutManifest = JSON.parse(readFileSync(resolve(source, 'package.json'), 'utf8'));
  const releaseManifest = JSON.parse(readFileSync(resolve(extracted, 'package/package.json'), 'utf8'));
  expect(checkoutManifest.exports['.']['@rig-c/source']).toBe('./src/index.ts');
  expect(checkoutManifest.exports['./composed-take']['@rig-c/source']).toBe('./src/composed-take.ts');
  expect(releaseManifest.exports).toEqual(PACKED_EXPORTS);
  for (const file of libraryFiles) {
    expect(readFileSync(resolve(extracted, 'package/dist', file)).equals(readFileSync(resolve(pkgDist, file))), file).toBe(true);
  }
}

export function checkIncompleteRelease(repoRoot: string, sandbox: string, pkgDist: string): void {
  const source = resolve(sandbox, 'incomplete-release');
  const destination = resolve(sandbox, 'incomplete-release-output');
  mkdirSync(source);
  cpSync(pkgDist, resolve(source, 'dist'), { recursive: true });
  cpSync(resolve(repoRoot, 'package.json'), resolve(source, 'package.json'));
  for (const [file, error] of [
    ['_play-runtime.js', 'Missing release file dist/_play-runtime.js'],
    ['composed-take.js', 'Missing release entry ./dist/composed-take.js'],
    ['composed-take.d.ts', 'Missing release entry ./dist/composed-take.d.ts'],
  ]) {
    const missing = resolve(source, 'dist', file);
    const bytes = readFileSync(missing);
    rmSync(missing);
    try {
      const run = node([resolve(repoRoot, 'scripts/pack-release.mjs'), destination, source], sandbox);
      expect(run.status, file).toBe(1);
      expect(run.stderr, file).toContain(error);
      expect(existsSync(destination), file).toBe(false);
    } finally {
      writeFileSync(missing, bytes);
    }
  }
}

export function checkAliasTarball(repoRoot: string, sandbox: string, pkgDist: string, ALIAS: string): void {
  const aliasScript = resolve(repoRoot, 'scripts', 'alias-tarball.mjs');
  // The package directory npm would pack, from the temp build: the real
  // manifest and the files its `files` list and npm's own rules take.
  const src = resolve(sandbox, `alias-src-${ALIAS}`);
  mkdirSync(src, { recursive: true });
  cpSync(pkgDist, resolve(src, 'dist'), { recursive: true });
  cpSync(resolve(repoRoot, 'skills'), resolve(src, 'skills'), { recursive: true });
  for (const file of [...NPM_ALWAYS_SHIPS, 'NOTICE.md', ...SHIPPED_DOCS]) {
    const dest = resolve(src, file);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(resolve(repoRoot, file), dest);
  }
  const primaryDir = resolve(sandbox, `alias-primary-${ALIAS}`);
  const packed = node([resolve(repoRoot, 'scripts/pack-release.mjs'), primaryDir, src], sandbox);
  expect(packed.status, `release pack failed:\n${packed.stdout}${packed.stderr}`).toBe(0);
  const primary = packed.stdout.trim();

  const made = node([aliasScript, 'pack', '--alias', ALIAS, '--tarball', primary, '--out', resolve(sandbox, `alias-out-${ALIAS}`)], sandbox);
  expect(made.status, `alias-tarball pack failed:\n${made.stdout}${made.stderr}`).toBe(0);
  expect(made.stderr).toContain(`PASS  ALIAS_SAME_CONTENT: ${ALIAS} carries the`);
  const aliasTgz = made.stdout.trim().split('\n').pop() as string;
  expect(existsSync(aliasTgz), aliasTgz).toBe(true);

  // Read independently of the script: the same paths, every file the same
  // bytes, and in the manifest exactly one line apart — the name.
  const a = resolve(sandbox, `alias-read-${ALIAS}`, 'package');
  const b = resolve(sandbox, `alias-read-${ALIAS}`, 'alias');
  const left = unpack(primary, a);
  const right = unpack(aliasTgz, b);
  expect(right).toEqual(left);
  expect(left).toContain('package/NOTICE.md');
  expect(left).toContain('package/dist/index.js');
  for (const path of left) {
    if (path === 'package/package.json') continue;
    expect(readFileSync(resolve(b, path)).equals(readFileSync(resolve(a, path))), path).toBe(true);
  }
  const mine = readFileSync(resolve(a, 'package/package.json'), 'utf8').split('\n');
  const theirs = readFileSync(resolve(b, 'package/package.json'), 'utf8').split('\n');
  expect(theirs.length).toBe(mine.length);
  const differing = mine.flatMap((line, i) => (line === theirs[i] ? [] : [[line, theirs[i]]]));
  expect(differing).toEqual([['  "name": "@rig-c/play",', `  "name": "${ALIAS}",`]]);

  // The comparison can fail: one byte changed in the bundle is named by path.
  const planted = resolve(sandbox, `alias-planted-${ALIAS}`);
  unpack(aliasTgz, planted);
  const bundle = resolve(planted, 'package/dist/index.js');
  const bytes = readFileSync(bundle);
  bytes[bytes.length - 2] ^= 1;
  writeFileSync(bundle, bytes);
  const plantedTgz = resolve(sandbox, `alias-planted-${ALIAS}.tgz`);
  expect(spawnSync('tar', ['-czf', plantedTgz, '-C', planted, 'package']).status).toBe(0);
  const caught = node([aliasScript, 'compare', primary, plantedTgz], sandbox);
  expect(caught.status, caught.stdout + caught.stderr).toBe(1);
  expect(caught.stdout).toContain('package/dist/index.js differs');

  // And a tarball under the package's own name is not an alias of it.
  const self = node([aliasScript, 'compare', primary, primary], sandbox);
  expect(self.status, self.stdout + self.stderr).toBe(1);
}
