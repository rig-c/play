import { expect, test } from '@playwright/test';
import type { ComposedHarnessWindow } from '../composed-take-harness.js';
import { assertOpaque, check, closePoint, offsets, PLANES } from './checks.js';
import { alterModel, STAGE } from './fixtures.js';
import { type Backend, backdrop, draw, mount, point, setCamera, state, tick } from './harness.js';

const CORNERS = [[-2, -2], [-2, 2], [2, -2], [2, 2]] as const;

export function registerBackdrop(backend: Backend): void {
  test(check(6, 'backdrop remains opaque at all envelope corners after relayout'), async ({ page }) => {
    await mount(page, backend);
    const results = [];
    for (const [width, height] of [[128, 128], [112, 96]]) {
      await page.evaluate(([w, h]) => (window as ComposedHarnessWindow).composedTest.layout(w, h), [width, height]);
      for (const mode of ['parallax', 'pan'] as const) {
        await setCamera(page, mode);
        for (const [x, y] of CORNERS) {
          await point(page, x, y);
          await tick(page, 4000);
          const current = await state(page);
          expect({ width: current.width, height: current.height }, 'actual resized viewport').toEqual({ width, height });
          const excursion = { x: x / 2 * width * 0.1, y: y / 2 * height * 0.1 };
          const applied = current.offsets.background;
          closePoint(applied, offsets(excursion, mode).background, 'relayout CSS envelope');
          const result = await backdrop(page);
          assertOpaque(result, backend);
          results.push({ cssWidth: width, cssHeight: height, mode, excursion, applied, ...result });
        }
      }
    }
    console.log(JSON.stringify({ results }));
  });

  test(check(6, 'allows horizontal-only movement with zero bottom overscan'), async ({ page }) => {
    const modelUrl = await alterModel(page, 'zero-bottom', doc => {
      const plate = doc.skins[0].attachments.backdrop.backdrop as { height: number; y: number };
      plate.height = 143;
      plate.y = 71.5;
    });
    await mount(page, backend, { modelUrl });
    const posed = (await draw(page)).order.find(slot => slot.slot === 'backdrop')!;
    expect(Math.min(...posed.coords.filter((_, i) => i % 2 === 1)), 'authored plate meets the stage bottom').toBe(STAGE.y);
    for (const mode of ['parallax', 'pan'] as const) {
      const refusal = await setCamera(page, mode).then(() => '', error => String(error));
      expect(refusal).toContain('COMPOSED_BACKDROP_COVERAGE:');
      expect(refusal).toContain('camera excursion 12.8 × 12.8 CSS px');
      expect(refusal).toContain('available geometric overscan left=15, right=15, top=15, bottom=0 CSS px');
      expect(refusal).toContain('uncovered geometric edges bottom');
      expect((await state(page)).mode).toBe('fixed');
      console.log(JSON.stringify({ backend, mode, refusal }));
    }

    const excursion = { x: 14, y: 0 };
    await mount(page, backend, { modelUrl, maxDisplacement: excursion });
    const results = [];
    for (const mode of ['parallax', 'pan'] as const) {
      await setCamera(page, mode);
      for (const [x, y] of CORNERS) {
        await point(page, x, y);
        await tick(page, 4000);
        const current = await state(page);
        expect(current.mode).toBe(mode);
        expect(current.refusal).toBeUndefined();
        expect(current.cameraExcursion).toEqual(excursion);
        const expected = offsets({ x: Math.sign(x) * excursion.x, y: 0 }, mode);
        for (const plane of PLANES) {
          closePoint(current.offsets[plane], expected[plane], `${mode} horizontal ${plane} shift`);
          expect(current.offsets[plane].y === 0, `${mode} keeps ${plane} vertical shift at zero`).toBe(true);
        }
        const plate = await backdrop(page);
        assertOpaque(plate, backend);
        results.push({ mode, pointer: { x, y }, excursion, applied: current.offsets, backdrop: plate });
      }
    }
    console.log(JSON.stringify({ backend, results }));
  });

  test(check(6, 'explicit CSS excursion bypasses the default cap and applies plane gain after'), async ({ page }) => {
    // Non-unit layout converts the same world plate to CSS overscan. Stretch
    // x only, so the figure's y and the stage crop remain easy to read.
    await page.evaluate(() => (window as ComposedHarnessWindow).composedTest.layout(768, 480));
    await mount(page, backend, { camera: 'parallax' });
    for (const mode of ['parallax', 'pan'] as const) {
      await setCamera(page, mode);
      await point(page, 2, 2);
      await tick(page, 4000);
      const current = await state(page);
      const capped = { x: 64, y: 40 };
      expect(current.cameraExcursion, 'landed CSS excursion cap').toEqual(capped);
      closePoint(current.offsets.background, offsets(capped, mode).background, 'capped plane shift');
      assertOpaque(await backdrop(page), backend);
      console.log(JSON.stringify({ mode, width: current.width, height: current.height, excursion: capped, offsets: current.offsets }));
    }
    await mount(page, backend, { camera: 'parallax', maxDisplacement: { x: 160, y: 0 } });
    await point(page, 2, 2);
    await tick(page, 4000);
    const current = await state(page);
    const excursion = { x: 160, y: 0 };
    expect(current.cameraExcursion, 'explicit CSS excursion preserved').toEqual(excursion);
    closePoint(current.offsets.background, offsets(excursion, 'parallax').background, 'explicit CSS excursion');
    assertOpaque(await backdrop(page), backend);
    console.log(JSON.stringify({ mode: 'parallax', width: current.width, height: current.height, excursion, offsets: current.offsets }));
    await mount(page, backend, { camera: 'pan', maxDisplacement: { x: 88, y: 0 } });
    await point(page, 2, 2);
    await tick(page, 4000);
    const pan = await state(page);
    expect(pan.cameraExcursion).toEqual({ x: 88, y: 0 });
    closePoint(pan.offsets.background, { x: -88, y: 0 }, 'explicit Pan shift');
    assertOpaque(await backdrop(page), backend);
    console.log(JSON.stringify({ mode: 'pan', width: pan.width, height: pan.height, excursion: pan.cameraExcursion, offsets: pan.offsets }));
  });
}
