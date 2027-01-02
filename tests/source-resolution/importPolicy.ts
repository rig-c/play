import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { preProcessFile } from 'typescript-api';
import { repoRoot } from './constants.js';

const corePackage = '@rig-c/core';
const coreExports = JSON.parse(readFileSync(resolve(repoRoot, 'node_modules', corePackage, 'package.json'), 'utf8')).exports as Record<string, unknown>;

export function privateImports(source: string): string[] {
  return preProcessFile(source, true, true).importedFiles.map(({ fileName }) => fileName).filter(specifier => {
    if (specifier.split(/[\\/]/).includes('node_modules')) return true;
    if (specifier === corePackage) return !Object.hasOwn(coreExports, '.');
    return specifier.startsWith(corePackage + '/') && !Object.hasOwn(coreExports, '.' + specifier.slice(corePackage.length));
  });
}

export function checkSourcePublicExports(): void {
  const sourceRoot = resolve(repoRoot, 'src');
  const violations = readdirSync(sourceRoot, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name))
    .flatMap(entry => {
      const path = resolve(entry.parentPath, entry.name);
      return privateImports(readFileSync(path, 'utf8')).map(specifier => `${path}: ${specifier}`);
    });
  assert.deepEqual(violations, []);
}

export function checkImportPolicyRefusals(): void {
  const deep = '../node_modules/@rig-c/core/src/core/animation.js';
  const undeclared = '@rig-c/core/src/core/animation.js';
  const other = '../node_modules/example/index.js';
  assert.deepEqual(privateImports(`
    import { posedBones } from '${deep}';
    const helper = import(\`${undeclared}\`);
    export * from '${other}';
    import type { LiveTrack } from '@rig-c/core/core';
    import { compileRuntime } from '@rig-c/core/runtime';
  `), [deep, undeclared, other]);
}
