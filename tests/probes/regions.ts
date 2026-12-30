import { type RegionImage, revokeRegions, unpackRegions } from '../../src/index';
import { alive, loadImage, makePageImage, trackObjectUrls } from './images';
import { parseAtlas } from '../atlasLayout';
import { pngUrl, readImagePixels } from './png';
import { regionPageUvs } from '@rig-c/core/core';

/** One atlas page, two regions, neither covering the page. */
const CUT_ATLAS = `part.png
size: 64, 32
half-left
bounds: 0, 0, 32, 32
half-right
bounds: 32, 0, 32, 32
`;

/**
 * Whole-page regions (the one-part-per-page shape) plus the two cases that
 * must still be cut: a sub-rect, and a rotated region covering its page.
 */
const WHOLE_PAGE_ATLAS = `part.png
size: 64, 32
whole
bounds: 0, 0, 64, 32
sub
bounds: 0, 0, 32, 32

rot.png
size: 32, 64
whole-rotated
bounds: 0, 0, 64, 32
rotate: true
`;

/** Second page has no image, so unpackRegions throws after minting the first. */
const MISSING_PAGE_ATLAS = `part.png
size: 64, 32
half-left
bounds: 0, 0, 32, 32

missing.png
size: 64, 32
orphan
bounds: 0, 0, 32, 32
`;

export interface RegionEntry {
  name: string;
  url: string;
  width: number;
  height: number;
}

export interface UnpackProbeResult {
  /** Page image URL, created by the harness — i.e. caller-owned. */
  pageUrl: string;
  /** Object URLs created while unpackRegions ran. */
  createdUrls: string[];
  /** Object URLs revoked by revokeRegions(), which is called twice. */
  revokedUrls: string[];
  regions: RegionEntry[];
  /** Whether each URL still resolves, sampled before/after revokeRegions(). */
  aliveBefore: Record<string, boolean>;
  aliveAfter: Record<string, boolean>;
}

export interface PassThroughProbeResult {
  /** Page image URLs by page name, all caller-owned. */
  pageUrls: Record<string, string>;
  createdUrls: string[];
  regions: RegionEntry[];
  aliveAfter: Record<string, boolean>;
}

export interface UnpackFailureProbeResult {
  /** Message of the error unpackRegions threw ('' if it did not throw). */
  message: string;
  createdUrls: string[];
  revokedUrls: string[];
  aliveAfter: Record<string, boolean>;
}

export function entries(images: Map<string, RegionImage>): RegionEntry[] {
  return [...images].map(([name, image]) => ({
    name,
    url: image.url,
    width: image.width,
    height: image.height,
  }));
}

export async function unpackProbe(): Promise<UnpackProbeResult> {
  const page = await makePageImage(64, 32);
  const layout = parseAtlas(CUT_ATLAS);
  const pageImages = new Map([['part.png', page.image]]);

  const unpacked = await trackObjectUrls(() => unpackRegions(layout, pageImages));
  const regions = entries(unpacked.result);
  const urls = [page.url, ...regions.map((region) => region.url)];
  const aliveBefore = await alive(urls);

  // Twice: revoking is documented as idempotent, and a double free would
  // show up as a duplicate in revokedUrls.
  const revoke = await trackObjectUrls(async () => {
    revokeRegions(unpacked.result);
    revokeRegions(unpacked.result);
  });

  return {
    pageUrl: page.url,
    createdUrls: unpacked.created,
    revokedUrls: revoke.revoked,
    regions,
    aliveBefore,
    aliveAfter: await alive(urls),
  };
}

export async function passThroughProbe(): Promise<PassThroughProbeResult> {
  const part = await makePageImage(64, 32);
  const rot = await makePageImage(32, 64);
  const layout = parseAtlas(WHOLE_PAGE_ATLAS);
  const pageImages = new Map([
    ['part.png', part.image],
    ['rot.png', rot.image],
  ]);

  const unpacked = await trackObjectUrls(() => unpackRegions(layout, pageImages));
  const regions = entries(unpacked.result);
  revokeRegions(unpacked.result);

  return {
    pageUrls: { 'part.png': part.url, 'rot.png': rot.url },
    createdUrls: unpacked.created,
    regions,
    aliveAfter: await alive([part.url, rot.url, ...regions.map((region) => region.url)]),
  };
}

