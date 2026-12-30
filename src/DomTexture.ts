import { type CutPlan, cutBackingPixels, planCut } from './dom-texture/cut-plan.js';
import { cutAll } from './dom-texture/cut-queue.js';

/**
 * Where one region sits on its page — the fields of a model document's
 * `pages[].regions[]` entry (`ModelPageRegion` in rig-c) that a cut reads.
 * `width` and `height` are the artwork's own, unrotated: a region packed at
 * `degrees: 90` occupies a `height × width` rect on the page.
 */
export interface PageRegion {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  degrees: number;
}

/**
 * One page of the layout `unpackRegions` cuts from — a model document's
 * `pages[]` entry. `width`/`height` are the page's *declared* size (the atlas
 * `size:` line the build wrote), not necessarily the image's.
 */
export interface PageLayout {
  name: string;
  width: number;
  height: number;
  /** Whether the page's texels are premultiplied by their alpha (absent: false). */
  pma?: boolean;
  regions: readonly PageRegion[];
}

/** One region with its page, in the order the layout lists them. */
interface PlacedRegion {
  region: PageRegion;
  page: PageLayout;
}

export interface RegionImage {
  /**
   * URL of the unpacked (rotation-restored) region pixels: a blob URL minted
   * by unpackRegions, the page image URL itself when the region covers its
   * whole page, or anything the caller put there in a hand-built map.
   */
  url: string;
  /**
   * Unpacked width in **atlas units** — the region's own `width`, not the
   * bitmap's pixel width. The two differ whenever the page image ships at a
   * resolution its atlas `size:` line does not mention (see cutRegion): a
   * half-resolution page yields a bitmap half this wide. This is the layout
   * box the rigid tier writes onto its `<img>` and the denominator of the CSS
   * matrix it builds, so it stays in the frame the skeleton is authored in
   * and the browser scales the bitmap into it — the same thing a GPU does
   * when it samples normalized UVs from a texture of any resolution.
   */
  width: number;
  /** Unpacked height in atlas units — see `width`. */
  height: number;
}

/** One region's page-backed source, without an encoded per-region URL. */
export interface AtlasRegion {
  readonly page: PageLayout;
  readonly region: PageRegion;
  readonly image: HTMLImageElement;
}

/** Maps atlas entries in layout order; duplicate names keep the last entry. */
export function createAtlasRegions(
  pages: readonly PageLayout[],
  images: ReadonlyMap<string, HTMLImageElement>,
): Map<string, AtlasRegion> {
  const result = new Map<string, AtlasRegion>();
  for (const page of pages) {
    const image = images.get(page.name);
    if (!image) throw new Error(`Missing page image: ${page.name}`);
    for (const region of page.regions) result.set(region.name, { page, region, image });
  }
  return result;
}

/** @internal Paints native region pixels without encoding them. */
export function drawAtlasRegion(canvas: HTMLCanvasElement, entry: AtlasRegion, ratio?: number): void {
  const plan = planCut(entry, entry.image);
  paintRegion(canvas, entry, entry.image, plan, ratio);
}

/**
 * Blob URLs minted by unpackRegions, i.e. the ones this module owns.
 *
 * Ownership has to be tracked because a RegionImage map is not necessarily
 * ours: callers may hand the renderer a map built from their own URLs (loose
 * part PNGs need no unpacking at all). revokeRegions() therefore frees only
 * what is listed here and leaves caller-owned URLs untouched.
 */
const ownedUrls = new Set<string>();

/** Revokes `url` if unpackRegions minted it. Idempotent, caller-safe. */
function revokeOwned(url: string): void {
  if (!ownedUrls.delete(url)) return;
  URL.revokeObjectURL(url);
}

/**
 * Page pixels in the alpha convention a DOM/canvas2d consumer needs: the page
 * image itself, or the derived canvas below when the page is premultiplied.
 */
export type PageSource = HTMLImageElement | HTMLCanvasElement;

