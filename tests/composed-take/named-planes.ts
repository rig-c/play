import { expect, test } from '@playwright/test';
import type { ComposedHarnessWindow } from '../composed-take-harness.js';
import { assertOpaque, check, closePoint } from './checks.js';
import { fourPlaneModel, NAMED_IDS, NAMED_PLANES, SLOTS, STAGE, STILL_PLANES, TABLES_SLOT } from './fixtures.js';
import { type Backend, draw, freeze, mountNamed, ordinary, point, state, tick } from './harness.js';

const NAMED_ORDER = NAMED_IDS.flatMap<string>(plane => [...NAMED_PLANES[plane].slots]);
const COMPOSITE_PLANES = {
  ...STILL_PLANES,
  backdrop: { ...STILL_PLANES.backdrop, gain: -0.5 },
  tables: { ...STILL_PLANES.tables, gain: -0.5 },
} as const;
const COMPOSITE_SLOTS = [...SLOTS.background, TABLES_SLOT];
const NAMED_ALPHA_HOLE = /\b[1-9]\d* stage pixels have alpha below 255/;

export function registerNamedPlanes(backend: Backend): void {
  test(check(9, 'accepts a small tables overlay and preserves four named planes'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page);
    // A half-width pointer step gives integer raster translations with all
    // three gains, including the inferred 28/24 ratio.
    const rasterCap = { x: 480 / 11, y: 0 };
    await mountNamed(page, backend, modelUrl, { maxDisplacement: rasterCap });
    await ordinary(page, backend, modelUrl);
    await freeze(page, 0);
    const base = await draw(page);
    expect(base.order.map(row => row.slot), 'exact named draw order and one draw per slot').toEqual(NAMED_ORDER);
    expect(Object.keys((await state(page)).offsets).sort(), 'exact named plane IDs').toEqual([...NAMED_IDS].sort());
    const table = base.order[1];
    const reference = await page.evaluate(() => (window as ComposedHarnessWindow).composedTest.referenceGeometry(0));
    const authoredTable = reference.find(row => row.slot === TABLES_SLOT);
    expect(authoredTable?.kind, 'ordinary tables slot is a region').toBe('region');
    expect(table.kind, 'displayed tables slot is a region').toBe('region');
    // Compare absolute positions at Float32 precision before and after camera translation.
    const authored = authoredTable!.coords.map(Math.fround);
    expect(authored, 'authored tables quad has four corners').toHaveLength(8);
    expect(authored.every(Number.isFinite), 'authored tables corners are finite').toBe(true);
    const [blX, blY, ulX, ulY, , , brX, brY] = authored;
    const area = (ulX - blX) * (brY - blY) - (ulY - blY) * (brX - blX);
    expect(Math.abs(area), 'authored tables quad is nondegenerate').toBeGreaterThan(0);
    expect(table.coords, 'displayed tables quad has four corners').toHaveLength(8);
    for (const [i, expected] of authored.entries()) {
      expect(Math.fround(table.coords[i]), `tables authored coordinate ${i} without auto-fit`).toBe(expected);
    }
    await point(page, 1, 1, 'pointerenter');
    await tick(page, 120);

    for (const direction of [-1, 1]) {
      await point(page, direction / 2, direction * 2);
      const current = await draw(page, 4000);
      const reading = await state(page);
      expect(reading.mode).toBe('parallax');
      expect(reading.refusal).toBeUndefined();
      expect(reading.cameraExcursion).toEqual(rasterCap);
      expect(current.viewport, 'original stage with no auto-fit').toEqual(STAGE);
      expect(current.order.map(row => row.slot), 'exact named draw order and one draw per slot').toEqual(NAMED_ORDER);
      const shifts = { backdrop: 12 * direction, tables: 14 * direction, figure: 0, foreground: -12 * direction };
      const controls = NAMED_IDS.map(id => ({ slots: NAMED_PLANES[id].slots, shift: { x: shifts[id], y: 0 } }));
      for (const [i, id] of NAMED_IDS.entries()) {
        closePoint(reading.offsets[id], controls[i].shift, `named ${id} gain`);
        for (const [slotIndex, slot] of current.order.entries()) {
          if (!(controls[i].slots as readonly string[]).includes(slot.slot)) continue;
          expect(slot.z).toBe(base.order[slotIndex].z);
          for (const [coordinate, value] of slot.coords.entries()) {
            const expected = base.order[slotIndex].coords[coordinate] + (coordinate % 2 ? 0 : shifts[id]);
            expect(Math.fround(value), `${id} ${slot.slot} coordinate ${coordinate}`).toBe(Math.fround(expected));
          }
        }
      }

      const rasters = await page.evaluate(controls =>
        (window as ComposedHarnessWindow).composedTest.planeReferences(0, controls), controls);
      for (const [i, raster] of rasters.entries()) {
        const id = NAMED_IDS[i];
        expect([raster.actualBackend, raster.referenceBackend], `${id} backends`).toEqual([backend, backend]);
        expect(raster.maxChannelDelta, `named ${id} stock RGBA`).toBeLessThanOrEqual(backend === 'webgl' ? 0 : 4);
      }
      assertOpaque({ ...rasters[0], backend: rasters[0].actualBackend }, backend);
      const size = 128 * 128;
      expect(rasters[1].transparent, 'small tables leave most of the isolated stage empty').toBeGreaterThan(size - 13 * 13);
      expect(rasters[1].transparent, 'small tables have visible pixels').toBeLessThan(size);
      expect(rasters[3].transparent, 'true foreground has visible pixels').toBeLessThan(size);
      expect(current.alpha.nonOpaque, 'opaque backdrop fills uncovered overlay pixels').toBe(0);
      const foreground = await page.evaluate(slot => (window as ComposedHarnessWindow).composedTest.compareWithout(slot), 'foreground');
      expect(foreground.changed, 'true foreground contributes to composed pixels').toBeGreaterThan(0);
    }
  });

  test(check(9, 'scales inherited tables gain with an explicit backdrop gain'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page);
    const planes = { ...NAMED_PLANES, backdrop: { ...NAMED_PLANES.backdrop, gain: -0.375 } };
    await mountNamed(page, backend, modelUrl, { planes });
    await freeze(page, 0);
    await point(page, 0, 0, 'pointerenter');
    const base = await draw(page, 120);
    for (const direction of [-1, 1]) {
      await point(page, direction, 0);
      const current = await draw(page, 4000);
      const reading = await state(page);
      expect(reading.mode).toBe('parallax');
      expect(reading.refusal).toBeUndefined();
      closePoint(reading.cameraTarget, { x: 64 * direction, y: 0 }, 'explicit backdrop gain camera target');
      for (const [id, distance, label] of [
        ['backdrop', 24, 'explicit backdrop gain'], ['tables', 28, 'inherited tables gain with backdrop override'],
      ] as const) {
        const shift = distance * direction;
        closePoint(reading.offsets[id], { x: shift, y: 0 }, label);
        const before = base.order.find(row => row.slot === id)!;
        const after = current.order.find(row => row.slot === id)!;
        for (const [i, value] of after.coords.entries()) {
          expect(value - before.coords[i], `${label} rendered coordinate ${i}`).toBeCloseTo(i % 2 ? 0 : shift, 6);
        }
      }
    }
  });

  test(check(9, 'refuses to infer gain for an opposite tables X track'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'opposite-tables-track');
    const refusal = await mountNamed(page, backend, modelUrl).then(() => '', error => String(error));
    expect(refusal).toContain('COMPOSED_PLATE_TRACK:');
    expect(refusal).toContain('plane "tables" needs an explicit gain');
    expect(refusal).toContain('backdrop plane "backdrop"');
    await expect(page.locator('#stage canvas')).toHaveCount(0);
  });

  test(check(9, 'accepts a covered base hole behind the figure'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'covered-hole');
    await mountNamed(page, backend, modelUrl, { planes: COMPOSITE_PLANES, maxDisplacement: { x: 16, y: 0 } });
    await point(page, 0, 0, 'pointerenter');
    await tick(page, 120);

    for (const direction of [0, -1, 1]) {
      await point(page, direction, 0);
      const current = await draw(page, 4000);
      const reading = await state(page);
      expect(reading.mode, 'covered base hole keeps Parallax active').toBe('parallax');
      expect(reading.refusal).toBeUndefined();
      expect(current.order.map(row => row.slot), 'covering overlay draws behind the figure').toEqual(NAMED_ORDER);
      const shift = { x: 8 * direction, y: 0 };
      closePoint(reading.offsets.backdrop, shift, 'base hole translation');
      closePoint(reading.offsets.tables, shift, 'covering overlay translation');
      const result = await page.evaluate(({ x, layers }) =>
        (window as ComposedHarnessWindow).composedTest.layerPixels({ x, y: 64 }, layers), {
        x: 64 + shift.x,
        layers: [SLOTS.background, [TABLES_SLOT], COMPOSITE_SLOTS, SLOTS.figure],
      });
      const [base, overlay, composite, figure] = result.layers;
      expect(base[3], 'base has a real alpha hole').toBe(0);
      expect(overlay[3], 'overlay is opaque at the hole').toBe(255);
      expect(composite, 'overlay fills the hole without figure pixels').toEqual(overlay);
      expect(figure[3], 'figure is opaque at the overlap').toBe(255);
      expect(figure, 'figure and overlay have distinct pixels').not.toEqual(overlay);
      expect(result.full, 'figure occludes the overlay').toEqual(figure);
      const isolated = await page.evaluate(slots =>
        (window as ComposedHarnessWindow).composedTest.backdrop(slots), COMPOSITE_SLOTS);
      assertOpaque(isolated, backend);
    }
  });

  test(check(9, 'refuses a visible hole in the composited backdrop'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'visible-hole');
    const refusal = await mountNamed(page, backend, modelUrl, {
      planes: COMPOSITE_PLANES, maxDisplacement: { x: 16, y: 0 },
    }).then(() => '', error => String(error));
    expect(refusal, 'visible composited backdrop hole refusal').toContain('COMPOSED_BACKDROP_COVERAGE:');
    expect(refusal, 'refusal identifies the backdrop').toContain('plane "backdrop"');
    expect(refusal, 'composited backdrop has non-opaque pixels').toMatch(NAMED_ALPHA_HOLE);
    await expect(page.locator('#stage canvas')).toHaveCount(0);
  });

  for (const [defect, plate, detail] of [
    ['alpha-hole', 'backdrop', NAMED_ALPHA_HOLE],
    ['left-edge', 'backdrop', /uncovered geometric edges left\b/],
    ['tables-edge', 'tables', /invalid quad at (left|top|right|bottom) edge/],
  ] as const) {
    const label = `named ${plate} ${defect}`;
    test(check(9, `refuses the ${label}`), async ({ page }) => {
      const modelUrl = await fourPlaneModel(page, defect);
      const refusal = await mountNamed(page, backend, modelUrl).then(() => '', error => String(error));
      expect(refusal, `${label} refusal`).toContain('COMPOSED_BACKDROP_COVERAGE:');
      expect(refusal, 'refusal identifies the plate').toContain(`plane "${plate}"`);
      expect(refusal, `${label} detail`).toMatch(detail);
      await expect(page.locator('#stage canvas')).toHaveCount(0);
    });
  }

  test(check(9, 'refuses an invalid named slot partition'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page);
    const { foreground, ...withoutForeground } = NAMED_PLANES;
    for (const [planes, label] of [
      [withoutForeground, 'unbound drawable slots foreground'],
      [{ ...NAMED_PLANES, tables: { ...NAMED_PLANES.tables, slots: foreground.slots } }, 'duplicate slot "foreground"'],
    ] as const) {
      const refusal = await mountNamed(page, backend, modelUrl, { planes }).then(() => '', error => String(error));
      expect(refusal, 'named slot partition refusal').toContain('COMPOSED_SLOT_PARTITION:');
      expect(refusal).toContain(label);
      await expect(page.locator('#stage canvas')).toHaveCount(0);
    }
  });
}
