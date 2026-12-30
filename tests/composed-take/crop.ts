import { expect, test, type TestInfo } from '@playwright/test';
import type { ComposedHarnessWindow } from '../composed-take-harness.js';
import { check, type Point } from './checks.js';
import { attachmentClip, model, SLOTS, STAGE } from './fixtures.js';
import { type Backend, draw, freeze, mount, ordinary, point, setCamera, state, tick } from './harness.js';

type CropReading = ReturnType<ComposedHarnessWindow['composedTest']['cropReference']>;

async function expectCropRaster(
  result: CropReading, backend: Backend, shift: Point, info: TestInfo, labels: Record<'scene' | 'actor', string>,
): Promise<void> {
  // Canvas2D affine/filtering quantization motivates the bounded comparison, and the frozen readings support exact WebGL parity.
  const limit = backend === 'webgl' ? 0 : 4;
  const views = (['actor', 'scene'] as const).map(view => {
    const reading = result[view];
    expect(reading.actualBackend, `${view} output backend`).toBe(backend);
    const control = backend === 'webgl' ? reading : reading.stage;
    if (backend === 'webgl') expect(reading.wideBackend, `${view} wide reference backend`).toBe(backend);
    if (!control) throw new Error('Canvas2D requires a same-sized stock viewport control');
    const { changed, alphaChanged, maxChannelDelta } = control;
    return { view, assertion: labels[view], changed, alphaChanged, maxChannelDelta };
  });
  const measurement = JSON.stringify({
    engine: info.project.name, backend, shift, limit, views,
    reference: backend === 'webgl' ? 'wide' : 'same-sized stock',
  });
  console.log(measurement);
  await info.attach('composed-crop-raster', { body: measurement, contentType: 'application/json' });
  for (const view of views) {
    expect(view.maxChannelDelta, view.assertion).toBeLessThanOrEqual(limit);
  }
}

