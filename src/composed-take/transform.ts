import { rememberComposedClip } from '../CanvasRenderer.js';
import type { PosedClip, PosedFrame, PosedRegion, PosedSlot } from '../posedFrame.js';

type Point = { readonly x: number; readonly y: number };
const NEUTRAL = { x: 0, y: 0 };
const UNIT = { x: 1, y: 1 };

function projectPoints(points: number[], shift: Point, origin: Point, scale: Point): number[] {
  const projected = new Array<number>(points.length);
  for (let i = 0; i < points.length; i += 2) {
    projected[i] = (points[i] + shift.x - origin.x) * scale.x;
    projected[i + 1] = (points[i + 1] - shift.y - origin.y) * scale.y;
  }
  return projected;
}

export function transformFrame(
  frame: PosedFrame,
  shiftFor: (slot: PosedSlot) => Point,
  { origin = NEUTRAL, scale = UNIT, centered, clipInStockSpace = false }: {
    origin?: Point;
    scale?: Point;
    centered?: ReadonlyMap<string, PosedRegion>;
    clipInStockSpace?: boolean;
  } = {},
): PosedFrame {
  const native = origin.x === 0 && origin.y === 0 && scale.x === 1 && scale.y === 1;
  const order = new Array<PosedSlot>(frame.order.length);
  let projectClip: ReturnType<typeof clipProjection> | undefined;
  for (let i = 0; i < order.length; i++) {
    const slot = frame.order[i];
    const shift = shiftFor(slot);
    const setup = centered?.get(slot.slot);
    const unchanged = native && shift.x === 0 && shift.y === 0;
    if (unchanged && !setup) {
      // A neutral draw still uses the composed clip path, with the original coordinates.
      order[i] = clipInStockSpace && slot.clip ? rememberComposedClip({ ...slot }, slot, shift, origin, scale) : slot;
      continue;
    }
    // A retained draw must never expose the setup quad used for future frames.
    const positioned: PosedSlot = slot.kind === 'mesh'
      ? { ...slot, vertices: projectPoints(slot.vertices, shift, origin, scale) }
      : { ...slot, corners: setup && native ? setup.corners.slice()
        : projectPoints(setup?.corners ?? slot.corners, setup ? NEUTRAL : shift, origin, scale) };
    if (slot.clip) {
      projectClip ??= clipProjection(origin, scale, clipInStockSpace);
      order[i] = projectClip(slot, positioned, shift, setup, unchanged);
    } else order[i] = positioned;
  }
  return { order };
}

// The cache is local to this draw. Sharing is by authored clip and exact shift.
function clipProjection(origin: Point, scale: Point, clipInStockSpace: boolean) {
  const clips = new Map<PosedClip, { shift: Point; clip: PosedClip }[]>();
  return (slot: PosedSlot, positioned: PosedSlot, shift: Point, setup: PosedRegion | undefined, unchanged: boolean) => {
    const transform = (xy: number[], delta = shift) => xy.map((value, i) => i % 2 === 0
      ? (value + delta.x - origin.x) * scale.x
      : (value - delta.y - origin.y) * scale.y);
    if (!unchanged) {
      const source = slot.clip!;
      let variants = clips.get(source);
      if (!variants) {
        variants = [];
        clips.set(source, variants);
      }
      let clip: PosedClip | undefined;
      for (const entry of variants) {
        if (entry.shift.x === shift.x && entry.shift.y === shift.y) {
          clip = entry.clip;
          break;
        }
      }
      if (!clip) {
        clip = { ...source, polygon: transform(source.polygon) };
        variants.push({ shift, clip });
      }
      positioned.clip = clip;
    }
    if (!clipInStockSpace) return positioned;
    // Centering pins the quad to setup while the polygon still follows the plane.
    // Undo the plane shift on those corners so both inputs share the original clip space.
    let stock: PosedSlot = slot;
    if (slot.kind === 'region' && setup) {
      const corners = new Array<number>(setup.corners.length);
      for (let i = 0; i < setup.corners.length; i++) {
        corners[i] = i % 2 === 0 ? setup.corners[i] - shift.x : setup.corners[i] + shift.y;
      }
      stock = { ...slot, corners };
    }
    return rememberComposedClip(positioned, stock, shift, origin, scale);
  };
}
