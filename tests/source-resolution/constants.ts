import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const tscBin = resolve(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');

export const ROOT_EXPORTS = [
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
];

export const COMPOSED_EXPORTS = [
  'ComposedTakeError',
  'SCENE_CAMERA_REPORT_MAX_BYTES',
  'bindSceneCamera',
  'mountComposedTake',
  'renderSceneCameraFrame',
  'sceneCameraProjection',
];

export const INSTALLED_EXPORTS = {
  '.': { types: './dist/index.d.ts', import: './dist/index.js' },
  './composed-take': { types: './dist/composed-take.d.ts', import: './dist/composed-take.js' },
};

export const RESOLVE_ENTRIES = [
  "const names = ['@rig-c/play', '@rig-c/play/composed-take'];",
  'const entries = await Promise.all(names.map(async name => ({',
  '  resolved: import.meta.resolve(name), keys: Object.keys(await import(name)).sort(),',
  '})));',
  'console.log(JSON.stringify(entries));',
].join('\n');

export interface ResolvedEntry {
  resolved: string;
  keys: string[];
}
