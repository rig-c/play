import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { expect } from '@playwright/test';
import { parseConfigFileTextToJson } from 'typescript-api';
import { specifiers, stripComments } from './moduleGraph.js';

export const PACKED_EXPORTS = {
  '.': { types: './dist/index.d.ts', import: './dist/index.js' },
  './composed-take': { types: './dist/composed-take.d.ts', import: './dist/composed-take.js' },
};

const ORACLE = '@esotericsoftware/spine-webgl';
const ORACLE_CORE = '@esotericsoftware/spine-core';
const ORACLE_VERSION = '4.3.13';
const isEsoteric = (name: string): boolean => name.startsWith('@esotericsoftware/');
type DependencyField = 'dependencies' | 'devDependencies' | 'peerDependencies' | 'optionalDependencies';
type DependencyManifest = Partial<Record<DependencyField, Record<string, string>>>;
interface OracleLock {
  workspaces: Record<string, DependencyManifest>;
  packages: Record<string, [string, string, DependencyManifest, ...unknown[]]>;
}

/** The test-only oracle is the complete exception, never a scope-wide allowlist. */
function oracleBoundaryErrors(manifest: DependencyManifest, lock: OracleLock): string[] {
  const errors: string[] = [];
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
    if (Object.keys(manifest[field] ?? {}).length !== 0) errors.push(`${field}: consumer dependency list must be empty`);
    for (const name of Object.keys(manifest[field] ?? {}).filter(isEsoteric)) errors.push(`${field}: ${name} is not dev-only`);
  }
  const dev = Object.keys(manifest.devDependencies ?? {}).filter(isEsoteric).sort();
  if (dev.length !== 1 || dev[0] !== ORACLE || manifest.devDependencies?.[ORACLE] !== ORACLE_VERSION) {
    errors.push(`devDependencies: only ${ORACLE}@${ORACLE_VERSION} is the oracle`);
  }
  const locked = Object.entries(lock.packages).filter(([name, entry]) => isEsoteric(name) || isEsoteric(entry[0]));
  if (locked.length !== 2 || !locked.some(([name]) => name === ORACLE) || !locked.some(([name]) => name === ORACLE_CORE)) {
    errors.push('lockfile: only spine-webgl and its spine-core dependency may resolve');
  }
  for (const [name, entry] of locked) {
    if ((name !== ORACLE && name !== ORACLE_CORE) || entry[0] !== `${name}@${ORACLE_VERSION}`) {
      errors.push(`lockfile: unexpected oracle resolution ${name}: ${entry[0]}`);
    }
    const runtimeDeps = Object.keys(entry[2].dependencies ?? {}).sort();
    const expectedDeps = name === ORACLE ? [ORACLE_CORE] : [];
    if (JSON.stringify(runtimeDeps) !== JSON.stringify(expectedDeps) || (name === ORACLE && entry[2].dependencies?.[ORACLE_CORE] !== ORACLE_VERSION)) {
      errors.push(`lockfile: ${name} must retain the matching oracle dependency graph`);
    }
    for (const field of ['peerDependencies', 'optionalDependencies'] as const) {
      if (Object.keys(entry[2][field] ?? {}).some(isEsoteric)) errors.push(`lockfile: ${name} has an unexpected ${field} runtime`);
    }
  }
  for (const [workspace, declared] of Object.entries(lock.workspaces)) {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const) {
      const names = Object.keys(declared[field] ?? {}).filter(isEsoteric);
      const allowed = workspace === '' && field === 'devDependencies' ? [ORACLE] : [];
      if (JSON.stringify(names.sort()) !== JSON.stringify(allowed) || (allowed.length && declared[field]?.[ORACLE] !== ORACLE_VERSION)) {
        errors.push(`lockfile workspace ${JSON.stringify(workspace)} ${field}: unexpected oracle declaration`);
      }
    }
  }
  return errors;
}

function packageInputs(repoRoot: string): { manifest: DependencyManifest; lock: OracleLock } {
  const parsed = parseConfigFileTextToJson('bun.lock', readFileSync(resolve(repoRoot, 'bun.lock'), 'utf8'));
  expect(parsed.error, 'bun.lock must parse as JSON with comments/trailing commas').toBeUndefined();
  return { manifest: JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as DependencyManifest, lock: parsed.config as OracleLock };
}

