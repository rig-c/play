import { cutRulePageImage } from '../cutRule';
import { encodePng, premultiplied, readImagePixels } from '../png';
import { loadImage } from '../images';
import { straightAlphaSource } from '../../../src/DomTexture';
import { type PmaControlBand, type PmaBand, PMA_BANDS, pmaBandOf, newPmaBands, finishPmaBands, DERIVATION_SLACK, libraryKindContext, putGetControl } from './controls';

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
