import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

// Keep private probes in this spec. Bundle the checkout once per worker without
// writing to dist, which the demo server is already serving.
declare global {
  interface Window {
    probeSeekClipSlotEdges: typeof import('../src/DomRenderer') & typeof import('../src/posedFrame') &
      typeof import('../src/player') & typeof import('./rigFrames');
  }
}

let bundle: string;
test.beforeAll(async () => {
  const entry = resolve('tests/probe-edges-entry.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'probe-edges',
      resolveId: id => id === entry ? entry : undefined,
      load: id => id === entry ? [
        'export * from "../src/DomRenderer.ts";',
        'export * from "../src/posedFrame.ts";',
        'export * from "../src/player.ts";',
        'export * from "./rigFrames.ts";',
      ].join('\n') : undefined,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'probeSeekClipSlotEdges' } },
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


for (const tracks of [false, true]) {
  test(`cloth retains snapshots and resets physics on repeated zero seeks (tracks=${tracks})`, async ({ page }) => {
    const result = await page.evaluate(async tracks => {
      const { RigPlayer, loadRig } = window.probeSeekClipSlotEdges;
      const assets = await loadRig('cloth', { regions: 'none' });
      const root = document.createElement('div');
      const player = new RigPlayer(root, assets, { mode: 'canvas', tracks });
      const control = new RigPlayer(root, assets, { mode: 'canvas', tracks });
      try {
        player.play('hang');
        control.play('hang');
        const zero = JSON.stringify(control.posedFrame());
        for (let i = 0; i < 15; i++) control.advance(1 / 60);
        const advanced = JSON.stringify(control.posedFrame());
        player.seek(0.25);
        const held = player.posedFrame();
        const original = JSON.stringify(held);
        player.seek(1);
        const moved = JSON.stringify(player.posedFrame()) !== original;
        player.seek(0.125);
        const stable = JSON.stringify(held) === original;
        const resets = [0, 0, 0].map(t => {
          player.seek(t);
          return JSON.stringify(player.posedFrame()) === zero;
        });
        for (let i = 0; i < 15; i++) player.advance(1 / 60);
        return { moved, stable, resets, active: advanced !== zero,
          replay: JSON.stringify(player.posedFrame()) === advanced };
      } finally {
        player.dispose();
        control.dispose();
        assets.dispose();
      }
    }, tracks);
    expect(result).toEqual({ moved: true, stable: true, resets: [true, true, true], active: true, replay: true });
  });
}

test('a refused seek during a mix leaves the current pose and generation intact', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { RigPlayer, loadRig } = window.probeSeekClipSlotEdges;
    const assets = await loadRig('figure', { regions: 'none' });
    const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', tracks: true });
    try {
      player.play('walk');
      player.seek(0.25);
      player.play('bare', { mix: 0.5 });
      player.advance(0.125);
      const before = JSON.stringify(player.posedFrame());
      const generation = player.generation;
      let refusal = '';
      try { player.seek(0); } catch (error) { refusal = String(error); }
      return { refusal, unchanged: generation === player.generation && before === JSON.stringify(player.posedFrame()) };
    } finally {
      player.dispose();
      assets.dispose();
    }
  });
  expect(result.refusal).toContain('after a mix');
  expect(result.unchanged).toBe(true);
});

for (const [shape, polygon] of [
  ['two points', [0, 0, 1, 1]],
  ['collapsed triangle', [0, 0, 1, 1, 2, 2]],
  ['crossing with unequal lobes', [0, 0, 4, 4, 0, 4, 2, 0]],
] as const) {
  test(`${shape} releases the previous root clip and permits a valid redraw`, async ({ page }) => {
    const result = await page.evaluate(async polygon => {
      const { loadRig, frameAt, rigidOnly, DomRenderer } = window.probeSeekClipSlotEdges;
      const assets = await loadRig('figure');
      const root = document.createElement('div');
      const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
      try {
        const frame = rigidOnly(frameAt(assets, 'window', 0.5));
        const clip = frame.order[0]?.clip;
        if (!clip) throw new Error('Missing window clip');
        const invalid = { ...clip, polygon: [...polygon] };
        renderer.render(frame);
        const before = root.style.clipPath;
        renderer.render({ order: frame.order.map(slot => ({ ...slot, clip: invalid })) });
        const counts = [renderer.clipCount, renderer.clipSkipCount];
        const cleared = root.style.clipPath === '' &&
          [...root.querySelectorAll<HTMLElement>('img, canvas')].every(el => !el.style.clipPath);
        renderer.render(frame);
        return { counts, cleared, restored: before !== '' && root.style.clipPath === before };
      } finally {
        renderer.dispose();
        assets.dispose();
      }
    }, polygon);
    expect(result).toEqual({ counts: [0, 1], cleared: true, restored: true });
  });
}

