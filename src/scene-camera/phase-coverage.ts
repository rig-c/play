import { activeBones, documentPageLookup, drawnRegions, regionPageUvs, type CompiledDocument, type LiveTrack } from '@rig-c/core/core';
import type { CanvasViewport } from '../CanvasRenderer.js';
import { edgeTolerance, PhaseRefusal } from './phase-math.js';
import { finite, positive } from './validation.js';
import type { OutputSize } from './viewport.js';

export function proveOpaqueBackdrop(
  doc: CompiledDocument, pose: LiveTrack['first'], backdrop: string, pageImages: ReadonlyMap<string, HTMLImageElement>,
): void {
  const slot = doc.slots.find(slot => slot.name === backdrop);
  const attachment = slot?.setup == null ? undefined
    : doc.skins.find(skin => skin.name === 'default')?.attachments[backdrop]?.[slot.setup];
  const drawn = pose.drawn.find(drawn => drawn.slot === backdrop);
  const row = pose.slots.find(row => row[0] === backdrop);
  if (!slot || !activeBones(doc).has(slot.bone) || attachment?.kind !== 'region' || attachment.sequenceCount !== undefined
    || drawn?.kind !== 'region' || drawn.colour[3] !== 1 || row?.[5] !== 1 || row[8] !== 'Normal' || doc.pages === null) {
    throw new PhaseRefusal('coverage', `backdrop ${JSON.stringify(backdrop)} needs a stable opaque normal-blend region`);
  }
  const { drawn: regions } = drawnRegions(doc, pose.shown, [backdrop], {
    lookup: documentPageLookup(doc.pages), sequences: new Map(),
  });
  const found = regions?.[0]?.found;
  const image = found && pageImages.get(found.page.name);
  if (!found || !image || !positive(image.naturalWidth) || !positive(image.naturalHeight)) {
    throw new PhaseRefusal('coverage', 'the backdrop atlas page has no loaded image');
  }

  const uv = regionPageUvs(found.region, found.page);
  const xs = uv.filter((_, i) => i % 2 === 0), ys = uv.filter((_, i) => i % 2 === 1);
  function footprint(values: number[], size: number): [number, number] {
    const lo = Math.min(...values), hi = Math.max(...values);
    if (!(0 <= lo && lo < hi && hi <= 1)) throw new PhaseRefusal('coverage', 'invalid backdrop atlas UV bounds');
    // Sample positions are relative to texel centres. Include both bilinear
    // taps at each limit; WebGL clamps at the page edge.
    const float32Guard = 4 * 2 ** -24 * size;
    return [
      Math.max(0, Math.floor(lo * size - 0.5 - float32Guard)),
      Math.min(size, Math.floor(hi * size - 0.5 + float32Guard) + 2),
    ];
  }
  const [left, right] = footprint(xs, image.naturalWidth);
  const [top, bottom] = footprint(ys, image.naturalHeight);
  const width = right - left, height = bottom - top;
  const canvas = image.ownerDocument.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) throw new Error('no 2D context');
    context.drawImage(image, left, top, width, height, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] !== 255) throw new PhaseRefusal('coverage', 'the backdrop atlas region or its bilinear support has nonopaque texels');
    }
  } catch (error) {
    if (error instanceof PhaseRefusal) throw error;
    throw new PhaseRefusal('coverage', 'the backdrop atlas pixels could not be read');
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function coverageProof(quad: readonly number[]) {
  if (quad.length !== 8 || !quad.every(finite)) throw new PhaseRefusal('coverage', 'invalid backdrop quad');
  const edges = [0, 2, 4, 6].map((i) => {
    const next = (i + 2) % 8;
    const dx = quad[next] - quad[i], dy = quad[next + 1] - quad[i + 1];
    const length = Math.hypot(dx, dy);
    const nx = -dy / length, ny = dx / length;
    const opposite = (i + 4) % 8, far = (i + 6) % 8;
    const winding = Math.sign(nx * (quad[opposite] - quad[i]) + ny * (quad[opposite + 1] - quad[i + 1]));
    if (!positive(length) || winding === 0 ||
      !(winding * (nx * (quad[far] - quad[i]) + ny * (quad[far + 1] - quad[i + 1])) > 0)) {
      throw new PhaseRefusal('coverage', 'backdrop needs a convex, nondegenerate quad');
    }
    return { i, x: nx * winding, y: ny * winding, dx, dy };
  });
  return (at: number, corners: readonly number[], view: CanvasViewport, output: OutputSize, zoom: number) => {
    const left = view.x, top = view.y + view.height;
    const right = left + output.width / zoom, bottom = top - output.height / zoom;
    if (corners.length !== 8 || !corners.every(finite) || ![left, top, right, bottom].every(finite) ||
      !(left < right && bottom < top)) {
      throw new PhaseRefusal('coverage', `nonfinite backdrop or view at ${at} compiled s`);
    }
    const tolerance = edgeTolerance(left, top, right, bottom, ...corners, ...quad);
    for (const { i, x, y, dx, dy } of edges) {
      const next = (i + 2) % 8;
      if (Math.abs(corners[next] - corners[i] - dx) > tolerance ||
        Math.abs(corners[next + 1] - corners[i + 1] - dy) > tolerance) {
        throw new PhaseRefusal('coverage', `backdrop quad changes shape at ${at} compiled s`);
      }
      const a = x >= 0 ? left : right, b = y >= 0 ? bottom : top;
      const margin = x * (a - corners[i]) + y * (b - corners[i + 1]);
      if (!finite(margin) || margin < -tolerance) {
        throw new PhaseRefusal('coverage', `backdrop edge ${i / 2} has margin ${margin} scene px at ${at} compiled s`);
      }
    }
  };
}
