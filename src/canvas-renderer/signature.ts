import type { BlendMode, PosedClip, PosedSlot } from '../posedFrame.js';
import { composedClips } from './clips.js';
import { drawablePage } from './page.js';

const BLEND_CODE: Record<BlendMode, number> = { Normal: 0, Additive: 1, Multiply: 2, Screen: 3 };

// Only frozen mappings can safely skip value comparison. Keep the expensive
// frozen-array check off the steady path without retaining caller arrays.
const frozen = new WeakSet<number[]>();
function mutable(values: number[]): boolean {
  if (frozen.has(values)) return false;
  if (!Object.isFrozen(values)) return true;
  frozen.add(values);
  return false;
}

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
  // The same HTML image may finish a different decode between frames.
  let lastPage: HTMLImageElement | undefined;
  let lastClip: PosedClip | undefined;
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    const v = slot.kind === 'region' ? slot.corners : slot.vertices;
    const clip = slot.clip;
    need(11 + v.length + (clip && clip !== lastClip ? clip.polygon.length + 3 : 1));
    sig[n++] = slot.kind === 'region' ? 0 : 1;
    sig[n++] = slot.pma ? 1 : 0;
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
    const page = drawablePage(pages, slot.page);
    refs.push(page);
    if (page && page !== lastPage) {
      refs.push(page.currentSrc || page.src, page.naturalWidth, page.naturalHeight);
      lastPage = page;
    }
    // Keep identity changes observable too, including equal replacement arrays.
    refs.push(slot.uvs);
    if (mutable(slot.uvs)) {
      need(1 + slot.uvs.length);
      sig[n++] = slot.uvs.length;
      sig.set(slot.uvs, n);
      n += slot.uvs.length;
    }
    if (slot.kind === 'mesh') {
      const indices = slot.triangles;
      refs.push(indices);
      if (mutable(indices)) {
        need(1 + indices.length);
        sig[n++] = indices.length;
        sig.set(indices, n);
        n += indices.length;
      }
    }
  }
  return { sig, n };
}
