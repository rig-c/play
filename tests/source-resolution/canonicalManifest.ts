import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { parseConfigFileTextToJson } from 'typescript-api';
import { INSTALLED_EXPORTS, repoRoot } from './constants.js';
import { specifiers, stripComments } from './syntax.js';

export function checkCanonicalManifestAndConsumers(): void {
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    exports?: Record<string, Record<string, string>>;
  };
  const parsedLock = parseConfigFileTextToJson('bun.lock', readFileSync(resolve(repoRoot, 'bun.lock'), 'utf8'));
  assert.equal(parsedLock.error, undefined);
  const lock = parsedLock.config as {
    workspaces: Record<string, { devDependencies?: Record<string, string> }>;
    packages: Record<string, [string, string, { dependencies?: Record<string, string>; bin?: Record<string, string> | string }, ...unknown[]]>;
  };

  const rigcPin = manifest.devDependencies?.['@rig-c/core'];
  assert(typeof rigcPin === 'string');
  assert.match(rigcPin, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.workspaces[''].devDependencies?.['@rig-c/core'], rigcPin);
  assert.equal(lock.packages['@rig-c/core']?.[0], `@rig-c/core@${rigcPin}`);
  const partsPin = manifest.devDependencies?.['@rig-c/parts'];
  assert(typeof partsPin === 'string');
  assert.match(partsPin, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.workspaces[''].devDependencies?.['@rig-c/parts'], partsPin);
  assert.equal(lock.packages['@rig-c/parts']?.[0], `@rig-c/parts@${partsPin}`);
  assert.equal(lock.packages['@rig-c/parts']?.[2]?.dependencies?.['@rig-c/core'], rigcPin);
  assert.equal(lock.packages['@rig-c/parts']?.[2]?.dependencies?.['rig-c'], undefined);
  assert.equal(lock.packages['rig-c'], undefined);
  const rigcBins = Object.entries(lock.packages)
    .filter(([, entry]) => {
      const bin = entry[2]?.bin;
      return typeof bin === 'object' && bin !== null && 'rigc' in bin;
    })
    .map(([name]) => name);
  assert.deepEqual(rigcBins, ['@rig-c/core']);
  assert.equal(existsSync(resolve(repoRoot, 'node_modules', 'rig-c')), false);
  assert.equal(
    realpathSync(resolve(repoRoot, 'node_modules/.bin/rigc')),
    realpathSync(resolve(repoRoot, 'node_modules/@rig-c/core/bin/rigc.cjs')),
  );
  assert.equal(manifest.dependencies?.['@rig-c/core'], undefined);
  assert.equal(manifest.dependencies?.['rig-c'], undefined);
  assert.equal(manifest.devDependencies?.['rig-c'], undefined);
  assert.equal(manifest.peerDependencies, undefined);

  const fetchAssets = readFileSync(resolve(repoRoot, 'scripts/fetch-assets.sh'), 'utf8');
  assert.equal(fetchAssets.match(/^RIGC_TAG="([^"]+)"$/m)?.[1], `v${rigcPin}`);
  assert.equal(fetchAssets.match(/^PARTS_TAG="([^"]+)"$/m)?.[1], `v${partsPin}`);
  assert.match(
    fetchAssets,
    /^WAVE_STAMP="\$RIGC_TAG parts \$PARTS_TAG assemble\+rig examples \$PARTS_EXAMPLES_COMMIT"$/m,
  );
  assert.match(fetchAssets, /"\$RIG_PARTS"\s+assemble\s+--config\s+examples\/wind\/config\.wave\.json/);
  assert.match(fetchAssets, /"\$RIG_PARTS"\s+rig\s+--config\s+examples\/wind\/config\.wave\.json/);
  assert.doesNotMatch(fetchAssets, /"\$RIG_PARTS"\s+build\b/);
  assert.match(fetchAssets, /for f in rig\.json motion\.json sets\.json; do/);
  assert.match(fetchAssets, /cmp -s "\$WAVE_WORK\/out\/rig\/\$f" "\$WAVE_EX\/expected-wave\/\$f"/);
  assert.match(fetchAssets, /require\('\$ROOT\/node_modules\/@rig-c\/core\/package\.json'\)\.version/);
  assert.match(fetchAssets, /require\('\$ROOT\/package\.json'\)\.devDependencies\['@rig-c\/core'\]/);

  assert.deepEqual(manifest.exports, {
    '.': { '@rig-c/source': './src/index.ts', ...INSTALLED_EXPORTS['.'] },
    './composed-take': { '@rig-c/source': './src/composed-take.ts', ...INSTALLED_EXPORTS['./composed-take'] },
  });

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
    assert.deepEqual(legacy, []);
  }
}