export function checkManifest(repoRoot: string): void {
  const { manifest, lock } = packageInputs(repoRoot);
  // No peer at all: the package needs nothing installed beside it (the
  // sandbox installs it alone), so a consumer is told to install nothing.
  expect(manifest.peerDependencies).toBeUndefined();
  expect(oracleBoundaryErrors(manifest, lock)).toEqual([]);
  // The shared runtime bundles @rig-c/core at the version this names — a
  // bare version, never a range, so a build is a function of one @rig-c/core and a
  // pose doubt is a rigc issue against that version.
  const rigcPin = manifest.devDependencies?.['@rig-c/core'];
  expect(typeof rigcPin).toBe('string');
  expect(rigcPin).toMatch(/^\d+\.\d+\.\d+$/);
  expect(lock.workspaces[''].devDependencies?.['@rig-c/core']).toBe(rigcPin);
  expect(lock.packages['@rig-c/core'][0]).toBe(`@rig-c/core@${rigcPin}`);
  const partsPin = manifest.devDependencies?.['@rig-c/parts'];
  expect(typeof partsPin).toBe('string');
  expect(partsPin).toMatch(/^\d+\.\d+\.\d+$/);
  expect(lock.workspaces[''].devDependencies?.['@rig-c/parts']).toBe(partsPin);
  expect(lock.packages['@rig-c/parts'][0]).toBe(`@rig-c/parts@${partsPin}`);
  expect(lock.packages['@rig-c/parts'][2].dependencies?.['@rig-c/core']).toBe(rigcPin);
  expect(lock.packages['@rig-c/parts'][2].dependencies?.['rig-c']).toBeUndefined();
  expect(lock.packages['rig-c']).toBeUndefined();
  const rigcBins = Object.entries(lock.packages)
    .filter(([, entry]) => {
      const bin = (entry[2] as { bin?: Record<string, string> | string } | undefined)?.bin;
      return typeof bin === 'object' && bin !== null && 'rigc' in bin;
    })
    .map(([name]) => name);
  expect(rigcBins).toEqual(['@rig-c/core']);
  expect(existsSync(resolve(repoRoot, 'node_modules', 'rig-c'))).toBe(false);
  expect(realpathSync(resolve(repoRoot, 'node_modules/.bin/rigc'))).toBe(
    realpathSync(resolve(repoRoot, 'node_modules/@rig-c/core/bin/rigc.cjs')),
  );
  const fetchAssets = readFileSync(resolve(repoRoot, 'scripts/fetch-assets.sh'), 'utf8');
  const rigcTag = fetchAssets.match(/^RIGC_TAG="([^"]+)"$/m)?.[1];
  expect(rigcTag, 'scripts/fetch-assets.sh RIGC_TAG must match the manifest @rig-c/core pin').toBe(`v${rigcPin}`);
  const partsTag = fetchAssets.match(/^PARTS_TAG="([^"]+)"$/m)?.[1];
  expect(partsTag, 'scripts/fetch-assets.sh PARTS_TAG must match the manifest @rig-c/parts pin').toBe(`v${partsPin}`);
  expect(fetchAssets).toContain("require('$ROOT/node_modules/@rig-c/core/package.json').version");
  expect(fetchAssets).toContain("require('$ROOT/package.json').devDependencies['@rig-c/core']");
  expect(Object.keys(manifest.dependencies ?? {})).not.toContain('@rig-c/core');
  expect(Object.keys(manifest.dependencies ?? {})).not.toContain('rig-c');
  expect(Object.keys(manifest.devDependencies ?? {})).not.toContain('rig-c');
  const rawManifest = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    exports?: Record<string, Record<string, string>>;
  };
  expect(rawManifest.exports).toEqual({
    '.': { '@rig-c/source': './src/index.ts', ...PACKED_EXPORTS['.'] },
    './composed-take': { '@rig-c/source': './src/composed-take.ts', ...PACKED_EXPORTS['./composed-take'] },
  });
}

