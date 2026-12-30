import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

declare global {
  interface Window {
    probeEdges: typeof import('../src/DomTexture') & typeof import('../src/dom-renderer/canvas-raster') &
      typeof import('./rigFrames') & Pick<typeof import('../src/index'), 'RigPlayer'>;
  }
}

// The harness exposes complete probes. Bundle private inputs in memory to
// exercise individual boundaries without changing its public surface.
let bundle: string;
test.beforeAll(async () => {
  const entry = resolve('tests/probe-edges-entry.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'probe-edges',
      resolveId: id => id === entry ? entry : undefined,
      load: id => id === entry ? [
        'export * from "../src/DomTexture.ts";',
        'export * from "../src/dom-renderer/canvas-raster.ts";',
        'export * from "./rigFrames.ts";',
        'export { RigPlayer } from "../src/index.ts";',
      ].join('\n') : undefined,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'probeEdges' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result) || result.output[0].type !== 'chunk') throw new Error('Missing probe bundle');
  bundle = result.output[0].code;
});

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.addScriptTag({ content: bundle });
});

for (const [label, input, expected] of [
  ['rounds half up and clamps excess', [1, 3, 7, 6], [43, 128, 255, 6]],
  ['clears invisible RGB', [255, 17, 3, 0], [0, 0, 0, 0]],
  ['preserves opaque channels', [1, 127, 254, 255], [1, 127, 254, 255]],
] as const) {
  test('PMA ' + label, async ({ page }) => {
    // Supply exact decoded bytes and inspect the write before canvas storage
    // quantizes low-alpha values or silently clears transparent pixels.
    expect(await page.evaluate(async rgba => {
      const image = new Image();
      image.src = document.createElement('canvas').toDataURL();
      await image.decode();
      const proto = CanvasRenderingContext2D.prototype;
      const { getImageData, putImageData } = proto;
      let written: number[] = [];
      try {
        proto.getImageData = () => new ImageData(new Uint8ClampedArray(rgba), 1, 1);
        proto.putImageData = pixels => { written = [...pixels.data]; };
        window.probeEdges.straightAlphaSource(image, true);
        return written;
      } finally {
        proto.getImageData = getImageData;
        proto.putImageData = putImageData;
      }
    }, [...input])).toEqual(expected);
  });
}

test('one PMA derivation serves both renderers and the cut', async ({ page }) => {
  const result = await page.evaluate(() => window.rigPlayHarness.pmaDerivationProbe());
  expect(result.backendsActive).toEqual(['canvas2d', 'webgl']);
  expect(result.meshesDrawn).toHaveLength(2);
  for (const count of result.meshesDrawn) expect(count).toBeGreaterThan(0);
  expect(result.straightDerivations).toBe(0);
  expect(result.pmaDerivations).toBe(1);
});

for (const [label, xy, uv] of [
  ['collapsed destination', [1, 1, 1, 1, 1, 1], [0, 0, 8, 0, 0, 8]],
  ['collinear texture points', [0, 0, 8, 0, 0, 8], [0, 0, 2, 2, 4, 4]],
  ['UVs beyond the page', [0, 0, 8, 0, 0, 8], [-24, 24, -16, 24, -24, 32]],
] as const) {
  test('mesh skips ' + label + ' and draws the next triangle', async ({ page }) => {
    expect(await page.evaluate(({ xy, uv }) => {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 8;
      tile.getContext('2d')!.fillRect(0, 0, 8, 8);
      const good = [0, 0, 8, 0, 0, 8];
      return (['page', 'triangle'] as const).map(mode => {
        const ctx = (tile.cloneNode() as HTMLCanvasElement).getContext('2d')!;
        const draw = (p: readonly number[], t: readonly number[]) => {
          window.probeEdges.drawTexturedTriangle(ctx, tile, 1, mode,
            p[0], p[1], t[0], t[1], p[2], p[3], t[2], t[3], p[4], p[5], t[4], t[5]);
          return ctx.getImageData(0, 0, 8, 8).data.some(v => v !== 0);
        };
        return [draw(xy, uv), draw(good, good)];
      });
    }, { xy, uv })).toEqual([[false, true], [false, true]]);
  });
}

test('weighted flame collapses at zero scale without mutating a retained frame', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { RigPlayer, loadRig } = window.probeEdges;
    const assets = await loadRig('glow');
    const player = new RigPlayer(document.createElement('div'), assets, { meshBackend: 'canvas2d' });
    try {
      player.play('burn');
      player.pause();
      const flame = () => {
        const slot = player.posedFrame(['flame']).order[0];
        if (slot.kind !== 'mesh') throw new Error('Expected a weighted flame');
        return slot.vertices;
      };
      const held = flame();
      const before = [...held];
      player.adjust = bones => {
        const root = bones.bone('root');
        root.scaleX = root.scaleY = 0;
      };
      const collapsed = flame();
      return { before, held: [...held], collapsed: [...collapsed] };
    } finally {
      player.dispose();
      assets.dispose();
    }
  });
  expect(new Set(result.before).size).toBeGreaterThan(2);
  expect(result.held).toEqual(result.before);
  expect(result.collapsed).toHaveLength(result.before.length);
  expect(result.collapsed.every(value => value === 0)).toBe(true);
});

test('mutable input topology is copied, frozen and keyed by value', async ({ page }) => {
  expect(await page.evaluate(() => window.rigPlayHarness.posedFrameInputContractProbe())).toMatchObject({
    cloneInputFrozen: false, mutableFallbackFrozen: true, fallbackIsCopy: true,
    clonedInputsKeptByRef: 0, mutableRefReused: true, changedTopologyNewRef: true,
    reorderedSlotsDiffs: 0, reorderedRegionsDiffs: 0,
  });
});

test('absent skin attachment disappears again after a skin round trip', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { RigPlayer, loadRig } = window.probeEdges;
    const assets = await loadRig('figure');
    const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
    try {
      player.play('walk');
      player.pause();
      return [undefined, 'alt', undefined].map(skin => {
        player.skin = skin;
        const identity = player.slotIdentity();
        const row = identity.slots.find(s => s.slot === 'emblem')!;
        const frame = player.posedFrame(['emblem']);
        return [identity.generation === frame.generation, row.attachment, row.reason, frame.order.length];
      });
    } finally {
      player.dispose();
      assets.dispose();
    }
  })).toEqual([[true, null, 'no-attachment', 0], [true, 'emblem', null, 1], [true, null, 'no-attachment', 0]]);
});
