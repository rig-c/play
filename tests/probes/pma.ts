import { cutRulePageImage, RIGID_POSE, rigidPageSource } from './cutRule';
import { encodePng, pngUrl, premultiplied, readImagePixels } from './png';
import { alive, loadImage, trackObjectUrls } from './images';
import { straightAlphaDerivations, straightAlphaSource } from '../../src/DomTexture';
import { parseAtlas, withPma } from '../atlasLayout';
import { type PageLayout, type RegionImage, revokeRegions, unpackRegions } from '../../src/index';
import { pmaTwinPage, withPmaSlots } from './pmaFixture';
import { frameAt, rigidOnly } from '../rigFrames';
import { DomRenderer } from '../../src/DomRenderer';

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
const PMA_BANDS = [
  { label: 'a = 255 (opaque)', min: 255, max: 255 },
  { label: 'a 128–254', min: 128, max: 254 },
  { label: 'a 32–127', min: 32, max: 127 },
  { label: 'a 1–31', min: 1, max: 31 },
] as const;

/** Index of the band `a` falls in, or -1 (only alpha 0, which has no colour). */
function pmaBandOf(a: number): number {
  for (let b = 0; b < PMA_BANDS.length; b++) {
    if (a >= PMA_BANDS[b].min && a <= PMA_BANDS[b].max) return b;
  }
  return -1;
}