export async function unpackFailureProbe(): Promise<UnpackFailureProbeResult> {
  const page = await makePageImage(64, 32);
  const layout = parseAtlas(MISSING_PAGE_ATLAS);
  const pageImages = new Map([['part.png', page.image]]);

  const attempt = await trackObjectUrls(async () => {
    try {
      await unpackRegions(layout, pageImages);
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });

  return {
    message: attempt.result,
    createdUrls: attempt.created,
    revokedUrls: attempt.revoked,
    aliveAfter: await alive(attempt.created),
  };
}

/**
 * Orientation of a 90°-packed cut (#49).
 *
 * The packer stores such a region turned counter-clockwise, and the runtime's
 * UVs are what say so: `u`/`v` come from the packed rect's top-left corner and,
 * at `degrees === 90`, `u2`/`v2` from `x + height` / `y + width` — the rect's
 * far edges — and the artwork's corners, in the rigid tier's order BL, UL, UR,
 * BR, carry (u2, v2), (u, v2), (u, v), (u2, v). So the artwork's top-left
 * corner is the packed rect's bottom-left. Every release up to 0.7.0 turned the
 * rect the same way the packer had, and the bitmap came out 180° round.
 *
 * Nothing in this probe rotates anything, which is the point: the rotated
 * fixtures that existed before it could not see that, because the only
 * reference they had for a turned bitmap reimplemented the cut's own transform
 * — and a reference that shares the convention agrees with the code under test
 * whichever way both are wrong. Here the page is painted as exact bytes, cut by
 * the shipped `unpackRegions`, and handed back whole beside the region's corner
 * UVs as `rig-c/core` computes them (`regionPageUvs` — the UVs the package's
 * adapter hands the canvas mode, which rigc holds to spine-core's
 * `sequence.getUVs` in its own gate); which page texel each UV names is derived
 * in the spec, from the UVs. `tests/invariants.spec.ts` pins those UVs against
 * a hand-written expectation.
 *
 * Two fixtures, because "covers its page" and "is cut" are different questions:
 * a rotated region that covers its page must still be cut (the pass-through
 * would hand back artwork lying on its side), and one that does not cover it is
 * the cut path proper.
 */

/** A glyph packed rotated on a page it does not cover. */
const ROTATED_CUT_ATLAS = `glyph.png
size: 32, 24
glyph
bounds: 4, 2, 12, 20
rotate: true
`;

/** The same glyph packed rotated onto a page that is exactly its rect. */
const ROTATED_WHOLE_ATLAS = `turned.png
size: 20, 12
turned
bounds: 0, 0, 12, 20
rotate: true
`;

/** Quadrants of the packed rect, clockwise from the rect's own top-left. */
const ROTATED_CUT_QUADRANTS = ['#e02020', '#20c040', '#2050e0', '#e0c020'] as const;

/** Outside the packed rect — a cut that read the wrong rect carries it. */
const ROTATED_CUT_SURROUND = '#101820';

export interface PixelGrid {
  width: number;
  height: number;
  /** '#rrggbbaa' per pixel, row-major. */
  pixels: string[];
}

export interface RotatedCutSample {
  /** The region as the atlas states it: packed bounds and rotation, and its corner UVs. */
  region: {
    name: string;
    x: number;
    y: number;
    /** Artwork size; the rect it occupies on the page is height × width. */
    width: number;
    height: number;
    degrees: number;
    /** `regionPageUvs`: u, v pairs at the corners BL, UL, UR, BR. */
    uvs: number[];
  };
  page: PixelGrid;
  cut: PixelGrid;
  /** False when unpackRegions handed the page URL back instead of cutting. */
  minted: boolean;
}

export interface RotatedCutProbeResult {
  /** Rotated, and smaller than its page. */
  sub: RotatedCutSample;
  /** Rotated, and exactly its page. */
  whole: RotatedCutSample;
}

/**
 * RGBA bytes for a page carrying one packed rect in four corner colours.
 *
 * The rect is written in *page* coordinates — where the packer put it — and
 * nothing here knows which of its corners the artwork's top-left is. Four
 * distinct quadrants make every one of the eight orientations of the bitmap a
 * different picture, so no flip and no quarter-turn can pass the assertion.
 */
function packedGlyphPage(
  pageWidth: number,
  pageHeight: number,
  rect: { x: number; y: number; width: number; height: number },
): Uint8ClampedArray {
  const rgba = (hex: string): [number, number, number, number] => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
    255,
  ];
  const surround = rgba(ROTATED_CUT_SURROUND);
  const quadrants = ROTATED_CUT_QUADRANTS.map(rgba);
  const pixels = new Uint8ClampedArray(pageWidth * pageHeight * 4);
  for (let y = 0; y < pageHeight; y++) {
    for (let x = 0; x < pageWidth; x++) {
      const inside =
        x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      let colour = surround;
      if (inside) {
        const right = x - rect.x >= rect.width / 2;
        const bottom = y - rect.y >= rect.height / 2;
        colour = quadrants[bottom ? (right ? 2 : 3) : right ? 1 : 0];
      }
      pixels.set(colour, (y * pageWidth + x) * 4);
    }
  }
  return pixels;
}

