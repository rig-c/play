import { writeFileSync } from 'node:fs';

import { type Page, test } from '@playwright/test';
import type { ClipCapture } from '../probes/clipping';
import { CHANNEL_TOLERANCE, RIM_PX, type MaskMetrics } from './mask';

export async function report(
  label: string,
  m: MaskMetrics,
  clipped: Buffer,
  unclipped: Buffer,
): Promise<void> {
  const info = test.info();
  console.log(
    `[clipping] ${info.project.name} ${label}: ${m.width}x${m.height}, ` +
      `content=${m.content}, cut=${m.cutPixels}, bad=${m.bad} of ${m.rawBad} raw ` +
      `(outside ${RIM_PX}px rim: ${m.badOutsideRim}, of which on a silhouette ` +
      `${m.badOutsideRimOnEdge}, furthest ${m.maxBadDistance.toFixed(2)}px), ` +
      `maxDelta=${m.maxDelta}, NOT removed outside the clip=${m.contentOutsideClip}, ` +
      `NOT kept inside it=${m.contentMissingInsideClip}, ` +
      `rim histogram [px]=${m.rimHistogram.join(',')}, ` +
      `occupancy histogram [px]=${m.occupancyHistogram.join(',')}`,
  );
  if (!m.dump) return;
  const files: Record<string, Buffer> = {
    'clipped.png': clipped,
    'unclipped.png': unclipped,
    'oracle.png': Buffer.from(m.dump.oracle, 'base64'),
    'mask.png': Buffer.from(m.dump.mask, 'base64'),
  };
  for (const [name, body] of Object.entries(files)) {
    const path = info.outputPath(name);
    writeFileSync(path, body);
    await info.attach(name, { path, contentType: 'image/png' });
  }
}

/**
 * Two captures compared directly — no oracle, no polygon, no masking. Used for
 * the control: what two renders of the same unclipped scene disagree about,
 * which is the floor the cells above are calibrated against.
 */
export async function captureFloor(
  page: Page,
  a: Buffer,
  b: Buffer,
): Promise<{ rawBad: number; bad: number; maxDelta: number }> {
  return page.evaluate(
    async ({ aB64, bB64, tolerance }) => {
      const load = async (b64: string): Promise<Uint8ClampedArray> => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('2d context unavailable');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const [pa, pb] = await Promise.all([load(aB64), load(bB64)]);
      const img = new Image();
      img.src = `data:image/png;base64,${aB64}`;
      await img.decode();
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const near = (from: Uint8ClampedArray, i: number, into: Uint8ClampedArray): boolean => {
        const p = i / 4;
        const px = p % w;
        const py = (p - px) / w;
        for (let dy = -1; dy <= 1; dy++) {
          const y = py + dy;
          if (y < 0 || y >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const x = px + dx;
            if (x < 0 || x >= w) continue;
            const j = (y * w + x) * 4;
            if (
              Math.abs(from[i] - into[j]) <= tolerance &&
              Math.abs(from[i + 1] - into[j + 1]) <= tolerance &&
              Math.abs(from[i + 2] - into[j + 2]) <= tolerance &&
              Math.abs(from[i + 3] - into[j + 3]) <= tolerance
            ) {
              return true;
            }
          }
        }
        return false;
      };
      let rawBad = 0;
      let bad = 0;
      let maxDelta = 0;
      for (let i = 0; i < pa.length; i += 4) {
        const delta = Math.max(
          Math.abs(pa[i] - pb[i]),
          Math.abs(pa[i + 1] - pb[i + 1]),
          Math.abs(pa[i + 2] - pb[i + 2]),
          Math.abs(pa[i + 3] - pb[i + 3]),
        );
        if (delta > maxDelta) maxDelta = delta;
        if (delta <= tolerance) continue;
        rawBad++;
        if (!near(pa, i, pb) || !near(pb, i, pa)) bad++;
      }
      return { rawBad, bad, maxDelta };
    },
    { aB64: a.toString('base64'), bB64: b.toString('base64'), tolerance: CHANNEL_TOLERANCE },
  );
}

export async function capturesOf(
  page: Page,
  clipped: ClipCapture,
  unclipped: ClipCapture,
): Promise<[Buffer, Buffer]> {
  return [
    await page.locator(`#${clipped.id}`).screenshot({ omitBackground: true }),
    await page.locator(`#${unclipped.id}`).screenshot({ omitBackground: true }),
  ];
}