function newPmaBands(): PmaBand[] {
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

function finishPmaBands(bands: PmaBand[], sums: number[]): void {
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
const DERIVATION_SLACK = 2;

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
function putGetControl(width: number, height: number): {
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

export interface PmaFixtureProbeResult {
  pageSize: { width: number; height: number };
  /** Bytes of the hand-encoded twin, and whether it decoded at all. */
  pngBytes: number;
  decodedSize: { width: number; height: number };
  /** Fully opaque texels, where a canvas read is lossless: must match exactly. */
  opaquePixels: number;
  opaqueMismatches: number;
  /**
   * The control: |read-back − written| over the twin, per alpha band. This *is*
   * the un-premultiply's precision floor — the derivation starts from this read
   * and cannot undo it — so it is what everything below is measured against.
   */
  control: PmaControlBand[];
  /** Derived texels at alpha 0 that are not (0,0,0,0). Must be 0, anywhere. */
  zeroAlphaNonBlack: number;
  /** The write-then-read control, per band — see putGetControl. */
  putGet: PmaControlBand[];
  /**
   * Channels where the derived canvas reads back differently from a scratch
   * canvas this test filled with the values the derivation was *supposed* to
   * write. Exact equality, no tolerance: both went through the same storage on
   * the same platform, so any difference is the library writing something else.
   * Must be 0 anywhere.
   */
  derivedMismatches: number;
  /**
   * |derived read-back − the intended value|, per band, bounded per texel by
   * the write-then-read control at that alpha. This is the platform's storage
   * showing through, not the derivation drifting.
   */
  derivedDrift: PmaBand[];
  /** Worst of that drift over every band — reported, not bounded. */
  derivedMaxDrift: number;
  /**
   * The derivation composited over black — the premultiplied product the screen
   * actually gets — against what the page holds. This is the end-to-end
   * fidelity of the un-premultiply, bounded per texel by the control plus
   * DERIVATION_SLACK. A second premultiply would show here as a large,
   * one-directional error at mid alpha, far outside that.
   */
  compositeMaxError: number;
  composite: PmaBand[];
  /** Samples behind compositeMaxError, for reading a failure. */
  compositeWorst: string[];
}

/**
 * The fixture, measured rather than assumed: the twin decodes, holds what was
 * written where a canvas can see it, and the derivation neither re-premultiplies
 * nor drifts from what it started with.
 */
export async function pmaFixtureProbe(): Promise<PmaFixtureProbeResult> {
  const straight = await cutRulePageImage(1);
  const source = readImagePixels(straight);
  const written = premultiplied(source.data);
  const png = encodePng(written, source.width, source.height);
  const url = URL.createObjectURL(new Blob([png.buffer as ArrayBuffer], { type: 'image/png' }));
  const twin = await loadImage(url);
  const readBack = readImagePixels(twin).data;

  // The control, per texel: what this canvas did to the premultiplied values on
  // the way in and out again, before any arithmetic of ours.
  const control: PmaControlBand[] = PMA_BANDS.map((band) => ({
    label: band.label,
    pixels: 0,
    maxError: 0,
    meanError: 0,
  }));
  const controlSums = new Array<number>(PMA_BANDS.length).fill(0);
  const controlError = new Uint8Array(written.length / 4);
  let opaquePixels = 0;
  let opaqueMismatches = 0;
  for (let i = 0; i < written.length; i += 4) {
    const a = written[i + 3];
    if (a === 0) continue;
    const error = Math.max(
      Math.abs(readBack[i] - written[i]),
      Math.abs(readBack[i + 1] - written[i + 1]),
      Math.abs(readBack[i + 2] - written[i + 2]),
    );
    controlError[i / 4] = error;
    if (a === 255) {
      opaquePixels++;
      if (error !== 0) opaqueMismatches++;
    }
    const b = pmaBandOf(a);
    if (b === -1) continue;
    control[b].pixels++;
    controlSums[b] += error;
    if (error > control[b].maxError) control[b].maxError = error;
  }
  for (let b = 0; b < control.length; b++) {
    control[b].meanError = control[b].pixels
      ? Math.round((controlSums[b] / control[b].pixels) * 1000) / 1000
      : 0;
  }

  // The library's own derivation, read back and composited.
  const derived = straightAlphaSource(twin, true) as HTMLCanvasElement;
  // The context the library already made: attributes passed to a second
  // getContext call are ignored, so none are passed.
  const derivedCtx = derived.getContext('2d');
  if (!derivedCtx) throw new Error('2d context unavailable');
  const derivedPixels = derivedCtx.getImageData(0, 0, derived.width, derived.height).data;
  const over = document.createElement('canvas');
  over.width = derived.width;
  over.height = derived.height;
  const overCtx = over.getContext('2d', { willReadFrequently: true });
  if (!overCtx) throw new Error('2d context unavailable');
  overCtx.fillStyle = '#000000';
  overCtx.fillRect(0, 0, over.width, over.height);
  overCtx.drawImage(derived, 0, 0);
  const composited = overCtx.getImageData(0, 0, over.width, over.height).data;

  // What the derivation was supposed to write, computed here from the same read
  // it started from — and then put through a scratch canvas of our own, so the
  // library's canvas can be compared against an identical round trip rather
  // than against the arithmetic it is allowed to be quantized away from.
  //
  // "The same read" and "an identical round trip" both mean the library's kind
  // of canvas, not this harness's usual one — see `libraryKindContext`.
  const libraryReadCtx = libraryKindContext(source.width, source.height);
  libraryReadCtx.drawImage(twin, 0, 0);
  const libraryRead = libraryReadCtx.getImageData(0, 0, source.width, source.height).data;
  const intended = new Uint8ClampedArray(libraryRead.length);
  for (let i = 0; i < libraryRead.length; i += 4) {
    const a = libraryRead[i + 3];
    intended[i + 3] = a;
    if (a === 0) continue;
    for (let c = 0; c < 3; c++) {
      intended[i + c] = Math.min(255, Math.round((libraryRead[i + c] * 255) / a));
    }
  }
  const scratchCtx = libraryKindContext(source.width, source.height);
  scratchCtx.putImageData(new ImageData(intended, source.width, source.height), 0, 0);
  const scratchBack = scratchCtx.getImageData(0, 0, source.width, source.height).data;

  const putGet = putGetControl(source.width, source.height);
  const driftBands: PmaBand[] = newPmaBands();
  const driftSums = new Array<number>(PMA_BANDS.length).fill(0);
  let derivedMismatches = 0;
  let derivedMaxDrift = 0;
  let compositeMaxError = 0;
  let zeroAlphaNonBlack = 0;
  const compositeBands: PmaBand[] = newPmaBands();
  const compositeSums = new Array<number>(PMA_BANDS.length).fill(0);
  const worst: string[] = [];
  for (let i = 0; i < readBack.length; i += 4) {
    const a = readBack[i + 3];
    if (a === 0) {
      // Nothing to divide by, so the derivation zeroes it; there is no colour
      // to recover from a fully transparent texel on any platform.
      if (derivedPixels[i] || derivedPixels[i + 1] || derivedPixels[i + 2] || derivedPixels[i + 3]) {
        zeroAlphaNonBlack++;
      }
      continue;
    }
    let pixelError = 0;
    let pixelDrift = 0;
    for (let c = 0; c < 3; c++) {
      // The library's canvas against ours, both of one kind and both holding
      // the same intended values: equal, or the library wrote something it did
      // not compute.
      if (derivedPixels[i + c] !== scratchBack[i + c]) derivedMismatches++;
      const drift = Math.abs(derivedPixels[i + c] - intended[i + c]);
      if (drift > pixelDrift) pixelDrift = drift;
      if (drift > derivedMaxDrift) derivedMaxDrift = drift;
      // Composited over opaque black, the premultiplied product is what lands —
      // and it is measured against what the page actually holds, not against
      // the quantized read the derivation had to start from. (The two differ:
      // a texel whose read overshoots its alpha clamps back onto the true
      // value, so the end-to-end error can be smaller than the read's.)
      const error = Math.abs(composited[i + c] - written[i + c]);
      if (error > pixelError) pixelError = error;
    }
    if (pixelError > compositeMaxError) {
      compositeMaxError = pixelError;
      if (worst.length < 8) {
        worst.push(
          `a=${a} page=${written[i]} read=${readBack[i]} ` +
            `derived=${derivedPixels[i]} composite=${composited[i]}`,
        );
      }
    }
    // Relative to this platform's own round trip on this very texel: whatever
    // the canvas already cost (controlError), the derivation may add only
    // DERIVATION_SLACK on top of it.
    const bound = controlError[i / 4] + DERIVATION_SLACK;
    const b = pmaBandOf(a);
    if (b === -1) continue;
    const band = compositeBands[b];
    if (bound >= 255) band.vacuous++;
    band.pixels++;
    compositeSums[b] += pixelError;
    if (pixelError > band.maxError) band.maxError = pixelError;
    if (pixelError > bound) band.overBound++;
    if (pixelError - bound > band.worstExcess) band.worstExcess = pixelError - bound;

    // The drift, against the write-then-read control at this alpha. The
    // arithmetic term is **zero**: the derivation writes a value of exactly the
    // class the control was measured on, and nothing happens to it afterwards
    // but the storage the control just measured.
    // Banded and bounded by the alpha of the read the intended values came
    // from, which is the one the derivation divided by.
    const driftAlpha = libraryRead[i + 3];
    const driftBand = pmaBandOf(driftAlpha);
    if (driftBand === -1) continue;
    const driftBound = putGet.perAlpha[driftAlpha];
    const drift = driftBands[driftBand];
    if (driftBound >= 255) drift.vacuous++;
    drift.pixels++;
    driftSums[b] += pixelDrift;
    if (pixelDrift > drift.maxError) drift.maxError = pixelDrift;
    if (pixelDrift > driftBound) drift.overBound++;
    if (pixelDrift - driftBound > drift.worstExcess) drift.worstExcess = pixelDrift - driftBound;
  }
  finishPmaBands(compositeBands, compositeSums);
  finishPmaBands(driftBands, driftSums);

  URL.revokeObjectURL(url);
  return {
    pageSize: { width: source.width, height: source.height },
    pngBytes: png.length,
    decodedSize: { width: twin.naturalWidth, height: twin.naturalHeight },
    opaquePixels,
    opaqueMismatches,
    control,
    zeroAlphaNonBlack,
    putGet: putGet.bands,
    derivedMismatches,
    derivedDrift: driftBands,
    derivedMaxDrift,
    compositeMaxError,
    composite: compositeBands,
    compositeWorst: worst,
  };
}

/**
 * A whole-page region (the pass-through candidate) and a sub-rect that must be
 * cut. The sub-rect spans the page's full height on purpose: alpha runs top to
 * bottom, so its cut carries every alpha from 0 to 255 and no band of the
 * comparison is empty.
 */
const PMA_RAMP_ATLAS = `ramp.png
size: 64, 32
whole
bounds: 0, 0, 64, 32
sub
bounds: 8, 0, 32, 32
`;

/** Colour across, alpha down — every alpha from 0 to 255 appears. */
function alphaRamp(width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const a = Math.round((255 * y) / (height - 1));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      pixels[i] = Math.round((255 * x) / (width - 1));
      pixels[i + 1] = 255 - Math.round((255 * x) / (width - 1));
      pixels[i + 2] = 128;
      pixels[i + 3] = a;
    }
  }
  return pixels;
}

export interface PmaCutSample {
  /** Whether the whole-page region reused the page URL instead of cutting. */
  wholePassedThrough: boolean;
  /** Blob URLs unpackRegions minted, and whether revokeRegions freed them. */
  mintedCount: number;
  wholeAliveBefore: boolean;
  wholeAliveAfter: boolean;
  pageAliveAfter: boolean;
}

export interface PmaCutProbeResult {
  straight: PmaCutSample;
  pma: PmaCutSample;
  /**
   * The control, over the same texels: what this canvas does to the
   * premultiplied page when it is merely drawn and read back. In the
   * premultiplied domain, like the fixture's.
   */
  control: PmaControlBand[];
  /**
   * |straight cut − pma cut| over the `sub` region, by alpha band, bounded per
   * texel by the control carried through the division (see cutBound).
   */
  bands: PmaBand[];
  /** Alpha is never divided, so it must come through untouched. */
  maxAlphaError: number;
}

/**
 * What the cut of a premultiplied texel may differ from the straight page's cut
 * by, given what this platform's canvas already did to that texel.
 *
 * Both cuts are read in the **straight** domain, and the un-premultiply is a
 * multiply by `255 / a` — so it multiplies the control's error by exactly that.
 * Everything inside the parenthesis is premultiplied-domain rounding:
 *
 * - `controlError` — this platform's round trip, measured in-run.
 * - **1** — the reference side: the exporter's `round(rgb * a / 255)` against
 *   the canvas's own premultiply of the straight page, which need not agree to
 *   the unit.
 * - **DERIVATION_SLACK** (2) — this package's side, as derived above.
 *
 * The trailing **+1** is the last conversion, which lands the straight value in
 * 8 bits when the cut is encoded and read.
 */
function cutBound(controlError: number, a: number): number {
  return (controlError + 1 + DERIVATION_SLACK) * (255 / a) + 1;
}

/**
 * The rigid tier's pixels, on a page built here so the straight values are
 * known exactly: the same artwork straight and premultiplied, cut both ways,
 * compared texel by texel — plus what the whole-page pass-through does with a
 * premultiplied page (it must not fire: that URL holds premultiplied pixels).
 */
export async function pmaCutProbe(): Promise<PmaCutProbeResult> {
  const width = 64;
  const height = 32;
  const straightPixels = alphaRamp(width, height);
  const sources = {
    straight: pngUrl(straightPixels, width, height),
    pma: pngUrl(premultiplied(straightPixels), width, height),
  };

  async function run(variant: 'straight' | 'pma'): Promise<{
    sample: PmaCutSample;
    sub: Uint8ClampedArray;
  }> {
    const pageUrl = sources[variant];
    const image = await loadImage(pageUrl);
    const ramp = parseAtlas(PMA_RAMP_ATLAS);
    const layout = variant === 'pma' ? withPma(ramp) : ramp;
    const pageImages = new Map([['ramp.png', image]]);

    const unpacked = await trackObjectUrls(() => unpackRegions(layout, pageImages));
    const whole = unpacked.result.get('whole');
    const sub = unpacked.result.get('sub');
    if (!whole || !sub) throw new Error('regions missing from the unpack');
    const subPixels = readImagePixels(await loadImage(sub.url)).data;
    const wholeAliveBefore = (await alive([whole.url]))[whole.url] ?? false;
    revokeRegions(unpacked.result);
    const after = await alive([whole.url, pageUrl]);

    return {
      sample: {
        wholePassedThrough: whole.url === pageUrl,
        mintedCount: unpacked.created.length,
        wholeAliveBefore,
        wholeAliveAfter: after[whole.url] ?? false,
        pageAliveAfter: after[pageUrl] ?? false,
      },
      sub: subPixels,
    };
  }

  const straight = await run('straight');
  const pma = await run('pma');

  // The control, on the very texels the cuts are compared over: the
  // premultiplied page drawn into a canvas and read back, nothing else. The
  // `sub` region is unrotated at x = 8 on a 1:1 page, so cut texel (x, y) is
  // page texel (x + 8, y).
  const pmaPageRead = readImagePixels(await loadImage(sources.pma)).data;
  const pmaPageWritten = premultiplied(straightPixels);
  const subX = 8;
  const subW = 32;
  const controlError = new Uint8Array((straight.sub.length / 4) | 0);
  const control: PmaControlBand[] = PMA_BANDS.map((band) => ({
    label: band.label,
    pixels: 0,
    maxError: 0,
    meanError: 0,
  }));
  const controlSums = new Array<number>(PMA_BANDS.length).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < subW; x++) {
      const page = (y * width + (x + subX)) * 4;
      const a = pmaPageWritten[page + 3];
      const error = Math.max(
        Math.abs(pmaPageRead[page] - pmaPageWritten[page]),
        Math.abs(pmaPageRead[page + 1] - pmaPageWritten[page + 1]),
        Math.abs(pmaPageRead[page + 2] - pmaPageWritten[page + 2]),
      );
      controlError[y * subW + x] = error;
      if (a === 0) continue;
      const b = pmaBandOf(a);
      if (b === -1) continue;
      control[b].pixels++;
      controlSums[b] += error;
      if (error > control[b].maxError) control[b].maxError = error;
    }
  }
  for (let b = 0; b < control.length; b++) {
    control[b].meanError = control[b].pixels
      ? Math.round((controlSums[b] / control[b].pixels) * 1000) / 1000
      : 0;
  }

  const measured: PmaBand[] = newPmaBands();
  const sums = new Array<number>(PMA_BANDS.length).fill(0);
  let maxAlphaError = 0;
  for (let i = 0; i < straight.sub.length; i += 4) {
    const a = straight.sub[i + 3];
    maxAlphaError = Math.max(maxAlphaError, Math.abs(pma.sub[i + 3] - a));
    if (a === 0) continue;
    const error = Math.max(
      Math.abs(pma.sub[i] - straight.sub[i]),
      Math.abs(pma.sub[i + 1] - straight.sub[i + 1]),
      Math.abs(pma.sub[i + 2] - straight.sub[i + 2]),
    );
    const bound = cutBound(controlError[i / 4], a);
    const b = pmaBandOf(a);
    if (b === -1) continue;
    const band = measured[b];
    // The division multiplies the control by 255/a, so below roughly alpha 10
    // the bound leaves the 8-bit range and stops constraining anything. That is
    // a property of the quantity, not a threshold to pick: what holds those
    // texels is the *composited* measurement in pmaFixtureProbe, which is
    // bounded at control + DERIVATION_SLACK at every alpha.
    if (bound >= 255) band.vacuous++;
    band.pixels++;
    sums[b] += error;
    if (error > band.maxError) band.maxError = error;
    if (error > bound) band.overBound++;
    if (error - bound > band.worstExcess) band.worstExcess = error - bound;
  }
  finishPmaBands(measured, sums);

  for (const url of Object.values(sources)) URL.revokeObjectURL(url);
  return {
    straight: straight.sample,
    pma: pma.sample,
    control,
    bands: measured,
    maxAlphaError,
  };
}

