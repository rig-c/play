import type { RawPose } from '@rig-c/core/core';
import type { BoneWorld, PoseBounds } from '../player.js';
import type { PosedFrame } from '../posedFrame.js';

export function boneWorld(pose: RawPose, name: string): BoneWorld {
  for (const bone of pose.bones) {
    if (bone.name !== name) continue;
    return {
      name,
      active: bone.active,
      x: bone.worldX,
      y: bone.worldY,
      a: bone.a,
      b: bone.b,
      c: bone.c,
      d: bone.d,
      rotationX: bone.rotationX,
      rotationY: bone.rotationY,
      scaleX: bone.scaleX,
      scaleY: bone.scaleY,
    };
  }
  throw new Error(`no bone named ${JSON.stringify(name)} in this document (bones: ${pose.bones.map((b) => b.name).join(', ')})`);
}

export function frameBounds(frame: PosedFrame): PoseBounds | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const slot of frame.order) {
    const points = slot.kind === 'region' ? slot.corners : slot.vertices;
    let lo = -Infinity, lb = -Infinity, hi = Infinity, hb = Infinity;
    if (slot.clip && !slot.clip.inverse) {
      const c = slot.clip.polygon;
      lo = Infinity; lb = Infinity; hi = -Infinity; hb = -Infinity;
      for (let i = 0; i < c.length; i += 2) {
        if (c[i] < lo) lo = c[i];
        if (c[i] > hi) hi = c[i];
        if (c[i + 1] < lb) lb = c[i + 1];
        if (c[i + 1] > hb) hb = c[i + 1];
      }
    }
    for (let i = 0; i < points.length; i += 2) {
      const x = Math.min(Math.max(points[i], lo), hi);
      const y = Math.min(Math.max(points[i + 1], lb), hb);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (minX === Infinity) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