export function checkCoreImports(repoRoot: string): void {
  const legacyPathLiteral = /['"`](?:rig-c\/(?:core|runtime|plate|cli)|[^'"`\n]*node_modules\/rig-c(?:\/|['"`])|[^'"`\n]*\/rig-c\/src\/)/;
  for (const dir of ['src', 'tests', 'scripts', 'bench'] as const) {
    const files = readdirSync(resolve(repoRoot, dir), { recursive: true })
      .map((entry) => String(entry).split(sep).join('/'))
      .filter(
        (file) =>
          (file.endsWith('.ts') || file.endsWith('.mjs') || file.endsWith('.py')) &&
          !file.startsWith('base.generated/') &&
          file !== 'load-base.generated.ts',
      );
    const legacy = files.filter((file) => {
      const raw = readFileSync(resolve(repoRoot, dir, file), 'utf8');
      if (file.endsWith('.py')) {
        const pyCode = raw
          .split('\n')
          .filter((line) => !line.trimStart().startsWith('#'))
          .join('\n');
        return legacyPathLiteral.test(pyCode);
      }
      const code = stripComments(raw);
      const allSpecs = [
        ...specifiers(code),
        ...[...code.matchAll(/\bimport\.meta\.resolve\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] as string),
      ];
      return allSpecs.some((spec) => /^rig-c(\/|$)/.test(spec)) || legacyPathLiteral.test(code);
    });
    expect(legacy, `legacy rig-c references in ${dir}`).toEqual([]);
  }
  const srcFiles = readdirSync(resolve(repoRoot, 'src'), { recursive: true })
    .map(String)
    .filter((file) => file.endsWith('.ts'));
  const coreSpecs = new Set(
    srcFiles.flatMap((file) =>
      specifiers(stripComments(readFileSync(resolve(repoRoot, 'src', file), 'utf8'))).filter((spec) =>
        !spec.startsWith('.'),
      ),
    ),
  );
  expect([...coreSpecs].sort()).toEqual(['@rig-c/core/core', '@rig-c/core/runtime']);
}

export function checkOracleRefusals(repoRoot: string): void {
  const original = packageInputs(repoRoot);
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
    const { manifest, lock } = structuredClone(original);
    manifest[field] = { ...manifest[field], [ORACLE]: ORACLE_VERSION };
    expect(oracleBoundaryErrors(manifest, lock)).toContain(`${field}: ${ORACLE} is not dev-only`);
    // A differently named consumer dependency could reach the already allowed
    // runtime nodes transitively. Self-contained means no consumer deps at all.
    const wrapper = structuredClone(original);
    wrapper.manifest[field] = { ...wrapper.manifest[field], 'oracle-wrapper': '1.0.0' };
    expect(oracleBoundaryErrors(wrapper.manifest, wrapper.lock)).toContain(`${field}: consumer dependency list must be empty`);
  }
  const extra = structuredClone(original);
  extra.manifest.devDependencies = { ...extra.manifest.devDependencies, '@esotericsoftware/spine-canvas': ORACLE_VERSION };
  extra.lock.packages['@esotericsoftware/spine-canvas'] = [`@esotericsoftware/spine-canvas@${ORACLE_VERSION}`, '', {}];
  expect(oracleBoundaryErrors(extra.manifest, extra.lock)).toContain(`devDependencies: only ${ORACLE}@${ORACLE_VERSION} is the oracle`);
  expect(oracleBoundaryErrors(extra.manifest, extra.lock)).toContain('lockfile: only spine-webgl and its spine-core dependency may resolve');
  const mismatch = structuredClone(original);
  mismatch.manifest.devDependencies = { ...mismatch.manifest.devDependencies, [ORACLE]: `^${ORACLE_VERSION}` };
  mismatch.lock.packages[ORACLE_CORE][0] = `${ORACLE_CORE}@4.3.12`;
  expect(oracleBoundaryErrors(mismatch.manifest, mismatch.lock)).toContain(`devDependencies: only ${ORACLE}@${ORACLE_VERSION} is the oracle`);
  expect(oracleBoundaryErrors(mismatch.manifest, mismatch.lock)).toContain(`lockfile: unexpected oracle resolution ${ORACLE_CORE}: ${ORACLE_CORE}@4.3.12`);
}

export function checkOracleImports(repoRoot: string): void {
  const files = readdirSync(resolve(repoRoot, 'src'), { recursive: true }).map(String).filter((file) => file.endsWith('.ts'));
  const imports = files.filter((file) => /@esotericsoftware\//.test(stripComments(readFileSync(resolve(repoRoot, 'src', file), 'utf8'))));
  expect(imports).toEqual([]);
}