/** A bitmap's pixels as '#rrggbbaa', row-major — the spec does the deriving. */
function pixelGrid(image: HTMLImageElement): PixelGrid {
  const { data, width, height } = readImagePixels(image);
  const pixels: string[] = [];
  for (let at = 0; at < data.length; at += 4) {
    let hex = '#';
    for (let channel = 0; channel < 4; channel++) {
      hex += data[at + channel].toString(16).padStart(2, '0');
    }
    pixels.push(hex);
  }
  return { width, height, pixels };
}

/** One rotated region cut by the shipped path, with the page it came from. */
async function rotatedCutSample(
  atlasText: string,
  pageName: string,
  pageWidth: number,
  pageHeight: number,
  /** The rect on the page, as the packer wrote it: the artwork's transpose. */
  rect: { x: number; y: number; width: number; height: number },
): Promise<RotatedCutSample> {
  const pageUrl = pngUrl(packedGlyphPage(pageWidth, pageHeight, rect), pageWidth, pageHeight);
  const image = await loadImage(pageUrl);
  const layout = parseAtlas(atlasText);

  const images = await unpackRegions(layout, new Map([[pageName, image]]));
  const page = layout[0];
  const region = page.regions[0];
  const cut = images.get(region.name);
  if (!cut) throw new Error(`region ${region.name} missing from the unpack`);
  const uvs = regionPageUvs(
    { ...region, offsetX: 0, offsetY: 0, originalWidth: region.width, originalHeight: region.height },
    page,
  );
  const sample: RotatedCutSample = {
    region: {
      name: region.name,
      x: region.x,
      y: region.y,
      width: region.width,
      height: region.height,
      degrees: region.degrees,
      uvs,
    },
    page: pixelGrid(image),
    cut: pixelGrid(await loadImage(cut.url)),
    minted: cut.url !== pageUrl,
  };
  revokeRegions(images);
  URL.revokeObjectURL(pageUrl);
  return sample;
}

export async function rotatedCutProbe(): Promise<RotatedCutProbeResult> {
  return {
    sub: await rotatedCutSample(ROTATED_CUT_ATLAS, 'glyph.png', 32, 24, {
      x: 4,
      y: 2,
      width: 20,
      height: 12,
    }),
    whole: await rotatedCutSample(ROTATED_WHOLE_ATLAS, 'turned.png', 20, 12, {
      x: 0,
      y: 0,
      width: 20,
      height: 12,
    }),
  };
}
