import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

declare global {
  interface Window {
    probeTracksCutEnv372Edges: typeof import('./probes/cut-concurrency/atlas') &
      typeof import('./probes/cut-concurrency/trap') & typeof import('./probes/images') &
      Pick<typeof import('./probes/cutRule'), 'pageLayoutOf'> & Pick<typeof import('./rigFrames'), 'loadRig'> &
      Pick<typeof import('../src/index'), 'RigPlayer' | 'unpackRegions' | 'revokeRegions'>;
  }
}

// The harness exposes complete probes. Bundle private inputs in memory to
// exercise individual boundaries without changing its public surface.
let bundle: string;
test.beforeAll(async () => {
  const entry = resolve('tests/probe-tracks-cut-env-372-edges-entry.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'probe-tracks-cut-env-372-edges',
      resolveId: id => id === entry ? entry : undefined,
      load: id => id === entry ? [
        'export * from "./probes/cut-concurrency/atlas";',
        'export * from "./probes/cut-concurrency/trap";',
        'export * from "./probes/images";',
        'export { pageLayoutOf } from "./probes/cutRule";',
        'export { loadRig } from "./rigFrames";',
        'export { RigPlayer, unpackRegions, revokeRegions } from "../src/index";',
      ].join('\n') : undefined,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'probeTracksCutEnv372Edges' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result) || result.output[0].type !== 'chunk') throw new Error('Missing probe bundle');
  bundle = result.output[0].code;
});

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.addScriptTag({ content: bundle });
});

test('mixing out an empty upper track leaves the base running', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.probeTracksCutEnv372Edges;
    const assets = await loadRig('figure');
    const p = new RigPlayer(document.createElement('div'), assets);
    try {
      p.play('walk');
      p.clear(2, { mix: 0.125 });
      p.advance(0.25);
      return [p.entry()?.animation, p.time, p.entry(1), p.entry(2)?.animation ?? null];
    } finally {
      p.dispose();
      assets.dispose();
    }
  })).toEqual(['walk', 0.25, null, null]);
});

test('replacement during a mix restarts only the upper clock', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.probeTracksCutEnv372Edges;
    const assets = await loadRig('figure');
    const p = new RigPlayer(document.createElement('div'), assets, { tracks: true });
    try {
      p.play('walk');
      p.play('nudge', { track: 1, mix: 0.5 });
      p.advance(0.125);
      p.play('bare', { track: 1, mix: 0.25 });
      p.advance(0.0625);
      return [p.entry()?.trackTime, p.entry(1)?.animation, p.entry(1)?.trackTime];
    } finally {
      p.dispose();
      assets.dispose();
    }
  })).toEqual([0.1875, 'bare', 0.0625]);
});

test('zero and full weight remove and restore the badge translation', async ({ page }) => {
  const sample = await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.probeTracksCutEnv372Edges;
    const assets = await loadRig('figure');
    const p = new RigPlayer(document.createElement('div'), assets, { tracks: true });
    const badge = () => [p.bone('badge').x, p.bone('badge').y];
    try {
      p.play('bare');
      const base = badge();
      p.play('nudge', { track: 1, alpha: 0 });
      const zero = badge();
      p.setAlpha(1, 1);
      const full = badge();
      p.setAlpha(1, 0);
      return { base, zero, full, reset: badge() };
    } finally {
      p.dispose();
      assets.dispose();
    }
  });
  expect(sample.zero).toEqual(sample.base);
  expect(sample.reset).toEqual(sample.base);
  expect(Math.hypot(...sample.full.map((v, i) => v - sample.base[i]))).toBeCloseTo(13);
});

test('a later failed cut drains and revokes the other in-flight cut', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { paintAtlas, installCutTrap, trackObjectUrls, unpackRegions, alive } = window.probeTracksCutEnv372Edges;
    const atlas = await paintAtlas('p.png\nsize: 8, 4\na\nbounds: 0, 0, 4, 4\nb\nbounds: 4, 0, 4, 4\n', {});
    const trap = installCutTrap({ kind: 'failOne', nullAt: 1 });
    try {
      const { result, created, revoked } = await trackObjectUrls(async () => {
        const pending = unpackRegions(atlas.layout, atlas.pageImages).then(() => '', (e: Error) => e.message);
        await trap.nulled;
        const held = trap.inFlight();
        trap.release();
        return { held, message: await pending };
      });
      return { ...result, order: trap.snapshot().deliveryOrder, dead: Object.values(await alive(created)), revoked };
    } finally {
      trap.restore();
      for (const url of atlas.pageUrls) URL.revokeObjectURL(url);
    }
  });
  expect(result.revoked).toHaveLength(1);
  expect(result).toMatchObject({ held: 1, message: 'toBlob failed', order: [1, 0], dead: [false] });
});

