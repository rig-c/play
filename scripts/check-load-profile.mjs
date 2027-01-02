import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadProfilePlugin } from '../bench/load-profile-plugin.ts';
import { loadConfigFromFile } from 'vite';

const transform = loadProfilePlugin().transform;
const source = readFileSync('src/loadModel.ts', 'utf8');
const instrumented = transform(source, '/src/loadModel.ts');
assert.match(instrumented, /__async\('model-fetch-body'/);
assert.match(instrumented, /__sync\('sequence-json-parse'/);
assert.throws(() => transform(source.replace('readModel(text, where)', 'changedBoundary(text, where)'), '/src/loadModel.ts'), /LOAD_PROFILE_BOUNDARY/);
assert.throws(() => transform(source + '\nreadModel(text, where)', '/src/loadModel.ts'), /LOAD_PROFILE_BOUNDARY/);
assert.equal(transform(source, '/src/player.ts'), undefined);
const straightAlpha = readFileSync('src/dom-texture/straight-alpha.ts', 'utf8');
const straightAlphaProfile = transform(straightAlpha, '/src/dom-texture/straight-alpha.ts');
for (const phase of ['page-unpremultiply', 'page-readback', 'page-unpremultiply-loop', 'page-writeback']) assert.ok(straightAlphaProfile.includes(`'${phase}'`));
assert.throws(() => transform(straightAlpha.replace('const source = unpremultiply(page, width, height);', 'changedBoundary();'), '/src/dom-texture/straight-alpha.ts'), /LOAD_PROFILE_BOUNDARY/);
assert.throws(() => transform(straightAlpha + '\nconst source = unpremultiply(page, width, height);', '/src/dom-texture/straight-alpha.ts'), /LOAD_PROFILE_BOUNDARY/);
const texture = readFileSync('src/DomTexture.ts', 'utf8');
const textureProfile = transform(texture, '/src/DomTexture.ts');
for (const phase of ['region-draw-submit', 'region-png-encode-wait']) assert.ok(textureProfile.includes(`'${phase}'`));
const drawBoundary = 'ctx.drawImage(source, plan.sx, plan.sy, plan.sw, plan.sh, 0, 0, plan.sw, plan.sh);';
assert.throws(() => transform(texture.replace(drawBoundary, 'changedBoundary();'), '/src/DomTexture.ts'), /LOAD_PROFILE_BOUNDARY/);
assert.throws(() => transform(texture + '\n' + drawBoundary, '/src/DomTexture.ts'), /LOAD_PROFILE_BOUNDARY/);
const core = readFileSync('node_modules/@rig-c/core/src/core/index.ts', 'utf8');
assert.match(transform(core, '/node_modules/@rig-c/core/src/core/index.ts'), /__sync\('core-json-parse'/);
console.log('load profile: real loader/core boundaries instrumented; missing/duplicate boundary plants refused; unrelated modules untouched');
const previous = process.env.LOAD_PROFILE;
try {
  for (const [flag, entry] of [['0', 'index.html'], ['1', 'load.html']]) {
    process.env.LOAD_PROFILE = flag;
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, 'bench/vite.config.ts');
    assert.ok(loaded);
    assert.equal(loaded.config.optimizeDeps.entries.length, 1);
    assert.ok(loaded.config.optimizeDeps.entries[0].endsWith(`/${entry}`));
    assert.equal(loaded.config.plugins.length, flag === '1' ? 1 : 0);
    assert.deepEqual(loaded.config.optimizeDeps.exclude, flag === '1' ? ['@rig-c/core/core', '@esotericsoftware/spine-webgl'] : []);
  }
} finally {
  if (previous === undefined) delete process.env.LOAD_PROFILE;
  else process.env.LOAD_PROFILE = previous;
}
console.log('load profile: normal and optional Vite entry graphs stay separate');

const rigid = readFileSync('src/DomRenderer.ts', 'utf8');
const boundary = 'drawAtlasRegion(view.el as HTMLCanvasElement, source, band < 1 ? band : undefined);';
assert.match(transform(rigid, '/src/DomRenderer.ts'), /name: 'rigid-region-raster'/);
assert.throws(() => transform(rigid.replace(boundary, 'changedBoundary();'), '/src/DomRenderer.ts'), /LOAD_PROFILE_BOUNDARY/);
assert.throws(() => transform(rigid + '\n' + boundary, '/src/DomRenderer.ts'), /LOAD_PROFILE_BOUNDARY/);
assert.equal(transform(rigid, '/bench/base.generated/src/DomRenderer.ts'), undefined);
console.log('load profile: candidate rigid raster boundary counted; missing/duplicate plants refused; immutable baseline untouched');
