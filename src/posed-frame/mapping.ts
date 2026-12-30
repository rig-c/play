import { type DrawnRegion, meshPageUvs, type RawDrawn, regionPageUvs } from '@rig-c/core/core';
import type { FrameSource } from './source.js';

/** The page UVs a drawn mesh samples — `meshPageUvs`, kept per placement and UV array. */
export function meshUvs(source: FrameSource, found: DrawnRegion): number[] {
  const art = found.art as readonly number[];
  let byArt = source.uvs.get(found.found);
  if (byArt === undefined) {
    byArt = new Map();
    source.uvs.set(found.found, byArt);
  }
  let kept = byArt.get(art);
  if (kept === undefined) {
    kept = meshPageUvs(found.found.region, found.found.page, art);
    byArt.set(art, kept);
  }
  return kept;
}

/** The page UVs a drawn region samples — `regionPageUvs`, kept per placement. */
export function regionUvs(source: FrameSource, found: DrawnRegion): number[] {
  let kept = source.regionUvs.get(found.found);
  if (kept === undefined) {
    kept = regionPageUvs(found.found.region, found.found.page);
    source.regionUvs.set(found.found, kept);
  }
  return kept;
}

/**
 * A frozen triangle list equal, index for index, to `drawn.triangles`, kept
 * per slot and attachment for reuse by identity.
 *
 * `rig-c/core`'s `meshArraysOf` hands `RawDrawn.triangles` a frozen canonical
 * array per mesh geometry, so once verified frozen on first sight it hits
 * `cache.byRef` in O(1) by reference identity without re-scanning indices or
 * re-walking property descriptors (`Object.isFrozen`). Mutable or custom inputs
 * stay out of `byRef` and take the value-checked fallback (`cache.lists`),
 * which freezes a copy (`Object.freeze`) so retained old frames cannot be
 * mutated through shared output.
 */
export function trianglesOf(source: FrameSource, drawn: RawDrawn): number[] {
  let byAttachment = source.triangles.get(drawn.slot);
  if (byAttachment === undefined) {
    byAttachment = new Map();
    source.triangles.set(drawn.slot, byAttachment);
  }
  let cache = byAttachment.get(drawn.attachment);
  if (cache === undefined) {
    cache = { byRef: new WeakMap(), lists: [] };
    byAttachment.set(drawn.attachment, cache);
  }
  const wanted = drawn.triangles;
  const fast = cache.byRef.get(wanted);
  if (fast !== undefined) return fast;
  const frozen = Object.isFrozen(wanted);
  let kept = cache.lists.find((list) => list.length === wanted.length && list.every((v, i) => v === wanted[i]));
  if (kept === undefined) {
    kept = frozen ? (wanted as number[]) : (Object.freeze([...wanted]) as number[]);
    cache.lists.push(kept);
    cache.byRef.set(kept, kept);
  }
  if (frozen) cache.byRef.set(wanted, kept);
  return kept;
}