/**
 * Straight-alpha derivations of `pma: true` page images, one per image.
 *
 * Spine's texture packer premultiplies by default, and an atlas says so with a
 * `pma: true` page line: the file's RGB is already multiplied by its alpha. The
 * DOM and canvas 2D have no such mode — an <img> and `drawImage` composite
 * straight alpha by definition, so they multiply by alpha again and every
 * semi-transparent texel comes out darker than it was authored (#37). Both
 * consumers of that convention here — the region cuts below and the canvas2d
 * mesh raster in DomRenderer — therefore read this derivation instead of
 * the page, and it is *shared*: deriving per consumer would pay for the same
 * page once per renderer and once again for the load.
 *
 * (The GL mesh backend needs no derivation. It consumes premultiplied texels by
 * construction, so it just skips `UNPACK_PREMULTIPLY_ALPHA_WEBGL` at upload —
 * lossless, and the reason the two backends differ at all on such a page.)
 *
 * Weak by the page image, exactly like the GL texture cache: this package never
 * pins the caller's image, and a page the caller drops takes its derivation
 * with it. So nothing has to be freed by hand and `dispose()` stays out of it —
 * the ownership boundary is the same one `revokeRegions` respects.
 *
 * **What it costs while alive:** one page-sized canvas per `pma` page image
 * (4 bytes/px — 1 MiB for a 1024×256 page, 16 MiB for a 2048×2048 one), held
 * for as long as the caller holds the page. It is deliberately *not* charged to
 * the cut-backing budget below: that budget bounds the canvases in flight
 * during a load, a peak that appears and drains, while this sits alongside the
 * decoded page itself for the page's whole life — the same category as the
 * decoded pages the budget already documents as resident throughout.
 */
const straightAlphaPages = new WeakMap<HTMLImageElement, PageSource>();

/** Derivations performed since load — see straightAlphaDerivations(). */
let derivationCount = 0;

/**
 * How many straight-alpha page derivations have been built in this document.
 *
 * Deterministic (no GC in the path) and monotonic, so a test reads it before
 * and after and asserts the *difference*. Exported for the tests only — it is
 * not re-exported from index.ts and the `exports` map denies deep imports, so
 * it is not package API. (The same arrangement as `liveTextureCount` on the GL
 * blitter, and for the same reason: a cache that works is invisible.)
 */
export function straightAlphaDerivations(): number {
  return derivationCount;
}

/**
 * The page as a straight-alpha source: the image itself when `pma` is false,
 * otherwise its (cached) un-premultiplied derivation.
 *
 * `rgb = round(rgb * 255 / a)`, clamped, with `a === 0` left at (0,0,0,0) —
 * there is no colour to recover from a fully transparent texel.
 *
 * **Precision.** The division is done in 8 bits and cannot be done anywhere
 * else: a 2D canvas stores premultiplied colour, so `getImageData` hands back
 * `round(round(u * a / 255) * 255 / a)` for a file value `u`, already quantized
 * by the read (measured on both engines: put→get moves a value by up to 127 at
 * a = 1). The colour a low-alpha texel composites to is therefore off by at
 * most ~min(a, 127.5/a + 0.5) of 255 — nothing at a = 255 or a = 0, ≤ 1 above
 * a = 128, worst ~12 around a = 11, and bounded by `a` below that. Writing the
 * values back is exact, not a second premultiply: the canvas quantizer is
 * idempotent, so putting a value that came out of it stores it unchanged
 * (measured: a second round trip moves nothing on either engine). The remaining
 * error is one-way rounding on near-invisible texels, against a defect that
 * darkened every semi-transparent texel by up to 59 luma.
 *
 * A page image that cannot be read — no 2D context, or a cross-origin image
 * without CORS, where `getImageData` throws — falls back to the page itself and
 * caches *that*: the colour is then as wrong as it is today, but it happens
 * once per image instead of once per frame, and no frame throws. (The cut path
 * already fails on such an image at `toBlob`, so only the mesh tier can get
 * here.) An image that has not decoded yet is left uncached, so the derivation
 * happens once it has.
 */
