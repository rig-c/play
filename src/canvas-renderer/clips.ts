import { clipThrough, REGION_TRIANGLES } from '@rig-c/core/core';
import type { PosedClip, PosedSlot } from '../posedFrame.js';

type Point = { readonly x: number; readonly y: number };
export const composedClips = new WeakMap<PosedSlot, { source: PosedSlot; shift: Point; origin: Point; scale: Point }>();

/** @internal Keep the stock clip input for the composed Canvas2D draw. */
export function rememberComposedClip(slot: PosedSlot, source: PosedSlot, shift: Point, origin: Point, scale: Point): PosedSlot {
  if (source.clip) composedClips.set(slot, { source, shift, origin, scale });
  return slot;
}

interface ClipState {
  clipping: boolean;
  clipCount: number;
  clipSkipCount: number;
}

export function cutSlot(state: ClipState, slot: PosedSlot, clips: Map<PosedClip, boolean>) {
  const vertices = slot.kind === 'region' ? slot.corners : slot.vertices;
  const triangles = slot.kind === 'region' ? REGION_TRIANGLES : slot.triangles;
  const clip = slot.clip;
  if (!clip) return { vertices, uvs: slot.uvs, triangles };
  let applies = clips.get(clip);
  if (applies === undefined) {
    applies = state.clipping && clip.polygon.length >= 6 &&
      clip.polygon.length % 2 === 0 && clip.polygon.every(Number.isFinite);
    clips.set(clip, applies);
    if (applies) state.clipCount++;
    else state.clipSkipCount++;
  }
  if (!applies) return { vertices, uvs: slot.uvs, triangles };
  const cut = clipThrough({ polygon: clip.polygon, inverse: clip.inverse, convex: clip.convex }, vertices, triangles, slot.uvs);
  if (cut === null) {
    // A polygon the core does not draw (self-crossing, collinear): counted
    // once as skipped, and the slot drawn unclipped as for a skipped clip.
    clips.set(clip, false);
    state.clipCount--;
    state.clipSkipCount++;
    return { vertices, uvs: slot.uvs, triangles };
  }
  return cut.clipped ? cut : { vertices, uvs: slot.uvs, triangles };
}