export interface PmaDerivationProbeResult {
  /** Derivations a straight-alpha load and two renderers cause: must be 0. */
  straightDerivations: number;
  /** The same over a premultiplied page: must be 1, shared by all three. */
  pmaDerivations: number;
  /** Both backends must have actually run, or the count proves less. */
  backendsActive: string[];
  meshesDrawn: number[];
}

/**
 * One derivation per page image, whoever asks for it.
 *
 * `unpackRegions` and every renderer on both backends go over the same
 * premultiplied page; the counter must move by exactly one. Each run uses its
 * own freshly loaded page element, so the weak cache starts empty however many
 * probes ran before this one.
 */
export async function pmaDerivationProbe(): Promise<PmaDerivationProbeResult> {
  const source = await rigidPageSource();
  const twin = await pmaTwinPage(1);
  const root = document.createElement('div');
  root.style.cssText = 'position: absolute; left: 0; top: 0; visibility: hidden';
  document.body.append(root);
  const backendsActive: string[] = [];
  const meshesDrawn: number[] = [];

  async function run(variant: 'straight' | 'pma'): Promise<number> {
    // A fresh element: the cache is keyed by the image, so a page another probe
    // already derived would make this count nothing.
    const image = await loadImage(variant === 'pma' ? twin.url : source.page.src);
    const layout = variant === 'pma' ? withPma(source.layout) : source.layout;
    const pageImages = new Map([[source.pageName, image]]);
    const posed = frameAt(source.assets, RIGID_POSE.animation, RIGID_POSE.time);
    const frame = variant === 'pma' ? withPmaSlots(posed) : posed;

    const before = straightAlphaDerivations();
    const regionImages = await unpackRegions(layout, pageImages);

    const renderers = (['canvas2d', 'webgl'] as const).map((backend) => {
      const renderer = new DomRenderer(root, regionImages, pageImages);
      renderer.meshBackend = backend;
      renderer.render(frame);
      if (variant === 'pma') {
        backendsActive.push(renderer.meshBackendActive);
        meshesDrawn.push(renderer.meshCount);
      }
      return renderer;
    });
    const derivations = straightAlphaDerivations() - before;

    for (const renderer of renderers) renderer.dispose();
    root.replaceChildren();
    revokeRegions(regionImages);
    return derivations;
  }

  const straightDerivations = await run('straight');
  const pmaDerivations = await run('pma');
  root.remove();
  return { straightDerivations, pmaDerivations, backendsActive, meshesDrawn };
}