export function straightAlphaSource(page: HTMLImageElement, pma: boolean): PageSource {
  if (!pma) return page;
  const cached = straightAlphaPages.get(page);
  if (cached) return cached;

  const width = page.naturalWidth;
  const height = page.naturalHeight;
  // Nothing to read yet: decide later rather than caching an empty canvas.
  if (!(width > 0) || !(height > 0)) return page;

  const derived = unpremultiply(page, width, height);
  straightAlphaPages.set(page, derived);
  if (derived !== page) derivationCount++;
  return derived;
}

/** The pixel pass behind straightAlphaSource; `page` back on any read failure. */
function unpremultiply(page: HTMLImageElement, width: number, height: number): PageSource {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // No willReadFrequently: this reads once and is then a drawImage *source*
  // for the rest of its life, which wants the accelerated surface.
  const ctx = canvas.getContext('2d');
  if (!ctx) return page;
  ctx.drawImage(page, 0, 0);
  let pixels: ImageData;
  try {
    pixels = ctx.getImageData(0, 0, width, height);
  } catch {
    // Tainted canvas (cross-origin page image, no CORS).
    return page;
  }
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 255) continue;
    if (a === 0) {
      // Nothing to divide by, and nothing there to see.
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      continue;
    }
    const scale = 255 / a;
    // Rounded explicitly: assigning a fraction to a Uint8ClampedArray rounds
    // half-to-even, which is not the rule stated above.
    data[i] = Math.min(255, Math.round(data[i] * scale));
    data[i + 1] = Math.min(255, Math.round(data[i + 1] * scale));
    data[i + 2] = Math.min(255, Math.round(data[i + 2] * scale));
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

/**
 * One region's bitmap: the whole-page pass-through, or a cut canvas encoded to
 * a blob URL this module then owns.
 *
 * The cut is a **1:1 copy of the source rect** planCut located — never a
 * resample — so the bitmap has the native resolution of those pixels, while
 * the `RegionImage` sizes reported alongside it stay in atlas units. A page
 * shipped at half resolution therefore costs a quarter of the cut pixels and
 * still poses identically; upscaling the cut back to declared size would only
 * quadruple the pixels and add a resample.
 *
 * Everything before the `toBlob` await runs synchronously, so calling this is
 * what "starts" a cut: the canvas is painted and the encode is handed to the
 * browser before control comes back.
 */
async function cutRegion(
  placed: PlacedRegion,
  pageImages: ReadonlyMap<string, HTMLImageElement>,
  encoding: RegionEncoding,
): Promise<RegionImage> {
  const { region, page } = placed;
  const image = pageImages.get(page.name);
  if (!image) throw new Error(`Missing page image: ${page.name}`);

  const w = region.width;
  const h = region.height;
  const plan = planCut(placed, image);
  if (plan.passThrough) return { url: image.src, width: w, height: h };

  const canvas = document.createElement('canvas');
  paintRegion(canvas, placed, image, plan);

  // A `data:` URL is the same PNG inline: nothing is minted, so nothing is
  // owned and `revokeRegions` has nothing to free. It is for a consumer whose
  // content policy or snapshotting does not carry `blob:`; it costs the
  // base64 string per region for as long as the map lives.
  if (encoding === 'data') return { url: canvas.toDataURL('image/png'), width: w, height: h };

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
  });
  const url = URL.createObjectURL(blob);
  ownedUrls.add(url);
  return { url, width: w, height: h };
}

