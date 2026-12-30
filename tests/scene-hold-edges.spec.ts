import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { enter, leave, opts, phase, phaseOpts, registerHarness, trace } from './scene-hold/harness.js';
import { checkPhaseView, plantPhaseFixture } from './scene-hold/phase-fixture.js';

test.describe('scene hold boundaries', () => {
  registerHarness();

  test('rejects non-positive and non-finite transition times before mounting', async ({ page }) => {
    for (const transitionMs of [0, -1, NaN, Infinity, -Infinity]) {
      await expect(trace(page, { ...opts, transitionMs }, [{}])).rejects.toThrow('transitionMs must be positive and finite');
    }
    expect(await page.locator('#stage canvas').count()).toBe(0);
  });

  test('clamps out-of-viewport phase input to both authored extrema', async ({ page }) => {
    const input = await plantPhaseFixture(page);
    const [left, right] = await trace(page, { ...opts, ...input, ...phaseOpts }, [
      { ...enter, pointer: { x: -0.5, y: 1.5 }, advance: 1.5 },
      { pointerEvent: 'pointermove', pointer: { x: 1.5, y: -0.5 }, advance: 1.5 },
    ]);
    checkPhaseView(left, 0, -20);
    checkPhaseView(right, 2, 20);
  });

  test('refusing a Pan switch preserves the live Fixed hold', async ({ page }) => {
    const [held, refused, next] = await trace(page, { ...opts, camera: 'fixed', hoverHold: true }, [
      { ...enter, advance: 0.3 }, { camera: 'pan' }, { advance: 0.1 },
    ]);
    expect(refused.cameraRefusal?.code).toBe('COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE');
    expect(next.mode).toBe('fixed');
    expect(next.entry.trackTime).toBeGreaterThan(held.entry.trackTime);
    expect(phase(next)).toBeCloseTo(phase(held), 10);
  });

  test('zero-time enter, cancel and leave churn releases exactly once', async ({ page }) => {
    const churn = Array.from({ length: 8 }, () => [
      enter, { pointerEvent: 'pointercancel' } as const, leave,
    ]).flat();
    const rows = await trace(page, opts, [{ seek: 0.25 }, ...churn, { advance: 0.3 }, { advance: 0.1 }]);
    for (const row of rows.slice(0, -2)) expect(phase(row)).toBeCloseTo(0.25, 10);
    expect(rows.at(-1)!.target).toEqual({ x: 0, y: 0 });
    expect(phase(rows.at(-1)!) - phase(rows.at(-2)!)).toBeCloseTo(0.1, 10);
  });
});

// Exercise the public entry in the browser without extending the shared harness.
type SetWindow = typeof window & { setEdges: typeof import('../src/index.js') };

test.describe('attachment set boundaries', () => {
  let script: string;
  test.beforeAll(async () => {
    const result = await build({
      configFile: false, logLevel: 'silent',
      build: { write: false, lib: { entry: 'src/index.ts', formats: ['iife'], name: 'setEdges' } },
    });
    const bundle = Array.isArray(result) ? result[0] : result;
    if (!('output' in bundle)) throw new Error('Expected the player bundle');
    const entry = bundle.output.find(item => item.type === 'chunk' && item.isEntry);
    if (entry?.type !== 'chunk') throw new Error('Missing player entry');
    script = entry.code;
  });
  test.beforeEach(async ({ page }) => {
    await page.goto('/tests/harness.html');
    await page.addScriptTag({ content: script });
  });

  test('empty, missing, repeated names and invalid ease leave the active pose intact', async ({ page }) => {
    const attempts = await page.evaluate(async () => {
      const { RigPlayer, loadModel } = (window as SetWindow).setEdges;
      const assets = await loadModel({ modelUrl: '/rigs/sets-packed/skeleton.model.json' });
      const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
      try {
        player.play('dance');
        player.seek(0.5);
        player.setSet('wink');
        const state = () => JSON.stringify([player.activeSets, player.entry(0), player.posedFrame()]);
        const before = state();
        const cases = [
          () => player.setSets(['']),
          () => player.setSets(['smile', 'missing']),
          () => player.setSets(['smile', 'smile']),
          ...[-1, NaN, Infinity, -Infinity].map(ease => () => player.setSets(['smile'], { ease })),
        ];
        return cases.map(attempt => {
          try { attempt(); return null; }
          catch (error) { return { message: String(error), intact: state() === before }; }
        });
      } finally { player.dispose(); assets.dispose(); }
    });
    const reasons = ['no set named ""', 'no set named "missing"', 'named twice', ...Array(4).fill('options.ease')];
    expect(attempts).toEqual(reasons.map(reason => ({ message: expect.stringContaining(reason), intact: true })));
  });

  test('rapid zero-ease switches and both resets isolate players sharing assets', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { RigPlayer, loadModel } = (window as SetWindow).setEdges;
      const assets = await loadModel({ modelUrl: '/rigs/sets-packed/skeleton.model.json' });
      const make = () => new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
      const a = make(), b = make();
      try {
        for (const player of [a, b]) { player.play('dance'); player.seek(0.5); }
        const state = (player: InstanceType<typeof RigPlayer>) => JSON.stringify([player.activeSets, player.posedFrame()]);
        const base = state(a);
        b.setSet('wink');
        const independent = state(b);
        let isolated = true, switched = true;
        for (let i = 0; i < 32; i++) {
          const name = i % 2 ? 'wink' : 'smile';
          a.setSet(name, { ease: 0 });
          switched &&= a.activeSets[0] === name && state(a) !== base;
          isolated &&= state(b) === independent;
        }
        a.setSets([]);
        const empty = state(a) === base;
        a.setSet('smile');
        a.setSet(null);
        return { switched, isolated: isolated && state(b) === independent, empty, cleared: state(a) === base };
      } finally { a.dispose(); b.dispose(); assets.dispose(); }
    });
    expect(result).toEqual({ switched: true, isolated: true, empty: true, cleared: true });
  });
});
