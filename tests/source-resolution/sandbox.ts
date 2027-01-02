import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { repoRoot } from './constants.js';

let sandbox = '';

export function ensureSandbox(): string {
  if (sandbox) return sandbox;
  sandbox = mkdtempSync(resolve(tmpdir(), 'play-source-res-'));
  const pkgRoot = resolve(sandbox, 'release-input');
  const pkgDist = resolve(pkgRoot, 'dist');
  mkdirSync(pkgRoot, { recursive: true });

  const built = spawnSync('node', [resolve(repoRoot, 'scripts', 'build-lib.mjs'), pkgDist], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(built.status, 0, `scripts/build-lib.mjs failed:\n${built.stdout}${built.stderr}`);

  for (const file of ['package.json', 'LICENSE', 'NOTICE.md', 'README.md', 'docs/MIGRATION.md', 'docs/REFERENCE.md', 'docs/STABILITY.md', 'skills']) {
    const dest = resolve(pkgRoot, file);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(resolve(repoRoot, file), dest, { recursive: true });
  }
  const packed = spawnSync('node', [resolve(repoRoot, 'scripts', 'pack-release.mjs'), resolve(sandbox, 'tarballs'), pkgRoot], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(packed.status, 0, packed.stdout + packed.stderr);
  assert.deepEqual(readFileSync(resolve(pkgRoot, 'package.json')), readFileSync(resolve(repoRoot, 'package.json')));

  writeFileSync(
    resolve(sandbox, 'package.json'),
    `${JSON.stringify({ name: 'play-consumer', private: true, type: 'module' }, null, 2)}\n`,
  );
  const installed = spawnSync('npm', [
    'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    '--package-lock=false', packed.stdout.trim(),
  ], { cwd: sandbox, encoding: 'utf8' });
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  return sandbox;
}

export function cleanupSandbox(): void {
  if (sandbox) rmSync(sandbox, { recursive: true, force: true });
  sandbox = '';
}
