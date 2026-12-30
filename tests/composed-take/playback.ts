import { expect, test } from '@playwright/test';
import type { ComposedHarnessWindow } from '../composed-take-harness.js';
import { check, closePoint, offsets, PLANES, poseDigest } from './checks.js';
import { model, SLOTS, STAGE, withoutForeground } from './fixtures.js';
import {
  type Backend, draw, freeze, mount, mountOptions, open, ordinary, point, reset, setCamera, state, tick,
} from './harness.js';

const ORDER = [...SLOTS.background, ...SLOTS.figure, ...SLOTS.foreground];

export function registerFreshPan(): void {
  test(check(1, 'canvas2d draws the first Pan frame in a fresh browser'), async ({ playwright, browserName, baseURL, viewport, deviceScaleFactor }) => {
    // The worker's browser fixture may have already rendered another test.
    const browser = await playwright[browserName].launch({ timeout: 15_000 });
    try {
      const page = await browser.newPage({ baseURL, viewport, deviceScaleFactor });
      await open(page);

      const first = await page.evaluate(async options => {
        const { composedTest } = window as ComposedHarnessWindow;
        // Mount resolves after the initial draw. Read it before driving the harness clock.
        await composedTest.mount(options);
        return { mode: composedTest.state().mode, rgba: composedTest.renderedPixels() };
      }, mountOptions('canvas2d', { camera: 'pan' }));

      const rgba = Buffer.from(first.rgba, 'base64');
      let opaque = 0;
      let colorVariation = false;
      for (let i = 0; i < rgba.length; i += 4) {
        opaque += Number(rgba[i + 3] === 255);
        colorVariation ||= rgba[i] !== rgba[0] || rgba[i + 1] !== rgba[1] || rgba[i + 2] !== rgba[2];
      }
      expect(first.mode).toBe('pan');
      expect(rgba).toHaveLength(STAGE.width * STAGE.height * 4);
      expect(opaque, 'opaque first-frame pixels').toBe(STAGE.width * STAGE.height);
      expect(colorVariation, 'first frame has more than one color').toBe(true);
    } finally {
      await browser.close();
    }
  });
}

