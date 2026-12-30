import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

// Keep private probes in this spec. Bundle the checkout once per worker without
// writing to dist, which the demo server is already serving.
declare global {
  interface Window {
    frameEdges: typeof import('../src/DomTexture') & typeof import('../src/posedFrame') &
      typeof import('../src/player') & typeof import('./rigFrames');
  }
}

let bundle: string;
test.beforeAll(async () => {
  const entry = resolve('tests/frame-edges-entry.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'frame-edges',
      resolveId: id => id === entry ? entry : undefined,
      load: id => id === entry ? [
        'export * from "../src/DomTexture.ts";',
        'export * from "../src/posedFrame.ts";',
        'export * from "../src/player.ts";',
        'export * from "./rigFrames.ts";',
      ].join('\n') : undefined,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'frameEdges' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result)) throw new Error('Missing browser bundle');
  const chunk = result.output[0];
  if (chunk.type !== 'chunk') throw new Error('Missing frame probe');
  bundle = chunk.code;
});

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.addScriptTag({ content: bundle });
});

for (const fault of ['empty', 'short', 'nonfinite', 'missing order', 'missing row'] as const) {
  test(`a drawn region with ${fault} data is refused by slot name`, async ({ page }) => {
    const message = await page.evaluate(async fault => {
      const { loadRig, poseAt, frameSource, frameOf } = window.frameEdges;
      const assets = await loadRig('turned');
      try {
        const { doc, parsed } = assets.document as import('../src/loadModel').ReadDocument;
        const source = frameSource(doc, parsed);
        const { pose } = poseAt(assets, 'hold', 0);
        const valid = frameOf(source, pose);
        if (!valid.order.some(s => s.slot === 's' && s.kind === 'region')) throw new Error('Missing control region');
        const drawn = pose.drawn.map(d => {
          if (d.slot !== 's') return d;
          const vertices = [...d.vertices];
          if (fault === 'empty') vertices.length = 0;
          if (fault === 'short') vertices.pop();
          if (fault === 'nonfinite') vertices[0] = Infinity;
          return { ...d, vertices };
        });
        const drawOrder = pose.drawOrder.filter(s => fault !== 'missing order' || s !== 's');
        const slots = pose.slots.filter(row => fault !== 'missing row' || row[0] !== 's');
        try { frameOf(source, { ...pose, drawn, slots, drawOrder }); }
        catch (error) { return String(error); }
        return 'accepted';
      } finally { assets.dispose(); }
    }, fault);
    expect(message).toContain('slot "s"');
  });
}

test('filtering removes draws while transparent clipped slots retain their original depth', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { loadRig, poseAt, frameSource, frameOf } = window.frameEdges;
    const assets = await loadRig('figure');
    try {
      const { doc, parsed } = assets.document as import('../src/loadModel').ReadDocument;
      const source = frameSource(doc, parsed);
      const { pose, frame } = poseAt(assets, 'mask', 0.6);
      const clipped = frame.order.find(s => s.clip)!;
      const transparent = frameOf(source, pose, [1, 1, 1, 0]).order.find(s => s.slot === clipped.slot)!;
      const hidden = frameOf(source, pose, undefined, s => s !== clipped.slot);
      return {
        alpha: transparent.tint[3], clipped: Boolean(transparent.clip),
        depth: transparent.z === pose.drawOrder.indexOf(clipped.slot),
        removed: !hidden.order.some(s => s.slot === clipped.slot) && hidden.order.length === frame.order.length - 1,
        empty: frameOf(source, pose, undefined, () => false).order,
      };
    } finally { assets.dispose(); }
  });
  expect(result).toEqual({ alpha: 0, clipped: true, depth: true, removed: true, empty: [] });
});

test('retained geometry survives advance and rapid track replacement', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.frameEdges;
    const assets = await loadRig('figure');
    const player = new RigPlayer(document.createElement('div'), assets);
    try {
      player.play('walk');
      const held = player.posedFrame();
      const before = JSON.stringify(held);
      player.advance(0.25);
      const moved = JSON.stringify(player.posedFrame()) !== before;
      for (const name of ['mask', 'nudge', 'walk']) player.play(name);
      return [moved, JSON.stringify(held) === before, player.time, JSON.stringify(player.posedFrame()) === before];
    } finally { player.dispose(); assets.dispose(); }
  });
  expect(result).toEqual([true, true, 0, true]);
});

test('seek before play refuses, nonpositive steps hold and double disposal clears the root', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.frameEdges;
    const assets = await loadRig('figure');
    const root = document.body.appendChild(document.createElement('div'));
    const player = new RigPlayer(root, assets);
    try {
      let refusal = '';
      try { player.seek(0); } catch (error) { refusal = String(error); }
      player.play('walk');
      player.advance(0.25);
      player.draw();
      const before = JSON.stringify(player.posedFrame());
      player.advance(0);
      player.advance(-1);
      const held = player.time === 0.25 && before === JSON.stringify(player.posedFrame());
      const drew = root.childElementCount > 0;
      player.dispose();
      player.dispose();
      return { refusal, held, drew, remaining: root.childElementCount };
    } finally { assets.dispose(); root.remove(); }
  });
  expect(result).toEqual({ refusal: expect.stringContaining('seek before play'), held: true, drew: true, remaining: 0 });
});

test('a zero-duration clip keeps its pose after a negative step and a seek', async ({ page }) => {
  await page.route('**/turned/skeleton.model.json', async route => {
    const response = await route.fetch();
    const model: { animations: { duration: number; slots: unknown[] }[] } = await response.json();
    for (const clip of model.animations) {
      clip.duration = 0;
      clip.slots = [];
    }
    await route.fulfill({ response, json: model });
  });
  expect(await page.evaluate(async () => {
    const { RigPlayer, loadRig } = window.frameEdges;
    const assets = await loadRig('turned');
    // Binary-exact replay steps isolate clip duration from clock accumulation.
    const player = new RigPlayer(document.createElement('div'), assets, { seekStep: 0.125 });
    try {
      player.play('hold');
      const initial = player.posedFrame();
      player.advance(-1);
      const start = player.time;
      player.seek(1);
      return [player.entry()?.duration, start, player.time, initial.order.length, JSON.stringify(initial) === JSON.stringify(player.posedFrame())];
    } finally { player.dispose(); assets.dispose(); }
  })).toEqual([0, 0, 1, 2, true]);
});

for (const alpha of [0, 1, 128, 255]) {
  test(`PMA conversion preserves alpha ${alpha} and saturates excess red exactly once`, async ({ page }) => {
    const result = await page.evaluate(async alpha => {
      const { straightAlphaSource } = window.frameEdges;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d')!;
      const pixel = ctx.createImageData(1, 1);
      pixel.data.set([alpha === 128 ? 160 : 255, 0, 0, alpha]);
      ctx.putImageData(pixel, 0, 0);
      const image = new Image();
      image.src = canvas.toDataURL();
      await image.decode();
      const derived = straightAlphaSource(image, true);
      ctx.clearRect(0, 0, 1, 1);
      ctx.drawImage(derived, 0, 0);
      return {
        rgba: [...ctx.getImageData(0, 0, 1, 1).data],
        straight: straightAlphaSource(image, false) === image,
        cached: derived !== image && straightAlphaSource(image, true) === derived,
      };
    }, alpha);
    expect(result).toEqual({ rgba: [alpha ? 255 : 0, 0, 0, alpha], straight: true, cached: true });
  });
}