/**
 * A capturable stage for the same pose drawn from a straight page and from its
 * premultiplied twin.
 *
 * Same geometry, same skeleton, same backend: the only variable is which alpha
 * convention the page's texels are in and whether the atlas says so. Correctly
 * handled, the two captures are the same picture — every difference left is the
 * 8-bit un-premultiply at low alpha (see pmaFixtureProbe for its ceiling).
 *
 * `skeleton: 'ess'` draws the rig's rigid slots only, so it exercises the rigid
 * tier (cuts in <img>); `'pro'` is the whole frame, meshes included, on
 * whichever backend is asked for. The specs screenshot `#pma-stage` between
 * calls, so each call opens by tearing down what the previous one left.
 */
export interface PmaStageOptions {
  /** Which page: the one that ships, or its premultiplied twin + `pma: true`. */
  page: 'straight' | 'pma';
  /** 'ess' = the rigid slots only, 'pro' = the whole frame, mesh tier included. */
  skeleton: 'ess' | 'pro';
  backend: 'canvas2d' | 'webgl';
  animation: string;
  time: number;
  /** Page image resolution, as a multiple of the declared size. 1 = as shipped. */
  pageScale: number;
}

export interface PmaStageResult {
  /** What the page layout declares — the flag has to have arrived. */
  pagePma: boolean;
  pageSize: { width: number; height: number };
  /** Rigid slots and mesh canvases in the root. */
  imageCount: number;
  canvasCount: number;
  /** The backend that actually rasterized, and how many meshes it drew. */
  backendActive: string;
  meshesDrawn: number;
  /** Union of the slot boxes, in stage coordinates — the stage must contain it. */
  contentBox: { x: number; y: number; width: number; height: number };
}

