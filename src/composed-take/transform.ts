import { rememberComposedClip } from '../CanvasRenderer.js';
import type { PosedClip, PosedFrame, PosedRegion, PosedSlot } from '../posedFrame.js';

type Point = { readonly x: number; readonly y: number };
const NEUTRAL = { x: 0, y: 0 };

export function transformFrame(
  frame: PosedFrame,
  shiftFor: (slot: PosedSlot) => Point,
  { origin = NEUTRAL, scale = { x: 1, y: 1 }, centered, clipInStockSpace = false }: {
    origin?: Point;
    scale?: Point;
    centered?: ReadonlyMap<string, PosedRegion>;
    clipInStockSpace?: boolean;
  } = {},
): PosedFrame {
  const clips = new Map<PosedClip, { shift: Point; clip: PosedClip }[]>();
  const native = origin.x === 0 && origin.y === 0 && scale.x === 1 && scale.y === 1;
  return { order: frame.order.map(slot => {
    const shift = shiftFor(slot);
    const setup = centered?.get(slot.slot);
    if (native && shift.x === 0 && shift.y === 0 && !setup) {
      // A neutral draw still uses the composed clip path, with the original coordinates.
      return clipInStockSpace && slot.clip ? rememberComposedClip({ ...slot }, slot, shift, origin, scale) : slot;
    }
    const transform = (xy: number[], delta = shift) => xy.map((value, i) => i % 2 === 0
      ? (value + delta.x - origin.x) * scale.x
      : (value - delta.y - origin.y) * scale.y);
    let clip = slot.clip;
    if (clip) {
      // Shared authored clips move with each receiving slot. Equal plane
      // offsets can share a transformed polygon and the renderer's clip cache.
      const variants = clips.get(clip) ?? [];
      const existing = variants.find(entry => entry.shift.x === shift.x && entry.shift.y === shift.y);
      if (existing) clip = existing.clip;
      else {
        const source = clip;
        clip = { ...source, polygon: transform(source.polygon) };
        variants.push({ shift, clip });
        clips.set(source, variants);
      }
    }
    const positioned: PosedSlot = slot.kind === 'mesh'
      ? { ...slot, clip, vertices: transform(slot.vertices) }
      : { ...slot, clip, corners: setup ? (native ? setup.corners : transform(setup.corners, NEUTRAL)) : transform(slot.corners) };
    if (!clipInStockSpace || !slot.clip) return positioned;
    // Centering pins the quad to setup while the polygon still follows the plane.
    // Undo the plane shift on those corners so both inputs share the original clip space.
    const source: PosedSlot = slot.kind === 'region' && setup
      ? { ...slot, corners: setup.corners.map((value, i) => i % 2 === 0 ? value - shift.x : value + shift.y) }
      : slot;
    return rememberComposedClip(positioned, source, shift, origin, scale);
  }) };
}