/** The identical native-pixel producer for encoded regions and atlas canvases. */
function paintRegion(canvas: HTMLCanvasElement, placed: PlacedRegion, image: HTMLImageElement, plan: CutPlan, ratio?: number): void {
  canvas.width = ratio === undefined ? plan.cw : Math.min(plan.cw, Math.max(1, Math.ceil(placed.region.width * ratio)));
  canvas.height = ratio === undefined ? plan.ch : Math.min(plan.ch, Math.max(1, Math.ceil(placed.region.height * ratio)));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');

  if (ratio !== undefined) {
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(canvas.width / plan.cw, canvas.height / plan.ch);
  }
  if (placed.region.degrees === 90) {
    // The region is packed rotated. Turn the destination frame back so the
    // source rect, drawn at its own size, lands upright and fills the canvas —
    // and turn it *clockwise*, which is derived from spine-core's UVs rather
    // than from anything this file does.
    //
    // `TextureAtlas` takes `u`/`v` from the packed rect's top-left corner and,
    // at `degrees === 90`, `u2`/`v2` from `x + height` / `y + width` — the
    // rect's far edges. `RegionAttachment` then hands the artwork's corners out
    // in the rigid tier's own order, BL, UL, UR, BR, as
    //
    //   BL (u2, v2)   UL (u, v2)   UR (u, v)   BR (u2, v)
    //
    // so the artwork's top-left corner is the packed rect's *bottom-left* and
    // its top-right is the rect's *top-left*: the artwork's top edge runs up
    // the rect's left edge, which is a packer that turned it counter-clockwise.
    //
    // `translate(cw, 0); rotate(+π/2)` maps a pixel (x, y) of the source rect —
    // sw × sh on the page, and cw = sh, ch = sw — to canvas (cw − y, x), which
    // is that turn undone:
    //
    //   packed bottom-left  (0, sh)   → (0, 0)    the cut's top-left     = UL
    //   packed top-left     (0, 0)    → (cw, 0)   the cut's top-right    = UR
    //   packed top-right    (sw, 0)   → (cw, ch)  the cut's bottom-right = BR
    //   packed bottom-right (sw, sh)  → (0, ch)   the cut's bottom-left  = BL
    //
    // Until #49 this was `translate(0, ch); rotate(−π/2)`, mapping (x, y) to
    // (y, ch − x): a *second* counter-clockwise turn, landing the artwork's
    // top-left at the cut's bottom-right. The bitmap came out 180° round, and
    // since `renderRegion` pins a bitmap's top-left to the attachment's UL
    // corner either way, every rotated rigid part was drawn inverted — from the
    // first commit of this package to 0.7.0. The mesh tier never was: it
    // samples the page through the UVs above.
    ctx.translate(plan.cw, 0);
    ctx.rotate(Math.PI / 2);
  }
  // Straight alpha on a premultiplied page, since the cut is encoded to a PNG
  // and shown in an <img>. The rect was planned against the image, and the
  // derivation is that image's own size, so the coordinates carry over
  // unchanged — including on a page that ships at another resolution.
  const source = straightAlphaSource(image, placed.page.pma === true);
  ctx.drawImage(source, plan.sx, plan.sy, plan.sw, plan.sh, 0, 0, plan.sw, plan.sh);

}

/**
 * How a cut region's PNG is handed to the `<img>`: a `blob:` URL this module
 * owns and `revokeRegions` frees (the default), or a `data:` URL that owns
 * nothing and needs no revoke.
 */
export type RegionEncoding = 'blob' | 'data';

export interface UnpackRegionsOptions {
  /** `'blob'` by default. */
  encoding?: RegionEncoding;
}