export const PMA_STAGE = {
  width: 400,
  height: 440,
  originX: 180,
  originY: 420,
  scale: 0.5,
  background: '#14161a',
};

let pmaStageEl: HTMLDivElement | null = null;

let pmaLive: DomRenderer | null = null;

/** Page layout, page image and region bitmaps for one page variant. */
interface PmaScene {
  layout: PageLayout[];
  image: HTMLImageElement;
  pageImages: Map<string, HTMLImageElement>;
  regionImages: Map<string, RegionImage>;
}

/**
 * Scenes by page variant, scale and skeleton, built once per document.
 *
 * Above all the bitmaps: unpacking per call would hand every capture a blob the
 * compositor has never rastered, and chromium raises the raster quality of a
 * scaled image a frame or two after its first paint (the cut-rule stage
 * measures that at 23,612 pixels). Cold-against-warm is then a difference
 * between *captures*, not between pages. Kept for the document's lifetime on
 * purpose: the bitmaps are the cache.
 */
const pmaScenes = new Map<string, Promise<PmaScene>>();

export function pmaScene(options: PmaStageOptions): Promise<PmaScene> {
  const key = `${options.page}@${options.pageScale}`;
  const cached = pmaScenes.get(key);
  if (cached) return cached;
  const built = (async (): Promise<PmaScene> => {
    const source = await rigidPageSource();
    const image =
      options.page === 'pma'
        ? (await pmaTwinPage(options.pageScale)).image
        : await cutRulePageImage(options.pageScale);
    const layout = options.page === 'pma' ? withPma(source.layout) : source.layout;
    const pageImages = new Map([[source.pageName, image]]);
    const regionImages = await unpackRegions(layout, pageImages);
    return { layout, image, pageImages, regionImages };
  })();
  pmaScenes.set(key, built);
  return built;
}

