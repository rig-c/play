import { triangleReadSource } from '../mesh-gl-blitter/vertices.js';
import type { PosedMesh } from '../posedFrame.js';

// A rejected GL job falls back to Canvas2D. Reject malformed indices before
// either path can cache a partial draw. Only frozen lists can reuse the check.
const checkedPairs = new WeakMap<object, number>();

export function validTopology({ triangles, vertices, uvs }: PosedMesh): boolean {
  const indices = triangleReadSource(triangles);
  const pairs = Math.floor(Math.min(vertices.length, uvs.length) / 2);
  if (vertices.length % 2 || indices.length % 3) return false;
  if (checkedPairs.get(triangles) === pairs) return true;
  for (let i = 0; i < indices.length; i++) {
    const index = indices[i];
    if (!Number.isInteger(index) || index < 0 || index >= pairs) return false;
  }
  if (indices !== triangles) checkedPairs.set(triangles, pairs);
  return true;
}

export function fitsBacking(w: number, h: number, ratio: number): boolean {
  // Allow for the grow-only canvas's 25% slack and 32-pixel rounding
  // before assigning either unsigned canvas dimension.
  const limit = (2 ** 32 - 32) / 1.25;
  return ratio > 0 && w > 0 && h > 0 && Math.round(w * ratio) <= limit && Math.round(h * ratio) <= limit;
}
