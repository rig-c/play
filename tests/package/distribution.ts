import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { expect } from '@playwright/test';
import { specifiers, stripComments, walkGraph } from './moduleGraph.js';

/**
 * What the library build is supposed to emit — the complete library allowlist,
 * even when a checkout's `dist/` also holds demo/test assets: the two entries,
 * their shared runtime, and declarations with a map for every emitted file.
 */
const BUNDLED_MODULES = ['_play-runtime.js', 'composed-take.js', 'index.js'];
const DECLARED_MODULES = ['CanvasRenderer', 'DomRenderer', 'DomTexture', 'MeshGlBlitter', 'composed-camera', 'composed-take', 'index', 'liveFrame', 'liveFrameSource', 'loadModel', 'pixelRatio', 'player', 'posedFrame', 'scene-camera', 'turnDials'];
const LIBRARY_FILES = [...BUNDLED_MODULES, ...DECLARED_MODULES.map(name => `${name}.d.ts`)]
  .flatMap(file => [file, `${file}.map`]).sort();

export function checkLibraryFiles(repoRoot: string, pkgDist: string): void {
  /**
   * Issue #24: `tsconfig.build.json` compiles `src/**` and the demo's entry
   * point lives there too, so `dist/main.js` (11 kB) + `.d.ts` + both maps
   * rode into the published 0.4.1 and 0.5.0 tarballs. Nothing could reach
   * them — `main` is not a key in the `exports` map and no shipped module
   * imports it — which is exactly why every other assertion in this file
   * stayed green over two releases while 11 kB of the 76 kB of JavaScript in
   * the tarball was dead weight, and the one file in `dist/` whose top level
   * touched the DOM. Unreachable is not a signature, so the guard has to be
   * the emitted list itself, not anything a resolver or an import walk sees.
   *
   * Recursive, so a stray that lands in a subdirectory is caught too — `dist/`
   * being flat is part of what ships.
   */
  const emitted = readdirSync(pkgDist, { recursive: true })
    .map((entry) => String(entry).split(sep).join('/'))
    .sort();

  // The defect itself, named first, so its return reds out on the assertion
  // that explains it rather than on the set comparison below.
  expect(emitted.filter((file) => /(^|\/)main\./.test(file))).toEqual([]);

  expect(emitted.filter((file) => file.endsWith('.js'))).toEqual(BUNDLED_MODULES);
  expect(emitted).toEqual(LIBRARY_FILES);
  const { files } = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as { files: string[] };
  expect(files.filter(file => file.startsWith('dist/')).sort()).toEqual(LIBRARY_FILES.map(file => `dist/${file}`));
}

export function checkRuntimeNames(pkgDist: string): void {
  /**
   * The package reads no Spine runtime: it poses through `rig-c/core`, and
   * #39 adds an official WebGL oracle as a dev-only test dependency. It must
   * never enter the shipped library. The assertion is the claim the package
   * makes and it costs one read per emitted file: an import of a runtime written into `src/` would
   * ride into `index.js` with no other signature — vite inlines it, and the
   * emitted file set above does not change. Every module and every `.d.ts`,
   * comments stripped so a mention in prose is not a false red.
   */
  const emitted = readdirSync(pkgDist, { recursive: true })
    .map((entry) => String(entry).split(sep).join('/'))
    .filter((file) => file.endsWith('.js') || file.endsWith('.d.ts'));
  const naming = emitted.filter((file) =>
    /@esotericsoftware\//.test(stripComments(readFileSync(resolve(pkgDist, file), 'utf8'))),
  );
  expect(naming).toEqual([]);
  // A class the runtime defines and nothing here does, in case a bundler ever
  // inlined the code without its package name.
  const runtimeCode = emitted.filter((file) =>
    /\bSkeletonJson\b|\bAnimationStateData\b/.test(stripComments(readFileSync(resolve(pkgDist, file), 'utf8'))),
  );
  expect(runtimeCode).toEqual([]);
}

export function checkSharedRuntime(pkgDist: string): void {
  const runtimeFile = resolve(pkgDist, '_play-runtime.js');
  const name = (file: string) => relative(pkgDist, file);
  for (const entry of ['index.js', 'composed-take.js']) {
    const entryFile = resolve(pkgDist, entry);
    const graph = walkGraph(entryFile);
    expect([...graph.keys()].map(name)).toEqual([entry, '_play-runtime.js']);
    expect([...new Set(specifiers(graph.get(entryFile)!))]).toEqual(['./_play-runtime.js']);
    const runtime = graph.get(runtimeFile)!;
    expect(specifiers(runtime)).toEqual([]);
    expect(runtime).toContain('function openTrack');
    for (const [file, code] of graph) {
      expect(code, name(file)).not.toMatch(/\bimport\s*\(|['"]node:/);
    }
  }
  const filesByModule = (source: string) => BUNDLED_MODULES.filter(file => {
    const map = JSON.parse(readFileSync(resolve(pkgDist, `${file}.map`), 'utf8')) as { sources: string[] };
    return map.sources.some(path => path.endsWith(`/src/${source}.ts`));
  });
  for (const source of ['CanvasRenderer', 'MeshGlBlitter', 'player']) {
    expect(filesByModule(source)).toEqual(['_play-runtime.js']);
  }
  for (const source of ['composed-camera', 'composed-take', 'scene-camera']) {
    expect(filesByModule(source)).toEqual(['composed-take.js']);
  }
  // The shipped types name nothing a consumer does not have — the adapter's
  // rig-c types are `@internal` and stripped (tsconfig.build.json).
  const declarations = readdirSync(pkgDist).filter((file) => file.endsWith('.d.ts'));
  const namingRigc = declarations.filter((file) => /rig-c/.test(stripComments(readFileSync(resolve(pkgDist, file), 'utf8'))));
  expect(namingRigc).toEqual([]);
}
