import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { PosedMesh } from '../src/posedFrame.js';

declare global {
  interface Window { probePlayerDomBlitter376Perf: typeof import('../src/index.js') }
}

let script: string;
test.beforeAll(async () => {
  const result = await build({
    configFile: false, logLevel: 'silent', publicDir: false,
    build: { write: false, lib: { entry: resolve('src/index.ts'), name: 'probePlayerDomBlitter376Perf', formats: ['iife'] } },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw Error('Missing bundle');
  const chunk = output.output.find(item => item.type === 'chunk' && item.isEntry);
  if (chunk?.type !== 'chunk') throw Error('Missing entry');
  script = chunk.code;
});

test.beforeEach(async ({ page }) => {
  await page.route('**/perf376.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('/perf376.html');
  await page.addScriptTag({ content: script });
});

for (const backend of ['webgl', 'canvas2d'] as const) {
  test(backend + ' invalidates one mesh input at a time and leaves style changes off the raster', async ({ page }) => {
    const { failures, growth, restored } = await page.evaluate(async backend => {
      const { loadModel, RigPlayer, DomRenderer } = window.probePlayerDomBlitter376Perf;
      const assets = await loadModel({ modelUrl: '/rigs/named/skeleton.model.json' });
      const player = new RigPlayer(document.createElement('div'), assets);
      const pages = new Map(assets.pageImages);
      const root = document.createElement('div');
      root.style.clipPath = 'inset(1px)';
      const original = root.style.clipPath;
      const renderer = new DomRenderer(root, assets.regionImages, pages);
      renderer.meshBackend = backend;
      const errors: string[] = [];
      try {
        player.play('tilt');
        player.seek(1.2);
        const mesh = player.posedFrame().order.find(s => s.kind === 'mesh')!;
        const draw = (slot: PosedMesh) => renderer.render({ order: [slot] });
        const pixels = (el: HTMLCanvasElement) => el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data;
        // The shared GL buffer grows but never shrinks. Its height enters the
        // viewport Y, so the same 1x job can land at different device coordinates
        // before and after 2x. Size it on a separate view before taking the
        // reference. The tested view still goes through the full 1x/2x/1x cycle.
        let cold: Uint8ClampedArray | undefined;
        if (backend === 'webgl') {
          const target = document.createElement('div');
          const probe = new DomRenderer(target, assets.regionImages, pages);
          probe.meshBackend = backend;
          try {
            for (const ratio of [1, 2]) {
              probe.pixelRatio = ratio;
              probe.render({ order: [mesh] });
              if (probe.meshBackendActive !== 'webgl' || probe.meshCount !== 1) errors.push('growth control');
              if (ratio === 1) cold = pixels(target.querySelector('canvas')!);
            }
            // Keep the same page texture alive across the two 1x reads.
            draw(mesh);
          } finally { probe.dispose(); }
        } else draw(mesh);
        const canvas = root.querySelector('canvas')!;
        const clean = pixels(canvas);
        if (!clean.some((v, i) => i % 4 === 3 && v > 0)) errors.push('blank control');
        function difference(a: Uint8ClampedArray, b: Uint8ClampedArray) {
          if (!a.length || a.length !== b.length) throw Error('Raster size changed');
          let changedPixels = 0, maxDelta = 0;
          for (let i = 0; i < a.length; i += 4) {
            let delta = 0;
            for (let j = i; j < i + 4; j++) delta = Math.max(delta, Math.abs(a[j] - b[j]));
            if (delta) changedPixels++;
            maxDelta = Math.max(maxDelta, delta);
          }
          return { changedPixels, maxDelta };
        }
        const growth = cold && difference(cold, clean);
        const observer = new MutationObserver(() => {});
        observer.observe(root, { subtree: true, attributes: true, childList: true });
        function check(label: string, slot: PosedMesh, dirty: boolean) {
          draw(slot);
          if (renderer.meshBackendActive !== backend || renderer.meshCount !== Number(dirty)
            || renderer.meshReuseCount !== Number(!dirty)) errors.push(label + ' invalidation');
          if (dirty) {
            // A new view has no previous backing or signature to accidentally reuse.
            const other = document.createElement('div');
            const fresh = new DomRenderer(other, assets.regionImages, pages);
            fresh.meshBackend = backend;
            fresh.pixelRatio = renderer.pixelRatio;
            try {
              fresh.render({ order: [slot] });
              const ref = other.querySelector('canvas')!;
              const expected = pixels(ref);
              const actual = pixels(canvas);
              if (ref.width !== canvas.width || ref.height !== canvas.height || ref.style.transform !== canvas.style.transform
                || actual.some((v, i) => v !== expected[i])) errors.push(label + ' fresh parity');
            } finally { fresh.dispose(); }
          }
          observer.takeRecords();
          draw(slot);
          if (renderer.meshReuseCount !== 1 || renderer.clipWriteCount || renderer.canvasReallocCount
            || observer.takeRecords().length) errors.push(label + ' repeat');
        }
        check('steady', mesh, false);
        const vertices = mesh.vertices.slice();
        vertices[0] += 0.25;
        const changed = {
          geometry: { vertices },
          uv: { uvs: mesh.uvs.map((v, i) => i % 2 ? v : 1 - v) },
          topology: { triangles: mesh.triangles.slice(0, 3) },
          pma: { pma: !mesh.pma },
        };
        for (const [label, patch] of Object.entries(changed)) {
          check(label, { ...mesh, ...patch }, true);
          check(label + ' reset', mesh, true);
        }
        const image = new Image();
        image.src = assets.pageImages.get(mesh.page)!.src;
        await image.decode();
        pages.set(mesh.page, image);
        check('page identity', mesh, true);
        renderer.pixelRatio = 2;
        check('grow', mesh, true);
        renderer.pixelRatio = 1;
        check('shrink', mesh, true);

        const tinted: PosedMesh = { ...mesh, tint: [0.25, 0.5, 1, 1] };
        check('light', tinted, false);
        if (!canvas.style.filter || !root.querySelector('feColorMatrix')?.getAttribute('values')?.startsWith('0.25 ')) errors.push('light');
        check('dark ignored by DOM', { ...tinted, dark: [1, 0, 0] }, false);
        check('alpha', { ...tinted, tint: [0.25, 0.5, 1, 0.5] }, false);
        if (canvas.style.opacity !== '0.5') errors.push('alpha');
        check('blend', { ...mesh, blend: 'Multiply' }, false);
        if (canvas.style.mixBlendMode !== 'multiply' || canvas.style.filter || canvas.style.opacity) errors.push('style reset');
        const clipped = { ...mesh, clip: { polygon: [0, 0, 300, 0, 100, 200], inverse: false, convex: true } };
        check('clip', clipped, false);
        const path = root.style.clipPath;
        clipped.clip.polygon[0] = 10;
        check('moved clip', clipped, false);
        if (path === original || root.style.clipPath === path) errors.push('clip');
        renderer.render({ order: [] });
        if (canvas.style.display !== 'none' || root.style.clipPath !== original) errors.push('hidden');
        check('visible', mesh, false);
        if (canvas.style.display) errors.push('restored display');
        const restored = difference(clean, pixels(canvas));
        if (restored.changedPixels) errors.push('restored pixels ' + JSON.stringify(restored));
        observer.disconnect();

        // Throw after a dirty signature was selected. A retry must really paint.
        const context = canvas.getContext('2d')!;
        const clear = context.clearRect;
        const failure = Error('injected clear failure');
        context.clearRect = () => { throw failure; };
        try {
          draw({ ...mesh, vertices });
          errors.push('missing throw');
        } catch (error) {
          if (error !== failure) throw error;
        } finally { context.clearRect = clear; }
        check('retry', { ...mesh, vertices }, true);
        draw(clipped);
        renderer.dispose();
        if (root.childElementCount || root.style.clipPath !== original) errors.push('dispose');
        return { failures: errors, growth, restored };
      } finally { renderer.dispose(); player.dispose(); assets.dispose(); }
    }, backend);
    if (growth) console.log('named/tilt 1x', JSON.stringify({ growth, restored }));
    expect(failures).toEqual([]);
  });
}

test('seek and renderer swaps restore geometry and pixels after a different GL layout and blend', async ({ page }) => {
  const failures = await page.evaluate(async () => {
    const { loadModel, RigPlayer, CanvasRenderer } = window.probePlayerDomBlitter376Perf;
    const assets = await loadModel({ modelUrl: '/rigs/duo/skeleton.model.json' });
    const root = document.createElement('div');
    const errors: string[] = [];
    const make = () => new RigPlayer(root, assets, { mode: 'canvas' });
    const pixels = (canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let player = make();
    try {
      player.play('shift', { loop: false });
      player.seek(0);
      player.draw();
      const renderer = player.renderer;
      if (!(renderer instanceof CanvasRenderer)) throw Error('Expected canvas mode');
      const geometry = JSON.stringify(player.posedFrame());
      const reference = pixels(renderer.canvas);
      const same = () => {
        const data = pixels(root.querySelector('canvas')!);
        return data.length === reference.length && data.every((v, i) => v === reference[i]);
      };
      if (renderer.backendActive !== 'webgl' || !reference.some(v => v)) errors.push('control');
      player.seek(0.5);
      player.draw();
      if (same()) errors.push('dark');
      player.seek(0);
      const frame = player.posedFrame();
      for (const slot of frame.order) {
        delete slot.dark;
        slot.blend = 'Multiply';
      }
      renderer.render(frame);
      if (same()) errors.push('stride and blend');
      player.mode = 'dom';
      player.draw();
      if (!root.querySelector('img') || !root.querySelector('canvas')) errors.push('swap to DOM');
      player.mode = 'canvas';
      player.draw();
      if (!same() || JSON.stringify(player.posedFrame()) !== geometry) errors.push('swap to canvas');
      player.dispose();
      if (root.childElementCount) errors.push('dispose');
      player = make();
      player.play('shift', { loop: false });
      player.seek(0);
      player.draw();
      if (!same()) errors.push('recreate');
      return errors;
    } finally { player.dispose(); assets.dispose(); }
  });
  expect(failures).toEqual([]);
});

test('equal-size dirty uploads reuse the view and retain only matching GL state', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { loadModel, RigPlayer, DomRenderer } = window.probePlayerDomBlitter376Perf;
    const assets = await loadModel({ modelUrl: '/rigs/named/skeleton.model.json' });
    const player = new RigPlayer(document.createElement('div'), assets);
    const renderer = new DomRenderer(document.createElement('div'), assets.regionImages, assets.pageImages);
    const proto = WebGLRenderingContext.prototype;
    const names = ['uniform2f', 'blendFunc', 'blendFuncSeparate', 'vertexAttribPointer', 'bufferSubData', 'texImage2D'] as const;
    const originals = names.map(name => Object.getOwnPropertyDescriptor(proto, name)!);
    const calls: string[] = [];
    const uploads: ArrayBufferView[] = [];
    const contents: number[] = [];
    try {
      player.play('tilt');
      player.seek(1.2);
      const mesh = player.posedFrame().order.find(slot => slot.kind === 'mesh')!;
      renderer.render({ order: [mesh] });
      names.forEach((name, i) => Object.defineProperty(proto, name, {
        ...originals[i],
        value(this: WebGLRenderingContext, ...args: unknown[]) {
          calls.push(name);
          if (name === 'bufferSubData') {
            const view = args[2] as Float32Array;
            uploads.push(view);
            contents.push(view[2]);
          }
          return Reflect.apply(originals[i].value, this, args);
        },
      }));
      renderer.render({ order: [{ ...mesh, uvs: mesh.uvs.map((v, i) => i % 2 ? v : 1 - v) }] });
      renderer.render({ order: [mesh] });
      const repeated = calls.splice(0);
      const reused = uploads.length === 2 && uploads[0] === uploads[1] && contents[0] !== contents[1];
      renderer.pixelRatio = 1.5;
      renderer.render({ order: [mesh] });
      const resized = calls.splice(0);
      renderer.render({ order: [
        { ...mesh, slot: 'other', pma: !mesh.pma },
        { ...mesh, slot: 'again' },
      ] });
      return { repeated, reused, scale: resized.includes('uniform2f'), uploads: calls.filter(n => n === 'texImage2D').length };
    } finally {
      names.forEach((name, i) => Object.defineProperty(proto, name, originals[i]));
      renderer.dispose();
      player.dispose();
      assets.dispose();
    }
  });
  expect(result).toEqual({ repeated: ['bufferSubData', 'bufferSubData'], reused: true, scale: true, uploads: 2 });
});

test('held runtime draws observe in-place colour changes, dynamic filters and a failed predicate', async ({ page }) => {
  const failures = await page.evaluate(async () => {
    const { loadModel, RigPlayer } = window.probePlayerDomBlitter376Perf;
    const assets = await loadModel({ modelUrl: '/rigs/turned/skeleton.model.json' });
    const root = document.createElement('div');
    const player = new RigPlayer(root, assets, { meshBackend: 'canvas2d' });
    const errors: string[] = [];
    try {
      player.play('hold');
      player.draw();
      const before = player.posedFrame();
      const [first, second] = root.querySelectorAll('img');
      if (player.poser !== 'runtime' || !second) throw Error('Expected two runtime regions');
      const box = JSON.stringify(player.bounds());
      player.color[3] = 0.5;
      player.draw();
      if (first.style.opacity !== '0.5' || before.order[0].tint[3] !== 1 || player.posedFrame().order[0].tint[3] !== 0.5) {
        errors.push('colour or retained snapshot');
      }
      player.slots = [];
      player.draw();
      if (player.bounds() !== null || first.style.display !== 'none') errors.push('empty selection');
      player.slots = null;
      if (JSON.stringify(player.bounds()) !== box || box === 'null') errors.push('bounds');
      let visible = 's';
      const failure = Error('predicate failure');
      player.slots = name => {
        if (visible === 'throw' && name === 'r') throw failure;
        return name === visible;
      };
      player.draw();
      if (first.style.display || second.style.display !== 'none') errors.push('first selection');
      visible = 'throw';
      try { player.draw(); errors.push('missing throw'); } catch (error) { if (error !== failure) throw error; }
      visible = 'r';
      player.draw();
      if (first.style.display !== 'none' || second.style.display) errors.push('selection recovery');
      visible = 's';
      player.draw();
      if (first.style.display || second.style.display !== 'none') errors.push('changed predicate');
      return errors;
    } finally { player.dispose(); assets.dispose(); }
  });
  expect(failures).toEqual([]);
});

test('a rigid slot refreshes a replaced source, inverse box and transform independently', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { loadModel, RigPlayer, DomRenderer } = window.probePlayerDomBlitter376Perf;
    const assets = await loadModel({ modelUrl: '/rigs/named/skeleton.model.json' });
    const player = new RigPlayer(document.createElement('div'), assets);
    const root = document.createElement('div');
    const images = new Map(assets.regionImages);
    const renderer = new DomRenderer(root, images, assets.pageImages);
    try {
      player.play('tilt');
      const region = player.posedFrame().order.find(slot => slot.kind === 'region')!;
      const src = images.get(region.region)!;
      const clip = { polygon: [-250, 50, -100, 50, -100, 150], inverse: true, convex: true };
      const draw = (corners = region.corners) => renderer.render({ order: [{ ...region, corners, clip }] });
      draw();
      const image = root.querySelector('img')!;
      const path = image.style.clipPath;
      const url = assets.pageImages.get(region.page)!.src;
      images.set(region.region, { ...src, url });
      draw();
      const replaced = image.src === url && url !== src.url && renderer.clipWriteCount === 0;
      images.set(region.region, { ...src, url, width: src.width * 2 });
      draw();
      const resized = image.width === 2 * src.width && !!path && path !== image.style.clipPath;
      const matrix = image.style.transform;
      const previous = image.style.clipPath;
      const moved = region.corners.map((v, i) => i % 2 ? v : v + 15);
      draw(moved);
      const translated = image.style.transform !== matrix && image.style.clipPath !== previous;
      draw(moved);
      return { replaced, resized, translated, writes: renderer.clipWriteCount };
    } finally { renderer.dispose(); player.dispose(); assets.dispose(); }
  });
  expect(result).toEqual({ replaced: true, resized: true, translated: true, writes: 0 });
});