export function registerCrop(backend: Backend): void {
  test(check(7, 'crops full authored geometry only after Pan at both horizontal extremes'), async ({ page }, info) => {
    const url = model('clip');
    await mount(page, backend, { modelUrl: url, camera: 'pan', maxDisplacement: { x: 12, y: 12 } });
    await ordinary(page, backend, url);
    await freeze(page, 2);
    const results = [];
    for (const x of [-1, 1]) {
      await point(page, x, 0);
      const drawn = await draw(page, 4000);
      expect(drawn.viewport, 'viewport is original stage').toEqual(STAGE);
      const shift = { x: -x * 12, y: 0 };
      const result = await page.evaluate(({ shift, figure }) =>
        (window as ComposedHarnessWindow).composedTest.cropReference(2, shift, figure), { shift, figure: SLOTS.figure });
      await expectCropRaster(result, backend, shift, info, {
        scene: 'stage crop RGBA', actor: 'isolated full-geometry crop RGBA',
      });
      const input = result.source.find(row => row.slot === 'actor:background')!;
      expect(Math.min(...input.coords.filter((_, i) => i % 2 === 0)), 'authored left spill reaches outside stage').toBeLessThan(-64);
      expect(drawn.order.map(row => row.slot)).toEqual(result.source.map(row => row.slot));
      for (const [i, row] of drawn.order.entries()) {
        const source = result.source[i].coords;
        expect(row.coords).toHaveLength(source.length);
        for (const [j, value] of row.coords.entries()) {
          expect(value - source[j], `stage crop keeps full ${row.slot} geometry`)
            .toBeCloseTo(j % 2 ? -shift.y : shift.x, 7);
        }
      }
      if (x === -1) expect(result.earlyCrop.alphaChanged, 'early crop must erase a visible strip').toBeGreaterThan(500);
      results.push({ pointerX: x, excursion: { x: x * 12, y: 0 }, shift, earlyCrop: result.earlyCrop });
    }
    console.log(JSON.stringify({ results }));
  });

  test(check(7, 'moves an authored attachment polygon with its plane'), async ({ page }) => {
    test.setTimeout(15_000);
    const url = await attachmentClip(page, false);
    await mount(page, backend, { modelUrl: url, maxDisplacement: { x: 12, y: 12 } });
    await freeze(page, 2);
    const base = await draw(page);
    await setCamera(page, 'pan');
    const baselineClips = base.order.filter(slot => slot.clip);
    expect(baselineClips.map(slot => slot.slot), 'only the six figure draw slots share the clip').toEqual(SLOTS.figure);
    expect(new Set(baselineClips.map(slot => slot.clip?.id)).size).toBe(1);
    expect(base.clipCount).toBe(1);
    await point(page, -1, 1);
    const moved = await draw(page, 4000);
    expect(moved.clipCount).toBe(1);
    const shift = { x: 12, y: 12 };
    const drawn = moved.order.filter(slot => slot.clip);
    expect(drawn.map(slot => slot.slot)).toEqual(SLOTS.figure);
    expect(new Set(drawn.map(slot => slot.clip?.id)).size, 'single shared clip after displacement').toBe(1);
    for (const [i, slot] of drawn.entries()) {
      for (const [j, value] of slot.clip!.polygon.entries()) {
        expect(value - baselineClips[i].clip!.polygon[j], 'polygon and figure move together').toBeCloseTo(j % 2 ? -shift.y : shift.x, 7);
      }
    }
  });

  test(check(7, 'renders the displaced attachment clip against stock'), async ({ page }, info) => {
    const url = await attachmentClip(page, false);
    await mount(page, backend, { modelUrl: url, maxDisplacement: { x: 12, y: 12 } });
    await ordinary(page, backend, url);
    await freeze(page, 2);
    await setCamera(page, 'pan');
    await point(page, -1, 1);
    await tick(page, 4000);
    const shift = { x: 12, y: 12 };
    const result = await page.evaluate(({ shift, figure }) =>
      (window as ComposedHarnessWindow).composedTest.cropReference(2, shift, figure), { shift, figure: SLOTS.figure });
    await expectCropRaster(result, backend, shift, info, {
      scene: 'attachment clip scene RGBA', actor: 'attachment clip isolated figure RGBA',
    });
    expect(result.alpha.transparent).toBeGreaterThan(0);
  });

  if (backend === 'canvas2d') {
    test(check(7, 'preserves stock Canvas2D attachment clip RGBA at zero displacement'), async ({ page }, info) => {
      // Use the stock camera from the displaced clip comparison, baked into
      // the model's stage so both renderers draw untranslated geometry.
      const viewport = { ...STAGE, x: STAGE.x - 12, y: STAGE.y + 12 };
      const url = await attachmentClip(page, false, viewport);
      const zero = { x: 0, y: 0 };
      await mount(page, backend, { modelUrl: url, maxDisplacement: zero });
      await ordinary(page, backend, url);
      await freeze(page, 2);
      await setCamera(page, 'pan');
      const current = await state(page);
      expect(current.mode).toBe('pan');
      expect(current.offsets).toEqual({ background: zero, figure: zero, foreground: zero });

      const views = await page.evaluate(figure =>
        (window as ComposedHarnessWindow).composedTest.stockClipReference(2, figure), SLOTS.figure);
      const measurement = JSON.stringify({ engine: info.project.name, backend, shift: zero, limit: 0, views });
      console.log(measurement);
      await info.attach('composed-stock-clip-raster', { body: measurement, contentType: 'application/json' });

      for (const view of views) {
        expect(view.viewport, `${view.view} viewport`).toEqual(viewport);
        expect([view.width, view.height], `${view.view} backing size`).toEqual([viewport.width, viewport.height]);
        expect(view.backends, `${view.view} backends`).toEqual([backend, backend]);
        expect(view.clipCounts, `${view.view} applied clips`).toEqual([1, 1]);
        expect(view.reused, `${view.view} freshly drawn`).toEqual([0, 0]);
        if (view.view === 'figure') {
          expect(view.transparent, 'figure has a transparent surround').toBeGreaterThan(0);
          expect(view.transparent, 'figure has visible pixels').toBeLessThan(view.width * view.height);
        } else {
          expect(view.nonOpaque, 'scene has opaque backdrop coverage').toBe(0);
        }
        expect.soft(view.changed, `stock Canvas2D ${view.view} RGBA`).toBe(0);
      }
    });
  }
}
