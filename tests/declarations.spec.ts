import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test('the library build refuses a private type leak even outside the entry declarations', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'play-declarations-'));
  try {
    for (const file of ['scripts/build-lib.mjs', 'tsconfig.json', 'tsconfig.build.json', 'package.json']) {
      cpSync(resolve(file), resolve(root, file));
    }
    symlinkSync(resolve('node_modules'), resolve(root, 'node_modules'), 'junction');
    mkdirSync(resolve(root, 'src/player'), { recursive: true });
    writeFileSync(resolve(root, 'src/player/detail.ts'), 'export const value = 1; export interface Detail { x: number }');
    writeFileSync(resolve(root, 'src/index.ts'), "export { value } from './surface.js';");
    writeFileSync(resolve(root, 'src/composed-take.ts'), 'export const other = 2;');
    const build = (out: string, extra: string) => {
      writeFileSync(resolve(root, 'src/surface.ts'), `import { value as internal } from './player/detail.js';
export const value: number = internal;
${extra}`);
      return spawnSync(process.execPath, ['scripts/build-lib.mjs', out], { cwd: root, encoding: 'utf8' });
    };
    const clean = build('clean', '');
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    expect(readdirSync(resolve(root, 'clean'))).not.toContain('player');
    const leak = build('leak', "export type Leak = import('./player/detail.js').Detail;");
    expect(leak.status, leak.stdout + leak.stderr).toBe(1);
    expect(leak.stderr).toContain('surface.d.ts references an unshipped declaration: ./player/detail.js');
    expect(existsSync(resolve(root, 'leak/surface.d.ts'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
