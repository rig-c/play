type Source = HTMLImageElement | HTMLCanvasElement;

interface CachedPage {
  url: string;
  width: number;
  height: number;
  source: Source;
}

/**
 * Straight-alpha derivations of `pma: true` page images, one per decoded image.
 *
 * Spine's texture packer premultiplies by default, and an atlas says so with a
 * `pma: true` page line: the file's RGB is already multiplied by its alpha. The
 * DOM and canvas 2D have no such mode — an <img> and `drawImage` composite
 * straight alpha by definition, so they multiply by alpha again and every
 * semi-transparent texel comes out darker than it was authored (#37). Both
 * consumers of that convention here — the region cuts and the canvas2d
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
 * the cut queue’s backing budget: that budget bounds the canvases in flight
 * during a load, a peak that appears and drains, while this sits alongside the
 * decoded page itself for the page's whole life — the same category as the
 * decoded pages the budget already documents as resident throughout.
 */
const straightAlphaPages = new WeakMap<HTMLImageElement, CachedPage>();

let derivationCount = 0;

export function derivations(): number {
  return derivationCount;
}

export function derivePage(page: HTMLImageElement): Source {
  const width = page.naturalWidth;
  const height = page.naturalHeight;
  // An element can be reused for another file, including a failed decode.
  // Never let a pending replacement inherit the previous file's pixels.
  if (!page.complete || !(width > 0) || !(height > 0)) {
    straightAlphaPages.delete(page);
    return page;
  }
  const url = page.currentSrc || page.src;
  const cached = straightAlphaPages.get(page);
  if (cached && cached.url === url && cached.width === width && cached.height === height) {
    const source = cached.source;
    // A resized canvas loses its pixels, even when the image did not change.
    if (source === page || (source.width === width && source.height === height)) return source;
  }

  const source = unpremultiply(page, width, height);
  straightAlphaPages.set(page, { url, width, height, source });
  if (source !== page) derivationCount++;
  return source;
}

/** The pixel pass behind straightAlphaSource; `page` back on any read failure. */
function unpremultiply(page: HTMLImageElement, width: number, height: number): Source {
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
    canvas.width = 0;
    canvas.height = 0;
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
