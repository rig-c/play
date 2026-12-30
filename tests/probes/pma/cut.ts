import { pngUrl, premultiplied, readImagePixels } from '../png';
import { alive, loadImage, trackObjectUrls } from '../images';
import { parseAtlas, withPma } from '../../atlasLayout';
import { revokeRegions, unpackRegions } from '../../../src/index';
import { type PmaControlBand, type PmaBand, PMA_BANDS, pmaBandOf, newPmaBands, finishPmaBands, DERIVATION_SLACK } from './controls';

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
 * - **DERIVATION_SLACK** (2) — this package's side, as derived in controls.ts.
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