for (const end of [null, 'clip_inner'] as const) {
  test(`nested clip at outer end ${end ?? 'null'} uses the correct polygon`, async ({ page }) => {
    const result = await page.evaluate(async end => {
      const { loadRig, poseAt, clipCover } = window.probeSeekClipSlotEdges;
      const assets = await loadRig('figure', { regions: 'none' });
      try {
        const { pose } = poseAt(assets, 'nested', 0.5);
        const outer = pose.clips.find(c => c[0] === 'clip');
        const inner = pose.clips.find(c => c[0] === 'clip_inner');
        if (!outer || !inner) throw new Error('Missing nested clips');
        const cover = clipCover({ ...pose, clips: [[outer[0], outer[1], end, outer[3]], inner] }, new Set(['root']));
        const first = cover.get('shadow');
        const next = cover.get('leg_b');
        return { outer: first?.polygon === outer[3], shared: first === next,
          inner: next?.polygon === inner[3], inclusive: cover.get('hand_f') === next,
          startsExcluded: !cover.has('clip') && !cover.has('clip_inner') };
      } finally {
        assets.dispose();
      }
    }, end);
    expect(result).toEqual({ outer: true, shared: end === null, inner: end !== null,
      inclusive: true, startsExcluded: true });
  });
}

test('set swaps reuse rigid nodes, replace a changed tier and restore hidden slots', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.probeSeekClipSlotEdges;
    const assets = await loadRig('sets-packed');
    const root = document.createElement('div');
    const player = new RigPlayer(root, assets, { meshBackend: 'canvas2d' });
    function node(slot: string) {
      const z = player.posedFrame().order.find(s => s.slot === slot)?.z;
      const el = [...root.querySelectorAll<HTMLElement>('img, canvas')].find(e => e.style.zIndex === String(z));
      if (!el) throw new Error(`Missing node for ${slot}`);
      return el;
    }
    try {
      player.setSet(null);
      player.draw();
      const face = node('face');
      const prop = node('prop');
      const src = prop.getAttribute('src');
      player.setSet('smile');
      player.draw();
      const mesh = node('face');
      const swapped = node('prop') === prop && prop.getAttribute('src') !== src;
      const replaced = mesh.tagName === 'CANVAS' && !root.contains(face);
      player.setSet('wink');
      player.draw();
      const hidden = root.contains(prop) && prop.style.display === 'none' &&
        player.slotIdentity().slots.find(s => s.slot === 'prop')?.reason === 'set-hide';
      const rigid = node('face').tagName === 'IMG' && !root.contains(mesh);
      player.setSet(null);
      player.draw();
      return { swapped, replaced, hidden, rigid, restored: node('prop') === prop &&
        prop.style.display !== 'none' && prop.getAttribute('src') === src };
    } finally {
      player.dispose();
      assets.dispose();
    }
  });
  expect(result).toEqual({ swapped: true, replaced: true, hidden: true, rigid: true, restored: true });
});

test('draw order moves existing nodes and double disposal leaves a fresh renderer independent', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.probeSeekClipSlotEdges;
    const assets = await loadRig('draw');
    const root = document.createElement('div');
    const first = new RigPlayer(root, assets, { skin: 'base' });
    try {
      first.play('reorder');
      first.draw();
      const nodes = [...root.querySelectorAll<HTMLElement>('img, canvas')];
      const at = (slot: string) => String(first.posedFrame().order.find(s => s.slot === slot)?.z);
      const base = nodes.find(n => n.style.zIndex === at('base_mul'));
      const ink = nodes.find(n => n.style.zIndex === at('ink_mul'));
      if (!base || !ink) throw new Error('Missing multiply pair');
      const before = [base.style.zIndex, ink.style.zIndex];
      first.seek(0.75);
      first.draw();
      const reversed = root.contains(base) && root.contains(ink) &&
        base.style.zIndex === before[1] && ink.style.zIndex === before[0];
      first.dispose();
      first.dispose();
      const empty = !root.querySelector('img, canvas');
      const second = new RigPlayer(root, assets, { skin: 'base' });
      try {
        second.play('reorder');
        second.draw();
        const fresh = [...root.querySelectorAll<HTMLElement>('img, canvas')];
        return { reversed, empty, independent: fresh.length === nodes.length && fresh.every(n => !nodes.includes(n)) };
      } finally {
        second.dispose();
      }
    } finally {
      assets.dispose();
    }
  });
  expect(result).toEqual({ reversed: true, empty: true, independent: true });
});
