// Run after build:lib with a pinned git archive (tar) and an optional candidate
// dist directory. Count steady-state operations, independent of GPU timing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const revision = '4f08cabfa6ad4c92c9cc0b6dcccd1e8a427551a8';
const archive = readFileSync(process.argv[2]);
const hash = data => createHash('sha256').update(data).digest('hex');
assert.equal(hash(archive), '62f127a03e3fe06bc4f8387da9c6c7d9e37264097dada7ec59465771169f6e8e');
assert.equal(execFileSync('git', ['get-tar-commit-id'], { input: archive.subarray(0, 1024), encoding: 'utf8' }).trim(), revision);
const candidate = resolve(process.argv[3] ?? 'dist');
const scratch = mkdtempSync(join(tmpdir(), 'play-render-'));
function declarations(dir) {
  const files = readdirSync(dir, { withFileTypes: true });
  assert.equal(files.length, 36);
  assert.ok(files.every(entry => entry.isFile()));
  const names = files.map(entry => entry.name).sort();
  const types = names.filter(name => name.endsWith('.d.ts'));
  assert.equal(types.length, 15);
  return { names, hashes: Object.fromEntries(types.map(name => [name, hash(readFileSync(join(dir, name)))])) };
}

try {
  execFileSync('tar', ['-xf', '-', '-C', scratch], { input: archive });
  symlinkSync(resolve('node_modules'), join(scratch, 'node_modules'), 'junction');
  execFileSync(process.execPath, ['scripts/build-lib.mjs', 'dist'], { cwd: scratch, stdio: 'inherit' });
  const baseline = join(scratch, 'dist');
  const surface = declarations(candidate);
  assert.deepEqual(surface, declarations(baseline));
  console.log(revision, '36 flat files, 15 identical declarations', JSON.stringify(surface.hashes));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('http://bench.test/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' });
      const entry = /^\/(A1|A2|B)\/(index|composed-take|_play-runtime)\.js$/.exec(path);
      if (entry) return route.fulfill({ path: join(entry[1] === 'B' ? candidate : baseline, entry[2] + '.js') });
      if (/^\/skeleton\.(model\.json|png)$/.test(path)) {
        return route.fulfill({ path: 'tests/fixtures/composed-direction/overscan' + path });
      }
      return route.fulfill({ status: 404 });
    });
    await page.goto('http://bench.test/');
    const rows = await page.evaluate(measure, 64);
    console.log(JSON.stringify({ chromium: browser.version(), rows }));
    const [a1, a2, b] = rows;
    assert.deepEqual(a1, a2, 'A/A counters diverged');
    assert.ok(b.transforms < a1.transforms && b.lookups < a1.lookups && b.arrayPasses < a1.arrayPasses);
  } finally { await browser.close(); }
} finally { rmSync(scratch, { recursive: true, force: true }); }

async function measure(calls) {
  const rows = [];
  let reference;
  for (const id of ['A1', 'A2', 'B']) {
    const prefix = location.origin + '/' + id + '/';
    const lib = await import(prefix + 'index.js');
    const { mountComposedTake } = await import(prefix + 'composed-take.js');
    const root = document.body.appendChild(document.createElement('div'));
    root.style.cssText = 'width:128px;height:128px';
    const modelUrl = '/skeleton.model.json';
    const take = await mountComposedTake(root, { modelUrl, animation: 'idle', camera: 'fixed',
      backend: 'canvas2d', loop: true, autoStart: false, planes: {
        back: { role: 'backdrop', slots: ['backdrop'] },
        actor: { role: 'figure', slots: ['actor:background', 'actor:torso', 'actor:lantern', 'actor:face', 'actor:eye_r', 'actor:eye_l'] },
        front: { role: 'overlay', slots: ['foreground'], gain: 0.5 },
      } });
    const assets = await lib.loadModel({ modelUrl, regions: 'none' });
    const renderer = new lib.CanvasRenderer(document.createElement('div'), assets.pageImages);
    renderer.backend = 'canvas2d';
    renderer.viewport = assets.stage;
    renderer.pixelRatio = 1;
    try {
      const frame = take.player.posedFrame();
      const rigid = { order: frame.order.filter(s => s.kind === 'region') };
      const ctx = renderer.canvas.getContext('2d');
      const counters = { calls, transforms: 0, lookups: 0, arrayPasses: 0, reused: 0 };
      const image = assets.pageImages.values().next().value;
      const images = new Map([['page', image]]);
      const layout = [{ name: 'page', width: image.naturalWidth, height: image.naturalHeight,
        regions: [{ name: 'all', x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight, degrees: 0 }] }];
      const unpack = async () => {
        const result = await lib.unpackRegions(layout, images);
        if (result.get('all').url !== image.src) throw Error('Expected a whole page');
        lib.revokeRegions(result);
      };
      for (let i = 0; i < 8; i++) { take.render(); renderer.render(rigid); await unpack(); }
      const transform = ctx.setTransform.bind(ctx);
      ctx.setTransform = (...args) => { counters.transforms++; transform(...args); };
      const get = images.get.bind(images);
      images.get = key => { counters.lookups++; return get(key); };
      for (let i = 0; i < calls; i++) {
        rigid.order[0].tint[3] = i % 2 ? 1 : 0.75;
        renderer.render(rigid);
        if (!renderer.drawCalls) throw Error('Missing changed draw');
        renderer.render(rigid);
        counters.reused += renderer.framesReused;
        await unpack();
      }
      // Count array-producing passes only during synchronous composition.
      const { map, filter } = Array.prototype;
      try {
        Array.prototype.map = function (...args) { counters.arrayPasses++; return map.apply(this, args); };
        Array.prototype.filter = function (...args) { counters.arrayPasses++; return filter.apply(this, args); };
        for (let i = 0; i < calls; i++) take.render();
      } finally { Object.assign(Array.prototype, { map, filter }); }
      if (counters.reused !== calls || take.refusal) throw Error('Lost steady state');
      const raster = [renderer.canvas, take.canvas].map(canvas => {
        const bytes = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        if (!bytes.some((value, i) => i % 4 === 3 && value)) throw Error('Empty raster');
        return bytes;
      });
      reference ??= raster;
      if (raster.some((bytes, j) => bytes.length !== reference[j].length || bytes.some((v, i) => v !== reference[j][i]))) {
        throw Error('A1/A2/B pixels diverged');
      }
      rows.push(counters);
    } finally { renderer.dispose(); assets.dispose(); take.dispose(); root.remove(); }
  }
  return rows;
}
