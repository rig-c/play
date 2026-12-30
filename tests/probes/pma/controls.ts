/**
 * What this browser's own 2D canvas does to a known premultiplied texel set
 * that is merely drawn and read back — no un-premultiply by us.
 *
 * This is the control, and it is measured in the same run, on the same
 * platform, from the same fixture as everything it is compared against. It is
 * reported and never bounded: the canvas's 8-bit premultiplied storage is the
 * platform's behaviour, not this package's, and it differs by rasterizer
 * (Linux WebKit round-trips several times more coarsely than macOS). An
 * absolute ceiling here was a macOS number in disguise, and CI on another
 * rasterizer is what proved it.
 */
export interface PmaControlBand {
  label: string;
  pixels: number;
  /** Worst |read-back − written| in the band, in the premultiplied domain. */
  maxError: number;
  meanError: number;
}

export interface PmaBand {
  label: string;
  pixels: number;
  maxError: number;
  meanError: number;
  /**
   * Texels whose error exceeds the control's error *for that same texel* plus
   * the stated rounding term — must be 0. Relative, so it carries over to any
   * rasterizer: it says what this package adds, not what the platform costs.
   */
  overBound: number;
  /**
   * Worst (error − bound) in the band. Negative is headroom, so this is what
   * says whether the bound is doing any work.
   */
  worstExcess: number;
  /**
   * Texels whose bound came out at 255 or more — where no 8-bit error could
   * exceed it, so the assertion says nothing about them. Reported rather than
   * hidden: it is the honest measure of where a bound stops biting.
   */
  vacuous: number;
}

/** Alpha bands every pma measurement is reported in. */
export const PMA_BANDS = [
  { label: 'a = 255 (opaque)', min: 255, max: 255 },
  { label: 'a 128–254', min: 128, max: 254 },
  { label: 'a 32–127', min: 32, max: 127 },
  { label: 'a 1–31', min: 1, max: 31 },
] as const;

/** Index of the band `a` falls in, or -1 (only alpha 0, which has no colour). */
export function pmaBandOf(a: number): number {
  for (let b = 0; b < PMA_BANDS.length; b++) {
    if (a >= PMA_BANDS[b].min && a <= PMA_BANDS[b].max) return b;
  }
  return -1;
}

export function newPmaBands(): PmaBand[] {
  return PMA_BANDS.map((band) => ({
    label: band.label,
    pixels: 0,
    maxError: 0,
    meanError: 0,
    overBound: 0,
    // Nothing measured yet, so any excess is worse than this.
    worstExcess: Number.NEGATIVE_INFINITY,
    vacuous: 0,
  }));
}

export function finishPmaBands(bands: PmaBand[], sums: number[]): void {
  for (let b = 0; b < bands.length; b++) {
    const band = bands[b];
    band.meanError = band.pixels ? Math.round((sums[b] / band.pixels) * 1000) / 1000 : 0;
    // An empty band has no headroom to report, and -Infinity does not survive
    // the trip out of the page (JSON turns it into null).
    band.worstExcess = Number.isFinite(band.worstExcess)
      ? Math.round(band.worstExcess * 1000) / 1000
      : 0;
  }
}

/**
 * How far this package's own arithmetic may move a texel *on top of* the
 * control, in the premultiplied domain — the "plus rounding" term, stated
 * exactly:
 *
 * - **0.5** from `round(rgb * 255 / a)`. The rounded straight value is put back
 *   and multiplied by a/255 again to reach the screen, so half a straight step
 *   arrives as `0.5 × a/255` ≤ 0.5 of 255, for any alpha.
 * - **1** from the canvas's own 8-bit premultiply when `putImageData` stores
 *   that value: its conversion need not agree with `round(v * a / 255)` to the
 *   unit (measured: chromium differs by exactly one step on 1,674 of ~370k
 *   channels, macOS webkit on none).
 *
 * Integers, so 2. Nothing platform-shaped is in it: the platform's cost is the
 * control this is added to.
 */
export const DERIVATION_SLACK = 2;

