import { expect, type Page, test } from '@playwright/test';
import type { ComposedHarnessWindow, MountOptions } from '../composed-take-harness.js';
import { check } from './checks.js';
import { alterModel, attachmentClip, model, shortPlate, SLOTS, transparentPlate } from './fixtures.js';
import { type Backend, freeze, type Mode, mount, ordinary, point, setCamera, state, tick } from './harness.js';

export function registerRefusals(backend: Backend): void {
  const refusals: {
    name: string;
    code: string;
    options: (page: Page) => Partial<MountOptions> | Promise<Partial<MountOptions>>;
  }[] = [
    { name: 'missing stage', code: 'COMPOSED_STAGE_REQUIRED',
      options: async page => ({ modelUrl: await alterModel(page, 'without-stage', doc => { doc.stage = null; }) }) },
    { name: 'absent stage section', code: 'COMPOSED_STAGE_REQUIRED',
      options: async page => ({ modelUrl: await alterModel(page, 'missing-stage-section', doc => { delete doc.stage; }) }) },
    { name: 'loop disabled', code: 'COMPOSED_LOOP_REQUIRED', options: () => ({ loop: false as true }) },
    { name: 'named animation missing', code: 'COMPOSED_LOOP_REQUIRED', options: () => ({ animation: 'absent-loop' }) },
    { name: 'missing actor slot', code: 'COMPOSED_SLOT_PARTITION',
      options: () => ({ slots: { ...SLOTS, figure: SLOTS.figure.slice(1) } }) },
    { name: 'unknown slot', code: 'COMPOSED_SLOT_PARTITION',
      options: () => ({ slots: { ...SLOTS, figure: [...SLOTS.figure, 'actor:unknown'] } }) },
    { name: 'duplicate slot', code: 'COMPOSED_SLOT_PARTITION',
      options: () => ({ slots: { ...SLOTS, foreground: ['foreground', 'actor:torso'] } }) },
    { name: 'unbound existing foreground', code: 'COMPOSED_SLOT_PARTITION',
      options: () => ({ slots: { background: SLOTS.background, figure: SLOTS.figure } }) },
    { name: 'shared cross-plane clip', code: 'COMPOSED_CROSS_PLANE_CLIP',
      options: async page => ({ modelUrl: await attachmentClip(page, true) }) },
    { name: 'transparent backdrop', code: 'COMPOSED_BACKDROP_COVERAGE',
      options: async page => ({ camera: 'pan', modelUrl: await transparentPlate(page) }) },
    { name: 'original zero-padding backdrop', code: 'COMPOSED_BACKDROP_COVERAGE',
      options: () => ({ camera: 'parallax', modelUrl: model('original') }) },
    { name: 'short backdrop X axis', code: 'COMPOSED_BACKDROP_COVERAGE',
      options: async page => ({ camera: 'pan', modelUrl: await shortPlate(page, 'x') }) },
    { name: 'short backdrop Y axis', code: 'COMPOSED_BACKDROP_COVERAGE',
      options: async page => ({ camera: 'pan', modelUrl: await shortPlate(page, 'y') }) },
    { name: 'negative explicit excursion', code: 'COMPOSED_INVALID_DISPLACEMENT',
      options: () => ({ maxDisplacement: { x: -1, y: 0 } }) },
    { name: 'unknown camera mode', code: 'COMPOSED_INVALID_CAMERA',
      options: () => ({ camera: 'absent' as Mode }) },
  ];

  for (const { name, code, options } of refusals) {
    test(check(8, `refuses ${name}`), async ({ page }) => {
      test.setTimeout(15_000);
      const overrides = await options(page);
      const refusal = await mount(page, backend, overrides).then(() => '', error => String(error));
      console.log(JSON.stringify({ backend, name, refusal }));
      expect(refusal, `named refusal for ${name}`).toContain(`${code}:`);
      if (name === 'transparent backdrop') {
        expect(refusal).toContain('available geometric overscan left=15, right=15, top=15, bottom=15 CSS px');
        expect(refusal).toMatch(/\b[1-9]\d* envelope pixels have alpha below 255/);
      }
      if (name === 'short backdrop X axis' || name === 'short backdrop Y axis') {
        const shortX = name.includes('X axis');
        expect(refusal).toContain('requested shift per edge X=12.8, Y=12.8 CSS px');
        expect(refusal).toContain(shortX
          ? 'available geometric overscan left=9, right=9, top=15, bottom=15 CSS px'
          : 'available geometric overscan left=15, right=15, top=9, bottom=9 CSS px');
        expect(refusal).toContain(shortX ? 'uncovered geometric edges left, right' : 'uncovered geometric edges top, bottom');
      }
      await expect(page.locator('#stage canvas')).toHaveCount(0);
    });
  }

  test(check(8, 'refuses non-finite explicit excursion on either axis'), async ({ page }) => {
    const controls = [
      { name: 'Infinity on X', maxDisplacement: { x: Infinity, y: 0 } },
      { name: 'NaN on Y', maxDisplacement: { x: 0, y: NaN } },
    ];
    for (const { name, maxDisplacement } of controls) {
      const refusal = await mount(page, backend, { maxDisplacement }).then(() => '', error => String(error));
      console.log(JSON.stringify({ backend, name, refusal }));
      expect(refusal, name).toContain('COMPOSED_INVALID_DISPLACEMENT:');
      await expect(page.locator('#stage canvas')).toHaveCount(0);
    }
  });

  test(check(8, 'original stays available in Fixed and refuses both camera modes'), async ({ page }) => {
    await mount(page, backend, { modelUrl: model('original') });
    await ordinary(page, backend, model('original'));
    await freeze(page, 2);
    const fixed = await page.evaluate(() => (window as ComposedHarnessWindow).composedTest.fixedReference(2));
    expect(fixed.changed).toBe(0);
    for (const [width, height, x, y] of [[128, 128, 12.8, 12.8], [1744, 480, 64, 40]]) {
      await page.evaluate(([width, height]) => (window as ComposedHarnessWindow).composedTest.layout(width, height), [width, height]);
      for (const mode of ['parallax', 'pan'] as const) {
        const refusal = await setCamera(page, mode).then(() => '', error => String(error));
        expect(refusal, `named refusal when selecting ${mode}`).toContain('COMPOSED_BACKDROP_COVERAGE:');
        expect(refusal).toContain(`${mode} at ${width} × ${height} CSS px`);
        expect(refusal).toContain(`camera excursion ${x} × ${y} CSS px`);
        const requested = mode === 'pan' ? { x, y } : { x: Number((x * 0.55).toPrecision(6)), y: Number((y * 0.55).toPrecision(6)) };
        expect(refusal).toContain(`requested shift per edge X=${requested.x}, Y=${requested.y} CSS px`);
        expect(refusal).toContain('available geometric overscan left=0, right=0, top=0, bottom=0 CSS px');
        expect((await state(page)).mode).toBe('fixed');
        console.log(JSON.stringify({ backend, mode, refusal, fixed }));
      }
    }
  });

  test(check(8, 'revalidates an explicit envelope after destructive relayout'), async ({ page }) => {
    await page.evaluate(() => (window as ComposedHarnessWindow).composedTest.layout(768, 480));
    await mount(page, backend, { camera: 'parallax', maxDisplacement: { x: 120, y: 0 } });
    await point(page, 2, 0);
    await tick(page, 4000);
    expect((await state(page)).mode).toBe('parallax');
    await page.evaluate(() => (window as ComposedHarnessWindow).composedTest.layout(128, 128));
    await expect.poll(async () => (await state(page)).refusal).toBe('COMPOSED_BACKDROP_COVERAGE');
    const result = await state(page);
    expect(result.cameraExcursion).toEqual({ x: 120, y: 0 });
    expect(result.mode).toBe('fixed');
    expect(result.refusalMessage).toContain('requested shift per edge X=66, Y=0 CSS px');
    expect(result.refusalMessage).toContain('available geometric overscan left=15, right=15, top=15, bottom=15 CSS px');
    expect(result.offsets.background).toEqual({ x: 0, y: 0 });
    console.log(JSON.stringify({ backend, result }));
  });
}
