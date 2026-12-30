import type { BlendMode, PosedClip, PosedSlot } from '../posedFrame.js';
import { composedClips } from './clips.js';
import { drawablePage } from './page.js';

const BLEND_CODE: Record<BlendMode, number> = { Normal: 0, Additive: 1, Multiply: 2, Screen: 3 };

/** Append the variable-length slot records after the renderer's fixed header. */
export function appendSlots(
  order: PosedSlot[], pages: ReadonlyMap<string, HTMLImageElement>, stockClipping: boolean,
  buffer: Float64Array<ArrayBuffer>, refs: unknown[], offset: number,
) {
  let n = offset;
  let sig = buffer;
  const need = (k: number): void => {
    if (n + k > sig.length) {
      const grown = new Float64Array(Math.max(sig.length * 2, n + k));
      grown.set(sig.subarray(0, n));
      sig = grown;
    }
  };
  let lastClip: PosedClip | undefined;
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    const v = slot.kind === 'region' ? slot.corners : slot.vertices;
    const clip = slot.clip;
    need(10 + v.length + (clip && clip !== lastClip ? clip.polygon.length + 3 : 1));
    sig[n++] = slot.kind === 'region' ? 0 : 1;
    sig[n++] = BLEND_CODE[slot.blend];
    const t = slot.tint;
    sig[n++] = t[0];
    sig[n++] = t[1];
    sig[n++] = t[2];
    sig[n++] = t[3];
    const d = slot.dark;
    sig[n++] = d ? d[0] : -1;
    sig[n++] = d ? d[1] : -1;
    sig[n++] = d ? d[2] : -1;
    sig[n++] = v.length;
    for (let k = 0; k < v.length; k++) sig[n++] = v[k];
    if (!clip) {
      sig[n++] = 0;
    } else if (clip === lastClip) {
      sig[n++] = 1;
    } else {
      sig[n++] = 2;
      sig[n++] = (clip.inverse ? 1 : 0) + (clip.convex ? 2 : 0);
      sig[n++] = clip.polygon.length;
      for (let k = 0; k < clip.polygon.length; k++) sig[n++] = clip.polygon[k];
      lastClip = clip;
    }
    if (stockClipping && clip && clip.polygon.length >= 6) {
      const composed = composedClips.get(slot);
      need(1);
      sig[n++] = composed ? 1 : 0;
      if (composed) {
        // Identical projected inputs can round differently when cut in stock space.
        const { source, shift, origin, scale } = composed;
        const vertices = source.kind === 'region' ? source.corners : source.vertices;
        const polygon = source.clip!.polygon;
        need(8 + vertices.length + polygon.length);
        sig[n++] = shift.x;
        sig[n++] = shift.y;
        sig[n++] = origin.x;
        sig[n++] = origin.y;
        sig[n++] = scale.x;
        sig[n++] = scale.y;
        sig[n++] = vertices.length;
        for (let k = 0; k < vertices.length; k++) sig[n++] = vertices[k];
        sig[n++] = polygon.length;
        for (let k = 0; k < polygon.length; k++) sig[n++] = polygon[k];
      }
    }
    refs.push(drawablePage(pages, slot.page), slot.uvs);
    if (slot.kind === 'mesh') refs.push(slot.triangles);
  }
  return { sig, n };
}