function pmaStageElement(): HTMLDivElement {
  if (pmaStageEl) return pmaStageEl;
  const stage = document.createElement('div');
  stage.id = 'pma-stage';
  stage.style.cssText =
    `position: absolute; left: 0; top: 0; overflow: hidden;` +
    `width: ${PMA_STAGE.width}px; height: ${PMA_STAGE.height}px;` +
    `background: ${PMA_STAGE.background};`;
  document.body.append(stage);
  pmaStageEl = stage;
  return stage;
}

export async function pmaStage(options: PmaStageOptions): Promise<PmaStageResult> {
  if (pmaLive) {
    pmaLive.dispose();
    pmaLive = null;
  }

  const source = await rigidPageSource();
  const { layout, image, pageImages, regionImages } = await pmaScene(options);
  const posed = frameAt(source.assets, options.animation, options.time);
  const whole = options.page === 'pma' ? withPmaSlots(posed) : posed;
  const frame = options.skeleton === 'ess' ? rigidOnly(whole) : whole;

  const stage = pmaStageElement();
  stage.replaceChildren();
  const root = document.createElement('div');
  root.style.cssText =
    `position: absolute; left: ${PMA_STAGE.originX}px; top: ${PMA_STAGE.originY}px;` +
    `transform-origin: 0 0; transform: scale(${PMA_STAGE.scale});`;
  stage.append(root);

  const renderer = new DomRenderer(root, regionImages, pageImages);
  renderer.meshBackend = options.backend;
  // The stage is drawn at half scale, so raster at the resolution it shows at.
  renderer.pixelRatio = (window.devicePixelRatio || 1) * PMA_STAGE.scale;
  renderer.render(frame);
  pmaLive = renderer;

  const images = [...root.querySelectorAll('img')];
  await Promise.all(images.map((img) => img.decode().catch(() => {})));
  // Same settling as the cut-rule stage: a freshly decoded bitmap is not yet a
  // settled raster, and a capture mid-escalation reads as a difference.
  for (let frame = 0; frame < 8; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }

  const stageBox = stage.getBoundingClientRect();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of root.children) {
    const box = el.getBoundingClientRect();
    minX = Math.min(minX, box.left - stageBox.left);
    minY = Math.min(minY, box.top - stageBox.top);
    maxX = Math.max(maxX, box.right - stageBox.left);
    maxY = Math.max(maxY, box.bottom - stageBox.top);
  }
  const round = (value: number): number => Math.round(value * 100) / 100;

  return {
    pagePma: layout[0]?.pma ?? false,
    pageSize: { width: image.naturalWidth, height: image.naturalHeight },
    imageCount: images.length,
    canvasCount: root.querySelectorAll('canvas').length,
    backendActive: renderer.meshBackendActive,
    meshesDrawn: renderer.meshCount,
    contentBox: {
      x: round(minX),
      y: round(minY),
      width: round(maxX - minX),
      height: round(maxY - minY),
    },
  };
}
