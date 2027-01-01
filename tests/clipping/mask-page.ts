import type { MaskInput, MaskMetrics } from './mask-types';

// Playwright serializes this callback alone. Keep all runtime dependencies inside it.
export const measureMask = async ({
  aB64,
  bB64,
  capture,
  polygon,
  tolerance,
  rim,
  contentAlpha,
  evenOdd,
  withDump,
}: MaskInput): Promise<MaskMetrics> => {
  const decode = async (b64: string): Promise<HTMLImageElement> => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    return img;
  };
  const context = (w: number, h: number): CanvasRenderingContext2D => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2d context unavailable');
    return ctx;
  };
  const [aImg, bImg] = await Promise.all([decode(aB64), decode(bB64)]);
  const w = aImg.naturalWidth;
  const h = aImg.naturalHeight;
  if (bImg.naturalWidth !== w || bImg.naturalHeight !== h) {
    throw new Error(`capture size mismatch: ${w}x${h} vs ${bImg.naturalWidth}x${bImg.naturalHeight}`);
  }

  // The world polygon in capture pixels — the stage transform, applied
  // once, in screen space. Nothing here knows how an element is posed.
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < polygon.length; i += 2) {
    pts.push([
      capture.originX + capture.scale * polygon[i],
      capture.originY + capture.scale * polygon[i + 1],
    ]);
  }

  const aCtx = context(w, h);
  aCtx.drawImage(aImg, 0, 0);
  const bCtx = context(w, h);
  bCtx.drawImage(bImg, 0, 0);

  // The oracle: the unclipped capture through the polygon, over nothing.
  // The boxes are captured with `omitBackground`, so "outside the clip"
  // means alpha 0 rather than "close to some backdrop color".
  const oCtx = context(w, h);
  oCtx.save();
  oCtx.beginPath();
  if (evenOdd) {
    // An inverse clip keeps what is OUTSIDE the polygon: the outer ring is
    // the capture box, and even-odd removes the polygon from it.
    oCtx.moveTo(0, 0);
    oCtx.lineTo(w, 0);
    oCtx.lineTo(w, h);
    oCtx.lineTo(0, h);
    oCtx.closePath();
  }
  oCtx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) oCtx.lineTo(pts[i][0], pts[i][1]);
  oCtx.closePath();
  oCtx.clip(evenOdd ? 'evenodd' : 'nonzero');
  oCtx.drawImage(bImg, 0, 0);
  oCtx.restore();

  const pa = aCtx.getImageData(0, 0, w, h).data;
  const pb = bCtx.getImageData(0, 0, w, h).data;
  const po = oCtx.getImageData(0, 0, w, h).data;

  /**
   * Does the clip KEEP this point? Ray casting against the same world
   * polygon, in the same screen space, with `evenOdd` (an inverse clip)
   * flipping the answer. This is what makes the two assertions absolute:
   * each side of the boundary has an expected answer of its own, and
   * neither is "whatever the other rasterizer produced".
   */
  const kept = (px: number, py: number): boolean => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return evenOdd ? !inside : inside;
  };

  // Distance from a pixel centre to the polygon's outline (its segments),
  // which is what "the residue is the rim" has to be measured against.
  const distanceToOutline = (px: number, py: number): number => {
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len2 = dx * dx + dy * dy;
      let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = x1 + t * dx - px;
      const qy = y1 + t * dy - py;
      const d = Math.sqrt(qx * qx + qy * qy);
      if (d < best) best = d;
    }
    return best;
  };

  // Artwork is whatever is not transparent. Unambiguous in a way a
  // color-distance test is not: against a dark backdrop, dark artwork and
  // no artwork would be the same answer.
  const isContent = (p: Uint8ClampedArray, i: number): boolean => p[i + 3] > contentAlpha;

  /**
   * Occupancy: does this pixel, or any of its 3×3 neighbours, carry
   * artwork? The neighbourhood is what makes it a statement about the
   * picture rather than about one sample of it — a silhouette pixel slides
   * across the background threshold under any resampling difference, while
   * a clip in the wrong place empties (or fills) a whole region and cannot
   * find content next door.
   */
  const occupiedNear = (p: Uint8ClampedArray, i: number, radius: number): boolean => {
    const q = i / 4;
    const px = q % w;
    const py = (q - px) / w;
    for (let dy = -radius; dy <= radius; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      for (let dx = -radius; dx <= radius; dx++) {
        const x = px + dx;
        if (x < 0 || x >= w) continue;
        if (isContent(p, (y * w + x) * 4)) return true;
      }
    }
    return false;
  };

  /**
   * Shift-tolerant match, the same one parity.spec.ts uses: is there any
   * pixel in the other image's 3×3 neighbourhood within tolerance of this
   * one? Sub-pixel resampling speckle always has such a neighbour; a clip
   * that moved does not.
   */
  const matchesNear = (
    from: Uint8ClampedArray,
    i: number,
    into: Uint8ClampedArray,
  ): boolean => {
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

  /**
   * Is this pixel on a hard edge of the picture itself? Measured on the
   * UNCLIPPED capture, so the answer describes the artwork's silhouette
   * and never the clip: the widest per-channel spread across the 3×3.
   */
  const onSilhouette = (i: number): boolean => {
    const p = i / 4;
    const px = p % w;
    const py = (p - px) / w;
    let lo = 255;
    let hi = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const x = px + dx;
        if (x < 0 || x >= w) continue;
        const j = (y * w + x) * 4;
        for (let ch = 0; ch < 4; ch++) {
          if (pb[j + ch] < lo) lo = pb[j + ch];
          if (pb[j + ch] > hi) hi = pb[j + ch];
        }
      }
    }
    return hi - lo > tolerance;
  };

  let rawBad = 0;
  let bad = 0;
  let badOutsideRim = 0;
  let badOutsideRimOnEdge = 0;
  let maxDelta = 0;
  let maxBadDistance = 0;
  let content = 0;
  let cutPixels = 0;
  let contentOutsideClip = 0;
  let contentMissingInsideClip = 0;
  const occupancyHistogram: number[] = [];
  const rimHistogram: number[] = [];
  const maskData = withDump ? new Uint8ClampedArray(pa.length) : null;
  for (let i = 0; i < pa.length; i += 4) {
    if (isContent(pa, i)) content++;
    // The two absolute checks, run on every pixel rather than only on the
    // ones that disagree by value: a clip in the wrong place can EMPTY a
    // region, and an emptied region over a dark backdrop need not trip a
    // value compare at all.
    const p0 = i / 4;
    const px0 = (p0 % w) + 0.5;
    const py0 = (p0 - (p0 % w)) / w + 0.5;
    const outsideRim = distanceToOutline(px0, py0) > rim;
    let occupancyDiffers = false;
    const dist1 = distanceToOutline(px0, py0);
    if (outsideRim) {
      if (kept(px0, py0)) {
        // Inside the clip: whatever the unclipped capture draws here has
        // to have survived.
        if (occupiedNear(pb, i, 1) && !occupiedNear(pa, i, 2)) {
          contentMissingInsideClip++;
          occupancyDiffers = true;
        }
      } else if (isContent(pa, i)) {
        // Outside the clip: there must be nothing at all.
        contentOutsideClip++;
        occupancyDiffers = true;
      }
      if (occupancyDiffers) {
        const b = Math.min(Math.floor(dist1), 12);
        occupancyHistogram[b] = (occupancyHistogram[b] ?? 0) + 1;
      }
    }
    const cut = Math.max(
      Math.abs(pa[i] - pb[i]),
      Math.abs(pa[i + 1] - pb[i + 1]),
      Math.abs(pa[i + 2] - pb[i + 2]),
      Math.abs(pa[i + 3] - pb[i + 3]),
    );
    if (cut > tolerance) cutPixels++;
    const delta = Math.max(
      Math.abs(pa[i] - po[i]),
      Math.abs(pa[i + 1] - po[i + 1]),
      Math.abs(pa[i + 2] - po[i + 2]),
      Math.abs(pa[i + 3] - po[i + 3]),
    );
    if (delta > maxDelta) maxDelta = delta;
    if (maskData) {
      const grey = (((pa[i + 3] / 255) * 160 + 30) * 0.45) | 0;
      maskData[i] = grey;
      maskData[i + 1] = grey;
      maskData[i + 2] = grey;
      maskData[i + 3] = 255;
      if (occupancyDiffers) {
        // Magenta: the signature of a clip that landed somewhere else.
        maskData[i] = 255;
        maskData[i + 1] = 0;
        maskData[i + 2] = 255;
      }
    }
    if (delta <= tolerance) continue;
    rawBad++;
    // Only a pixel with no match anywhere in the other image's 3×3 is a
    // real disagreement; see the header for what the rest of them are.
    if (matchesNear(pa, i, po) && matchesNear(po, i, pa)) continue;
    bad++;
    const p = i / 4;
    const px = p % w;
    const d = distanceToOutline(px + 0.5, (p - px) / w + 0.5);
    if (d > maxBadDistance) maxBadDistance = d;
    let outsideOnEdge = false;
    if (d > rim) {
      badOutsideRim++;
      outsideOnEdge = onSilhouette(i);
      if (outsideOnEdge) badOutsideRimOnEdge++;
    }
    const bucket = Math.min(Math.floor(d), 12);
    rimHistogram[bucket] = (rimHistogram[bucket] ?? 0) + 1;
    if (maskData && !occupancyDiffers) {
      // Red = outside the rim and NOT on a silhouette (the shape a wrong
      // transform has). Orange = outside the rim but on a silhouette.
      // Yellow = inside the rim.
      maskData[i] = 255;
      maskData[i + 1] = d > rim ? (outsideOnEdge ? 140 : 0) : 255;
      maskData[i + 2] = 0;
    }
  }
  for (let i = 0; i <= 12; i++) {
    rimHistogram[i] = rimHistogram[i] ?? 0;
    occupancyHistogram[i] = occupancyHistogram[i] ?? 0;
  }

  let dump: MaskMetrics['dump'];
  if (maskData) {
    const mCtx = context(w, h);
    mCtx.putImageData(new ImageData(maskData, w, h), 0, 0);
    const strip = (url: string): string =>
      url.replace(/^data:image\/png;base64,/, '');
    dump = {
      oracle: strip(oCtx.canvas.toDataURL('image/png')),
      mask: strip(mCtx.canvas.toDataURL('image/png')),
    };
  }

  return {
    width: w,
    height: h,
    rawBad,
    bad,
    badOutsideRim,
    badOutsideRimOnEdge,
    maxDelta,
    maxBadDistance,
    rimHistogram,
    content,
    cutPixels,
    contentOutsideClip,
    contentMissingInsideClip,
    occupancyHistogram,
    dump,
  };
};