/**
 * Cuts every region of a page layout — a model document's `pages` section —
 * out of its page image into its own bitmap once at load time, restoring 90°
 * packing rotation, so the per-frame path never touches a canvas. Returns
 * image URLs keyed by region name. `pageImages` is keyed by page name.
 * `loadModel` calls this; it is exported for callers whose page images do not
 * come from a URL.
 *
 * This is a loading-pipeline step, not a rendering step: after this runs,
 * rendering is pure DOM (one <img> per slot, one CSS matrix write per frame).
 *
 * A region that covers its whole page unrotated skips the cut and reuses the
 * page image URL — see the pass-through in planCut.
 *
 * **A page may ship at a resolution its atlas does not declare.** Half-size
 * texture builds and @2x variants are normal, and no option is needed for
 * them: a region's bounds are read relative to the declared page size and
 * scaled onto the image's natural size, which is exactly how spine-core
 * derives the UVs the mesh tier already samples with. Each bitmap comes out at
 * the native resolution of the pixels it was cut from, and the `RegionImage`
 * sizes beside it stay in atlas units, so nothing downstream has to know.
 *
 * *Behaviour change (0.5.1 → next).* An atlas whose `size:` line is simply
 * wrong — bounds written in image pixels under a page declared some other size
 * — used to be cut "as the coordinates say", because the cut read the image
 * directly. It is now read the way every other Spine runtime reads it:
 * relative to the declared size. Such an atlas rendered with a skewed mesh
 * tier and an intact rigid tier before; now both tiers agree, and the fix is
 * to correct the `size:` line.
 *
 * **The cuts run concurrently.** PNG encoding is asynchronous and the browser
 * does it off the main thread, so the encodes are started together and awaited
 * together instead of one `toBlob` per iteration: awaited in series a load
 * costs the *sum* of every encode, which a throttled document turns into one
 * full throttle period per region (measured: a single 8×8 `toBlob` took 7.5 s
 * to call back in a hidden desktop Chromium pane). How many run at once is
 * bounded by CUT_BACKING_BUDGET_PX above, not by an option.
 *
 * Concurrency changes nothing a caller can observe:
 *
 * - **Order.** The returned map is keyed in layout order — pages in order,
 *   each page's regions in order, which is the atlas's own order — whatever
 *   order the blobs arrive in: the map is built after the cuts settle, from
 *   the region list, not from the arrivals.
 * - **Duplicate names.** The last region of a given name in atlas order wins,
 *   and the shadowed URL is revoked (and dropped from the ledger) rather than
 *   stranded.
 * - **Failure.** Every URL this call minted is revoked before the error
 *   propagates, *including cuts that were still in flight when the first
 *   failure happened* — their blobs arrive later, and a load that walked away
 *   from them would mint owned URLs nobody could ever revoke. So a failure
 *   stops new cuts from starting but still waits for the started ones, and the
 *   error it raises is the one from the earliest region in atlas order (what
 *   the serial loop used to throw). Nothing here rejects unobserved.
 *
 * The blob URLs stay alive until revokeRegions() frees them — a document-wide
 * allocation the GC cannot reclaim on its own. Callers that load and unload
 * skeletons repeatedly (cutscenes, level transitions) must pair every
 * unpackRegions() with a revokeRegions(); a caller that loads once for the
 * page lifetime can ignore it.
 */
export async function unpackRegions(
  pages: readonly PageLayout[],
  pageImages: ReadonlyMap<string, HTMLImageElement>,
  options: UnpackRegionsOptions = {},
): Promise<Map<string, RegionImage>> {
  const encoding = options.encoding ?? 'blob';
  if (encoding !== 'blob' && encoding !== 'data') throw new Error(`encoding must be 'blob' or 'data', got ${String(options.encoding)}`);
  const regions: PlacedRegion[] = pages.flatMap((page) => page.regions.map((region) => ({ region, page })));
  return cutAll(regions,
    region => cutBackingPixels(region, pageImages),
    region => cutRegion(region, pageImages, encoding),
    revokeOwned,
  );
}

/**
 * Frees the blob URLs unpackRegions minted for `images` — the counterpart of
 * unpackRegions, to call once the skeletons using them are gone (after
 * `renderer.dispose()`, since a live <img> would keep pointing at a dead URL).
 *
 * Only URLs this module created are revoked: entries the caller supplied
 * itself (a hand-built map of loose part PNGs) and page images reused
 * verbatim by the whole-page pass-through are left alone. Idempotent —
 * revoking twice is a no-op, so it is safe on a map that is shared or
 * partially reused.
 *
 * The map keeps its entries; drop the reference (or reload) afterwards, since
 * the URLs no longer resolve.
 */
export function revokeRegions(images: Map<string, RegionImage>): void {
  for (const image of images.values()) revokeOwned(image.url);
}
