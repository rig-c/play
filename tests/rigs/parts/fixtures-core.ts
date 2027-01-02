import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { HERE, write } from './io.js';
import { ellipse, glow, look, paint, roundedRect, teardrop, type Look, type Shape } from './paint.js';

/** Separate packing fixture: glow's unchanged core and two real pad slots. */
export function paintBatchContextParts(): void {
  // Preserve the committed common artwork byte-for-byte across JS math/zlib
  // implementations; the packing fixture does not repaint its reference.
  mkdirSync(join(HERE, 'batch-context', 'parts'), { recursive: true });
  copyFileSync(join(HERE, 'glow', 'parts', 'core.png'), join(HERE, 'batch-context', 'parts', 'core.png'));
  write('batch-context', 'pad.png', 2, 2, new Uint8Array([
    80, 80, 80, 255, 160, 160, 160, 255,
    160, 160, 160, 255, 80, 80, 80, 255,
  ]));
}

export function paintCoreFixtures(): void {
  // --- figure: rigid parts, two meshes, clip hosts, and detail-only line art -----
  console.log('figure:');
  const figure: Array<[string, number, number, Shape, Look]> = [
    ['shadow.png', 221, 45, ellipse(221, 45, 4), look([30, 30, 40], { stripe: 0, rim: 0, halo: 4, haloAlpha: 120, ramp: 0 })],
    ['leg.png', 57, 205, roundedRect(57, 205, 6, 20), look([70, 96, 160], {})],
    ['arm_up.png', 45, 119, roundedRect(45, 119, 6, 16), look([200, 120, 70], {})],
    ['arm_lo.png', 41, 109, roundedRect(41, 109, 6, 14), look([220, 150, 90], {})],
    ['hand.png', 49, 49, ellipse(49, 49, 6), look([240, 200, 160], { stripe: 14, period: 8 })],
    ['torso.png', 157, 197, roundedRect(157, 197, 6, 34), look([200, 70, 80], {})],
    ['belt.png', 169, 33, roundedRect(169, 33, 6, 8), look([60, 50, 40], { period: 6 })],
    ['badge.png', 41, 41, ellipse(41, 41, 6), look([240, 210, 60], { stripe: 30, period: 6 })],
    ['head.png', 157, 157, ellipse(157, 157, 6), look([240, 200, 160], { stripe: 12, period: 14 })],
    ['eye.png', 31, 39, ellipse(31, 39, 6), look([40, 40, 60], { stripe: 18, period: 6, rim: 2 })],
    ['cape.png', 189, 269, roundedRect(189, 269, 6, 40), look([80, 60, 140], { period: 16 })],
    ['hair.png', 177, 97, roundedRect(177, 97, 6, 40), look([120, 70, 30], { period: 8 })],
    // Line art: shown only in the `detail` animation (the cut-rule stage's), so
    // the scenes the parity suite draws never carry one-texel lines.
    ['plate.png', 131, 151, roundedRect(131, 151, 6, 18), look([210, 210, 220], { lines: 5, lineDark: 170 })],
    ['greave.png', 53, 133, roundedRect(53, 133, 6, 14), look([200, 200, 210], { lines: 5, lineDark: 170 })],
    ['visor.png', 121, 49, roundedRect(121, 49, 6, 12), look([220, 220, 230], { lines: 5, lineDark: 170 })],
  ];
  for (const [file, w, h, shape, l] of figure) write('figure', file, w, h, paint(w, h, shape, l));

  // --- glow: additive light, two bending flame meshes, the canary ring plate ------
  console.log('glow:');
  write('glow', 'halo.png', 360, 360, glow(360, 360, [255, 170, 80], 200));
  write('glow', 'body.png', 200, 260, paint(200, 260, roundedRect(200, 260, 6, 30), look([90, 110, 120])));
  write('glow', 'flame.png', 132, 232, paint(132, 232, teardrop(132, 232, 6), look([250, 140, 40], { stripe: 26, period: 12, rim: 4 })));
  write('glow', 'core.png', 84, 164, paint(84, 164, teardrop(84, 164, 6), look([255, 230, 140], { stripe: 18, period: 8, rim: 2 })));
  write('glow', 'spark.png', 40, 40, glow(40, 40, [255, 240, 200], 255));
  write('glow', 'plate.png', 360, 360, paint(360, 360, roundedRect(360, 360, 6, 24), look([120, 90, 150], { period: 14 })));
  paintBatchContextParts();

  // --- turned: one 8 x 8 page painted texel by texel, for `--atlas-in` ----------
  console.log('turned:');
  {
    const w = 8;
    const h = 8;
    const page = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        page[i] = 32 + x * 28;
        page[i + 1] = 32 + y * 28;
        page[i + 2] = 255 - (x + y) * 14;
        page[i + 3] = 255;
      }
    }
    write('turned', 'turned.png', w, h, page);
  }

  // --- duo: two-colour (dark) tint, on a region and on a mesh (#106) --------------
  console.log('duo:');
  {
    const w = 128;
    const h = 48;
    const page = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const v = Math.round((x * 255) / (w - 1));
        page[i] = v;
        page[i + 1] = v;
        page[i + 2] = v;
        page[i + 3] = 255;
      }
    }
    write('duo', 'ramp.png', w, h, page);
  }

  // --- named: one region on a page that is not named for it (rig-c #1404) -------
  console.log('named:');
  {
    const w = 400;
    const h = 200;
    const page = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inside = x >= 40 && x < 360 && y >= 20 && y < 180;
        page[i] = inside ? Math.round(((x - 40) * 255) / 319) : 0;
        page[i + 1] = inside ? Math.round(((y - 20) * 255) / 159) : 0;
        page[i + 2] = inside ? ((((x - 40) >> 5) + ((y - 20) >> 5)) % 2 ? 200 : 40) : 0;
        page[i + 3] = inside ? 255 : 0;
      }
    }
    write('named', 'sheet.png', w, h, page);
  }
}