/**
 * A 2D context created the way `unpremultiply` in DomTexture.ts creates the
 * derivation's: **no context attributes**.
 *
 * The attribute is part of the storage. Everything else in this harness reads
 * through `willReadFrequently: true`, and on Linux WebKit the two kinds of
 * surface do not hold the same numbers: the same decoded image read back
 * through one and through the other differed on 561 channels, by one level
 * each, which the un-premultiply's `× 255/a` then carried to 8 (CI run
 * 35365862520; on Chromium the two reads were identical). Anything that claims
 * "same storage as the derived canvas" — the read its intended values start
 * from, the scratch canvas it is compared with, the write-then-read control
 * that bounds it — therefore has to come from here. With all three on this
 * kind, that run measured the derived canvas equal to the scratch one on every
 * channel; with any of them on the other kind, it did not.
 */
export function libraryKindContext(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  return ctx;
}

/**
 * The **write-then-read** control: what this browser's 2D canvas does to a
 * straight-alpha value that is written with `putImageData` and read back again.
 *
 * The other control measures the read side (an image drawn in and read out);
 * this is the same premultiplied storage from the other direction, and it is
 * the one the derived canvas lives on. It is a property of the rasterizer, and
 * of the kind of surface: every engine measured so far round-trips these values
 * to within a step. (The 8 that Linux WebKit reported in CI run 35362070508 and
 * that retired the absolute bound which used to stand here was *not* this — it
 * was a one-level disagreement between two kinds of canvas, amplified by
 * `× 255/a`; see `libraryKindContext`.)
 *
 * The texel set is the **value class the derivation can produce**, not an
 * arbitrary ramp: an un-premultiplied `round(k * 255 / a)` for every alpha and a
 * dense sweep of k. A generic straight ramp would report a far larger round trip
 * (a value that is not the un-premultiply of anything has no reason to survive)
 * and would bound nothing useful. Since `x -> round(x * a / 255)` sweeps every
 * k from 0 to a, the class is covered exactly, so the maximum below is over a
 * superset of what the derivation writes. Returned per alpha, so the comparison
 * is per texel rather than per band.
 *
 * Measured on a canvas of the page's own dimensions **and of the library's own
 * kind** (`libraryKindContext`): browsers may pick a different raster path by
 * surface size or by context attributes, and a control taken on a different
 * surface would be measuring a different thing from the one it bounds.
 */
export function putGetControl(width: number, height: number): {
  perAlpha: Uint16Array;
  bands: PmaControlBand[];
} {
  const size = 256;
  const ctx = libraryKindContext(width, height);
  const written = ctx.createImageData(width, height);
  const data = written.data;
  // Alpha down the rows, the value sweep across the columns; both wrap, so any
  // page size ≥ 256×256 covers every (alpha, value) pair of the class.
  for (let y = 0; y < height; y++) {
    const a = y % size;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // k sweeps the premultiplied values available at this alpha; v is what an
      // un-premultiply of one of them produces, which is what we ever write.
      const k = Math.round(((x % size) * a) / 255);
      const v = a === 0 ? 0 : Math.min(255, Math.round((k * 255) / a));
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = a;
    }
  }
  ctx.putImageData(written, 0, 0);
  const back = ctx.getImageData(0, 0, width, height).data;

  const perAlpha = new Uint16Array(size);
  const bands: PmaControlBand[] = PMA_BANDS.map((band) => ({
    label: band.label,
    pixels: 0,
    maxError: 0,
    meanError: 0,
  }));
  const sums = new Array<number>(PMA_BANDS.length).fill(0);
  for (let y = 0; y < height; y++) {
    const a = y % size;
    if (a === 0) continue;
    const b = pmaBandOf(a);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const error = Math.abs(back[i] - data[i]);
      if (error > perAlpha[a]) perAlpha[a] = error;
      if (b === -1) continue;
      bands[b].pixels++;
      sums[b] += error;
      if (error > bands[b].maxError) bands[b].maxError = error;
    }
  }
  for (let b = 0; b < bands.length; b++) {
    bands[b].meanError = bands[b].pixels
      ? Math.round((sums[b] / bands[b].pixels) * 1000) / 1000
      : 0;
  }
  return { perAlpha, bands };
}
