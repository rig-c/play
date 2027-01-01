import { derivePage } from './straight-alpha.js';

interface Placement {
  region: { x: number; y: number; width: number; height: number; degrees: number };
  page: { name: string; width: number; height: number; pma?: boolean };
}

/** Where one region's pixels are on its page image, and how big its cut is. */
export interface CutPlan {
  /** The region is its whole declared page, unrotated: hand the page through. */
  passThrough: boolean;
  /** Source rect on the page image, in the image's own pixels. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Cut canvas size: that same rect, turned artwork-side up. */
  cw: number;
  ch: number;
}

/**
 * Locates a region on its page image.
 *
 * **The rect is read in the image's own frame, not in declared atlas pixels.**
 * An atlas `size:` line and the image that ships for the page need not agree:
 * projects export textures at half resolution (or @2x) and leave the atlas
 * alone. Every official Spine runtime absorbs that for free, because
 * spine-core turns a region's bounds into *normalized* UVs against the
 * declared page size (`region.u = region.x / page.width`) and a GPU samples
 * normalized coordinates at whatever resolution the texture happens to have.
 * So the rect here is the region's bounds relative to the declared page size,
 * times the image's natural size — the continuous `uv * size` frame both mesh
 * backends already address texels in. No `size - 1`, no half-texel term: this
 * maps a rect, it does not sample.
 *
 * With a page that does ship at its declared size the scale is exactly 1 and
 * every number below is the region's own integer bounds, unchanged.
 *
 * Rotation: a region packed at 90° lies on its side, so it occupies a
 * `height × width` rect on the page — which is how spine-core reads it too
 * (`u2 = (x + height) / page.width` when `degrees === 90`). The cut canvas is
 * the rect turned back upright, so the bitmap comes out in artwork
 * orientation. *Which way* back is `cutRegion`'s, derived there from the UVs
 * spine-core assigns such a region and not from this plan.
 *
 * Rounding: each *edge* is rounded to the nearest image pixel, rather than the
 * width being rounded on its own. Neighbouring regions share an edge, so
 * rounding the edge keeps their cuts tiling the image exactly — no gap, no
 * overlap, and at most half a pixel of either region's own content given up on
 * a boundary that falls mid-pixel. Rounding outward would instead pull a whole
 * neighbouring pixel into every cut on every side, which is bleed the caller
 * can see. A rect that scales down below one pixel still gets a 1×1 bitmap,
 * since a zero-sized canvas is not one.
 *
 * The alternative was measured, not argued away (#35): sampling the
 * *fractional* rect with interpolation — what a GPU does with normalized UVs —
 * buys exact placement with a resample of the whole bitmap. Both rules drew
 * the same frozen rigid-only pose from a rescaled page, diffed against that
 * pose drawn from the 1:1 page. The result is split, so the lossless copy
 * stays: sampling lowers the raw difference and the peak channel delta, while
 * rounding lowers the count of pixels with no in-tolerance match anywhere in
 * the reference's 3×3 — rounding displaces the picture, which a shift-tolerant
 * compare forgives, and sampling blurs it, which it does not. On that
 * shift-tolerant count at 0.5×, the common case, rounding is ahead in every
 * cell measured, by 1.3× to 2.2× (chromium 638 vs 1238, webkit 1443 vs 1888) —
 * an ordering rather than a count, since the counts themselves move with the
 * raster. At an integer page scale the two rules come out bit-identical, there
 * being no fractional part to disagree about, so an @2x page never had a
 * question to answer. `tests/cut-rule.spec.ts` holds the 0.5× half of this.
 */
export function planCut({ region, page }: Placement, image: HTMLImageElement): CutPlan {
  const iw = image.naturalWidth;
  const ih = image.naturalHeight;
  if (!image.complete || !(iw > 0 && ih > 0)) {
    // An incomplete replacement or failed decode invalidates the old PMA pixels.
    derivePage(image);
    throw new Error(`Missing page pixels: ${page.name}`);
  }
  if (page.width === Infinity || page.height === Infinity) throw new Error(`Invalid declared page size: ${page.name}`);
  // A page with no `size:` line (or a malformed one) declares nothing, so the
  // image is taken to be its own declared size — which is what this did for
  // every page before the frame above existed.
  const pageW = page.width > 0 ? page.width : iw;
  const pageH = page.height > 0 ? page.height : ih;

  const rotated = region.degrees === 90;
  const packedW = rotated ? region.height : region.width;
  const packedH = rotated ? region.width : region.height;

  // Whole-page pass-through: an unrotated region covering its entire page
  // would be cut into a pixel-for-pixel copy of the page image, so reuse the
  // page URL instead — no canvas, no PNG re-encode, no second decoded copy in
  // memory, and nothing to revoke afterwards. Atlases written as one part per
  // page (the loose-part-PNG workflow, where every part is declared its own
  // page) hit this for every single region.
  //
  // The test is against the declared page size, at any image resolution: a
  // whole page is a whole page whether it ships at 1×, half or double, and the
  // cut would copy the image either way. (It used to be tested against the
  // image, which was the same rule as long as the two always agreed.)
  //
  // Except on a premultiplied page, where the page URL is exactly what must not
  // be handed through: those pixels are premultiplied and an <img> composites
  // straight alpha, so passing the URL along would ship the defect to the one
  // atlas shape that never even allocates a canvas (one part per page). Such a
  // region is cut like any other — from the straight-alpha derivation — and the
  // blob it mints is owned and revoked like any other.
  if (
    !page.pma &&
    !rotated &&
    region.x === 0 &&
    region.y === 0 &&
    packedW === pageW &&
    packedH === pageH &&
    Number.isFinite(iw) &&
    Number.isFinite(ih)
  ) {
    return { passThrough: true, sx: 0, sy: 0, sw: iw, sh: ih, cw: iw, ch: ih };
  }

  const scaleX = iw / pageW;
  const scaleY = ih / pageH;
  const sx = Math.round(region.x * scaleX);
  const sy = Math.round(region.y * scaleY);
  const sw = Math.max(1, Math.round((region.x + packedW) * scaleX) - sx);
  const sh = Math.max(1, Math.round((region.y + packedH) * scaleY) - sy);

  if (packedW < 0 || packedH < 0 || !Number.isFinite(packedW) || !Number.isFinite(packedH) ||
      !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sw) || !Number.isFinite(sh)) {
    const regionName = 'name' in region ? String(region.name) : '';
    throw new Error(`Invalid region geometry: ${page.name}/${regionName}`);
  }

  return {
    passThrough: false,
    sx,
    sy,
    sw,
    sh,
    cw: rotated ? sh : sw,
    ch: rotated ? sw : sh,
  };
}

/** Charge exactly the backing the cut will paint, with no second lookup. */
export function prepareCut(placed: Placement, pageImages: ReadonlyMap<string, HTMLImageElement>) {
  const image = pageImages.get(placed.page.name);
  if (!image) throw new Error(`Missing page image: ${placed.page.name}`);
  const plan = planCut(placed, image);
  return { image, plan, pixels: plan.passThrough ? 0 : plan.cw * plan.ch };
}