export function registerPlayback(backend: Backend): void {
  test(check(1, 'clamps Y-up pointer and smooths by elapsed time'), async ({ page }) => {
    const maximum = 12.8;
    const measurements = [];
    for (const schedule of [[40, 40, 40, 40, 40, 40], [17, 223]]) {
      await mount(page, backend, { camera: 'pan' });
      await point(page, 2, 2);
      for (const ms of schedule) await tick(page, ms);
      const { offsets, cameraExcursion } = await state(page);
      expect(cameraExcursion).toEqual({ x: maximum, y: maximum });
      const response = maximum * (1 - Math.exp(-2));
      closePoint(offsets.figure, { x: -response, y: response }, 'clamp Y-up elapsed');
      measurements.push({ schedule, offsets });
    }
    closePoint(measurements[0].offsets.figure, measurements[1].offsets.figure, 'equal elapsed');
    await point(page, 0.5, -0.5);
    await tick(page, 4000);
    closePoint((await state(page)).offsets.figure, { x: -6.4, y: -6.4 }, 'fractional pointer');
    console.log(JSON.stringify({ measurements }));
  });

  for (const event of ['pointerleave', 'pointercancel'] as const) {
    test(check(1, `${event} eases back to exact neutral`), async ({ page }) => {
      await mount(page, backend, { camera: 'pan' });
      await point(page, 1, -1);
      await tick(page, 4000);
      closePoint((await state(page)).offsets.figure, { x: -12.8, y: -12.8 }, 'extreme before reset');
      await reset(page, event);
      await tick(page, 120);
      closePoint((await state(page)).offsets.figure, { x: -12.8 / Math.E, y: -12.8 / Math.E }, event);
      await tick(page, 4000);
      const settled = (await state(page)).offsets;
      for (const plane of PLANES) {
        expect(settled[plane].x === 0 && settled[plane].y === 0, `${event} settled ${plane}`).toBe(true);
      }
    });
  }

  test(check(2, 'applies landed signed gains and anchors figure pixels'), async ({ page }) => {
    await mount(page, backend);
    await freeze(page, 2);
    await page.evaluate(slots => (window as ComposedHarnessWindow).composedTest.storeFigure(slots), SLOTS.figure);
    const base = (await draw(page)).order;
    const results = [];
    for (const mode of ['parallax', 'pan'] as const) {
      await setCamera(page, mode);
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        await point(page, x, y);
        const frame = await draw(page, 4000);
        const applied = (await state(page)).offsets;
        const expected = offsets({ x: x * 12.8, y: y * 12.8 }, mode);
        expect(frame.backend).toBe(backend);
        for (const plane of PLANES) closePoint(applied[plane], expected[plane], `${mode} gains ${plane}`);
        for (const [i, slot] of frame.order.entries()) {
          const plane = PLANES.find(plane => (SLOTS[plane] as readonly string[]).includes(slot.slot))!;
          for (const [j, coordinate] of slot.coords.entries()) {
            expect(coordinate - base[i].coords[j], `${mode} posed geometry ${slot.slot} coordinate ${j}`)
              .toBeCloseTo(j % 2 ? -expected[plane].y : expected[plane].x, 7);
          }
        }
        const figure = await page.evaluate(slots => (window as ComposedHarnessWindow).composedTest.compareFigure(slots), SLOTS.figure);
        expect(figure.nonOpaque).toBeLessThan(128 * 128);
        if (mode === 'parallax') expect(figure.changed, 'anchored figure RGBA').toBe(0);
        else expect(figure.changed, 'Pan moves actor pixels').toBeGreaterThan(0);
        results.push({ mode, excursion: { x: x * 12.8, y: y * 12.8 }, applied, figure: figure.changed });
      }
    }
    console.log(JSON.stringify({ results }));
  });

  test(check(3, 'Fixed and settled neutral match ordinary RGBA at equal take times'), async ({ page }) => {
    await mount(page, backend);
    expect((await state(page)).mode).toBe('fixed');
    await ordinary(page, backend, model('overscan'));
    const readings = [];
    const positions: number[][] = [];
    for (const time of [0, 2]) {
      await setCamera(page, 'fixed');
      await freeze(page, time);
      const fixedDraw = await draw(page);
      expect(fixedDraw.backend).toBe(backend);
      positions.push(fixedDraw.order.find(slot => slot.slot === 'foreground')!.coords);
      for (const mode of ['fixed', 'parallax', 'pan'] as const) {
        await setCamera(page, mode);
        await point(page, 1, 1);
        await tick(page, 4000);
        if (mode !== 'fixed') {
          await reset(page, 'pointercancel');
          await tick(page, 4000);
        }
        const result = await page.evaluate(time => (window as ComposedHarnessWindow).composedTest.fixedReference(time), time);
        expect(result.backend).toBe(backend);
        expect(result.changed, `${mode} ordinary RGBA at ${time}s`).toBe(0);
        readings.push({ time, mode, ...result });
      }
    }
    const foregroundX = positions[1].filter((_, i) => i % 2 === 0).map((value, i) => value - positions[0][i * 2]);
    for (const dx of foregroundX) expect(dx, 'authored foreground travels +3 px').toBeCloseTo(3, 7);
    console.log(JSON.stringify({ readings, foregroundX }));
  });

  test(check(4, 'identical source time and pose bytes across a loop wrap'), async ({ page }) => {
    async function run(moving: boolean) {
      await mount(page, backend, { camera: 'parallax' });
      const rows = [];
      // 62.5 ms is exactly representable, below Card 1's rig cap and divides
      // the four-second fixture loop exactly. Inspect one sample on each side.
      for (let i = 1; i <= 66; i++) {
        if (moving) await point(page, i % 4 < 2 ? -1 : 1, i % 3 ? 1 : -1);
        await tick(page, 62.5);
        if (i < 63) continue;
        const current = await state(page);
        const bytes = await page.evaluate(() => (window as ComposedHarnessWindow).composedTest.poseBytes());
        rows.push({ trackTime: current.trackTime, animationTime: current.animationTime, offsets: current.offsets, bytes });
      }
      return rows;
    }
    const still = await run(false);
    const moving = await run(true);
    expect(still.map(row => row.trackTime)).toEqual([3.9375, 4, 4.0625, 4.125]);
    expect(still.map(row => row.animationTime)).toEqual([3.9375, 0, 0.0625, 0.125]);
    const rows = still.map((row, i) => ({
      trackTime: row.trackTime, animationTime: row.animationTime, bytes: Buffer.byteLength(row.bytes),
      still: poseDigest(row.bytes), moving: poseDigest(moving[i].bytes), offsets: moving[i].offsets,
    }));
    console.log(JSON.stringify({ rows }));
    expect(moving.some(row => Math.abs(row.offsets.background.x) > 1), 'pointer advances the camera').toBe(true);
    for (const [i, row] of moving.entries()) {
      expect(row.trackTime, 'pointer-independent source clock').toBe(still[i].trackTime);
      expect(row.animationTime, 'pointer-independent wrapped clock').toBe(still[i].animationTime);
      expect(poseDigest(row.bytes), 'pointer-independent pose bytes').toBe(poseDigest(still[i].bytes));
    }
  });

  test(check(5, 'preserves complete model order, one mesh and optional foreground'), async ({ page }) => {
    await mount(page, backend, { camera: 'parallax' });
    await point(page, 1, 1);
    const full = await draw(page, 4000);
    const original = await page.evaluate(() => (window as ComposedHarnessWindow).composedTest.sourceGeometry());
    expect(original.map(row => row.slot)).toEqual(ORDER);
    expect(full.order.map(row => row.slot), 'exact draw order and one draw per slot').toEqual(ORDER);
    const actorBackdrop = full.order.find(row => row.slot === 'actor:background');
    expect(actorBackdrop, 'actor:background stays on the figure').toEqual(original[1]);
    expect(full.order.find(row => row.slot === 'actor:torso'), 'authored mesh retained').toMatchObject({
      kind: 'mesh', triangles: 40,
    });
    expect(full.order.find(row => row.slot === 'actor:torso')?.coords).toHaveLength(60);
    expect(full.backend).toBe(backend);
    await mount(page, backend, {
      modelUrl: await withoutForeground(page), slots: { background: SLOTS.background, figure: SLOTS.figure },
    });
    const without = await draw(page);
    expect(without.order.map(row => row.slot), 'foreground may be absent in the model').toEqual(ORDER.slice(0, -1));
    console.log(JSON.stringify({ backend, full: full.order.map(({ slot, kind, triangles }) => ({ slot, kind, triangles })), without: without.order.map(row => row.slot) }));
  });
}
