import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ComposedHarnessWindow } from '../composed-take-harness.js';
import { assertOpaque, PLANES, type Point } from './checks.js';
import { model, SLOTS } from './fixtures.js';
import { backdrop, freeze, mount, open, ordinary, point, setCamera, state, tick } from './harness.js';

type ReviewWindow = typeof window & { tickReview: (ms: number) => void };

export function registerReviewEvidence(): void {
  test('captures the composed review page and independent stage crop', async ({ page }, info) => {
    const directory = process.env.COMPOSED_TAKE_EVIDENCE;
    test.skip(!directory, 'Set COMPOSED_TAKE_EVIDENCE to an evidence directory');
    test.setTimeout(120_000);
    const root = resolve(directory!);
    await mkdir(root, { recursive: true });
    const output = join(root, info.project.name);
    await mkdir(output);
    await open(page);

    const positions = [['center', 0, 0], ['left', -1, 0], ['right', 1, 0], ['up', 0, 1], ['down', 0, -1]] as const;
    const isolated = new Map();
    await mount(page, 'webgl');
    await freeze(page, 2);
    for (const mode of ['parallax', 'pan'] as const) {
      await setCamera(page, mode);
      for (const [position, x, y] of positions) {
        await point(page, x, y);
        await tick(page, 4000);
        const result = await backdrop(page);
        assertOpaque(result, 'webgl');
        isolated.set(`${mode}-${position}`, { ...await state(page), backdrop: result });
      }
    }

    // The comparison panels use a controlled integer translation and, separately,
    // the actual review-page snapshots below use the normal 12.8 px limit.
    const clipUrl = model('clip');
    await mount(page, 'webgl', { modelUrl: clipUrl, camera: 'pan', maxDisplacement: { x: 12, y: 12 } });
    await ordinary(page, 'webgl', clipUrl);
    await freeze(page, 2);
    const clip = [];
    for (const [position, x] of [['left', -1], ['right', 1]] as const) {
      await point(page, x, 0);
      await tick(page, 4000);
      const shift = { x: -x * 12, y: 0 };
      const result = await page.evaluate(({ shift, figure }) =>
        (window as ComposedHarnessWindow).composedTest.cropReference(2, shift, figure), { shift, figure: SLOTS.figure });
      const current = await state(page);
      clip.push({ position, ...current, ...result });
      await page.evaluate(lines => (window as ComposedHarnessWindow).composedTest.showReading(lines, true), [
        `Pan ${position} at 2 s`, `Camera X ${x * 12} px`, `All planes X ${shift.x} px`,
        `Crop RGBA differences ${result.scene.changed}`, `Early crop actor alpha differences ${result.earlyCrop.alphaChanged}`,
      ]);
      await page.locator('#evidence').screenshot({ path: join(output, `clip-reference-${position}.png`) });
    }
    await writeFile(join(output, 'clip-readings.json'), JSON.stringify(clip, null, 2), { flag: 'wx' });

    await page.addInitScript(() => {
      let now = 0;
      let id = 0;
      const pending = new Map<number, FrameRequestCallback>();
      performance.now = () => now;
      window.requestAnimationFrame = callback => { pending.set(++id, callback); return id; };
      window.cancelAnimationFrame = id => { pending.delete(id); };
      (window as ReviewWindow).tickReview = (elapsed: number) => {
        now += elapsed;
        for (const [id, callback] of [...pending]) {
          if (pending.delete(id)) callback(now);
        }
      };
    });

    const captures = [];
    for (const mode of ['parallax', 'pan'] as const) {
      for (const [position, x, y] of positions) {
        await page.goto(`/composed-parallax.html?fixture=overscan&camera=${mode}&time=2`);
        await expect(page.locator('#status')).toContainText('Pose held at 2 s');
        await page.locator('#stage canvas').evaluate((canvas, [x, y]) => {
          const box = canvas.getBoundingClientRect();
          canvas.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, isPrimary: true,
            clientX: box.left + (1 + x) * box.width / 2, clientY: box.top + (1 - y) * box.height / 2,
          }));
          (window as ReviewWindow).tickReview(4000);
        }, [x, y]);
        const pageReading = await page.evaluate(() => {
          const read = (id: string) => document.getElementById(id)!.textContent!;
          const canvas = document.querySelector<HTMLCanvasElement>('#stage canvas')!;
          const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
          let nonOpaque = 0;
          for (let i = 3; i < data.length; i += 4) nonOpaque += Number(data[i] !== 255);
          return {
            camera: read('camera-position'), excursion: read('camera-limit'),
            background: read('background-shift'), figure: read('figure-shift'), foreground: read('foreground-shift'),
            nonOpaque, width: canvas.width, height: canvas.height,
          };
        });
        const key = `${mode}-${position}`;
        const raw = isolated.get(key);
        const expected = (p: Point) => `${(p.x || 0).toFixed(2)}, ${(p.y || 0).toFixed(2)}`;
        expect(pageReading.camera).toBe(expected({ x: x * 12.8, y: y * 12.8 }));
        for (const plane of PLANES) expect(pageReading[plane]).toBe(expected(raw.offsets[plane]));
        expect(pageReading.nonOpaque).toBe(0);
        captures.push({ mode, position, page: pageReading, raw });
        await page.locator('main').screenshot({ path: join(output, `${key}.png`) });
      }
    }
    await writeFile(join(output, 'review-readings.json'), JSON.stringify(captures, null, 2), { flag: 'wx' });
  });
}