test('identical cuts keep one map entry and release the shadowed URL', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { paintAtlas, trackObjectUrls, unpackRegions, revokeRegions, alive } = window.probeTracksCutEnv372Edges;
    const atlas = await paintAtlas('p.png\nsize: 8, 4\n' + 'a\nbounds: 0, 0, 4, 4\n'.repeat(2), {});
    try {
      const { result, created } = await trackObjectUrls(() => unpackRegions(atlas.layout, atlas.pageImages));
      try {
        const live = await alive(created);
        return [[...result.keys()], Object.values(live).filter(Boolean).length, live[result.get('a')!.url]];
      } finally {
        revokeRegions(result);
      }
    } finally {
      for (const url of atlas.pageUrls) URL.revokeObjectURL(url);
    }
  })).toEqual([['a'], 1, true]);
});

test('disposing assets during a second unpack frees only the original cut', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { loadRig, pageLayoutOf, installCutTrap, unpackRegions, revokeRegions, alive } = window.probeTracksCutEnv372Edges;
    const assets = await loadRig('figure-packed');
    const [name, { url: old }] = [...assets.regionImages][0];
    const trap = installCutTrap({ kind: 'immediate' });
    try {
      const pending = unpackRegions(pageLayoutOf(assets), assets.pageImages);
      const busy = trap.inFlight() > 0;
      assets.dispose();
      const next = await pending;
      const fresh = next.get(name)!.url;
      const live = await alive([old, fresh]);
      revokeRegions(next);
      return [busy, live[old], live[fresh], (await alive([fresh]))[fresh]];
    } finally {
      trap.restore();
      assets.dispose();
    }
  })).toEqual([true, false, true, false]);
});

for (const dt of [0, -1]) {
  test('cloth holds its pose and clock at dt = ' + dt, async ({ page }) => {
    const sample = await page.evaluate(async step => {
      const { loadRig, RigPlayer } = window.probeTracksCutEnv372Edges;
      const assets = await loadRig('cloth');
      const p = new RigPlayer(document.createElement('div'), assets);
      try {
        p.play('hang');
        p.advance(0.125);
        const read = () => [p.time, p.bone('tip').x, p.bone('tip').y];
        const before = read();
        p.advance(step);
        return { before, after: read() };
      } finally {
        p.dispose();
        assets.dispose();
      }
    }, dt);
    expect(sample.before[0]).toBe(0.125);
    expect(sample.after).toEqual(sample.before);
  });
}

test('large step clamps nonloop animation time and leaves a second clock alone', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.probeTracksCutEnv372Edges;
    const assets = await loadRig('cloth');
    const a = new RigPlayer(document.createElement('div'), assets);
    const b = new RigPlayer(document.createElement('div'), assets);
    try {
      a.play('hang', { loop: false });
      b.play('hang');
      b.advance(0.125);
      const duration = a.entry()!.duration;
      a.advance(duration + 8);
      return [a.time - duration, a.entry()!.animationTime === duration, Number.isFinite(a.bone('tip').x), b.time];
    } finally {
      a.dispose();
      b.dispose();
      assets.dispose();
    }
  })).toEqual([8, true, true, 0.125]);
});

test('omitted motion and environment fields preserve the standing weather', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { loadRig, RigPlayer } = window.probeTracksCutEnv372Edges;
    const assets = await loadRig('cloth');
    const p = new RigPlayer(document.createElement('div'), assets);
    try {
      p.moved({});
      p.environment({ wind: [2, -1] });
      p.play('hang');
      p.moved({});
      const partial = p.environment({});
      p.environment({ gravity: [1, 2] });
      return [partial, p.environment(), p.environment(null)];
    } finally {
      p.dispose();
      assets.dispose();
    }
  })).toEqual([
    { wind: [2, -1], gravity: [0, 1] },
    { wind: [2, -1], gravity: [1, 2] },
    { wind: [1, 0], gravity: [0, 1] },
  ]);
});
