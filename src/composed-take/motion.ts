import { planeShift, type CameraMode, type createCameraHandoff } from '../composed-camera.js';
import type { PosedFrame, PosedRegion, PosedSlot } from '../posedFrame.js';
import { ZERO_RANGE, type BakedTrack, type Range } from './plate-tracks.js';

type Point = { readonly x: number; readonly y: number };
const NEUTRAL = { x: 0, y: 0 };
export const edgeTolerance = (a: number, b: number) => Math.max(Math.abs(a), Math.abs(b), 1) * 2 ** -23;

export type Plate = { id: string; role: 'backdrop' | 'overlay'; setup: PosedRegion; baked?: BakedTrack };
export type NamedPlanes = {
  plates: Plate[];
  plateIndex: ReadonlyMap<string, number>;
  backdrop: string;
  figureSlots: ReadonlySet<string>;
  gains: ReadonlyMap<string, number>;
};

export type LivePlate = { plate: Plate; slot: PosedRegion; live: Point };

export function livePlates(frame: PosedFrame, named: NamedPlanes, mode: CameraMode, plateCoverageError: (id: string, mode: CameraMode, detail: string) => Error): LivePlate[] {
  const slots = new Map<string, PosedSlot>();
  for (const slot of frame.order) slots.set(slot.slot, slot);
  return named.plates.map(plate => {
    const { id, role, setup, baked } = plate;
    const slot = slots.get(setup.slot);
    if (slot?.kind !== 'region') throw plateCoverageError(id, mode, 'missing live rigid quad (all edges)');
    if (!baked && role === 'overlay') return { plate, slot, live: NEUTRAL };

    const { corners } = slot;
    const x = corners[0] - setup.corners[0];
    const y = setup.corners[1] - corners[1];
    const range = baked?.range ?? ZERO_RANGE;
    let tolerance = 0;
    for (let i = 0; i < corners.length; i++) tolerance = Math.max(tolerance, edgeTolerance(corners[i], setup.corners[i]));
    if (slot.region !== setup.region || slot.page !== setup.page || corners.length !== 8
      || !corners.every((value, i) => Math.abs(value - (setup.corners[i] + (i % 2 === 0 ? x : -y))) <= tolerance)
      || x < range.minX - tolerance || x > range.maxX + tolerance
      || y < range.minY - tolerance || y > range.maxY + tolerance) {
      throw plateCoverageError(id, mode, 'live quad is outside its stable translation contract (all edges)');
    }
    return { plate, slot, live: { x, y } };
  });
}

export function plateEnvelope(baked: Range, pointer: Point, sweep: Point, mode: CameraMode): Range {
  if (mode === 'fixed') return baked;
  if (mode === 'pan') return {
    minX: baked.minX - pointer.x, maxX: baked.maxX + pointer.x,
    minY: baked.minY - pointer.y, maxY: baked.maxY + pointer.y,
  };
  // Linear key intervals, sine travel, bounded pointer easing and handoffs
  // stay in the axis-wise hull of the automatic and pointer endpoints.
  const x = Math.max(pointer.x, sweep.x);
  const y = Math.max(pointer.y, sweep.y);
  return { minX: Math.min(baked.minX, -x), maxX: Math.max(baked.maxX, x),
    minY: Math.min(baked.minY, -y), maxY: Math.max(baked.maxY, y) };
}

function sweepAt(time: number, period: number | undefined, limit: Point): Point {
  if (period === undefined || !Number.isFinite(time)) return NEUTRAL;
  const phase = Math.sin(2 * Math.PI * ((time % period) / period));
  return { x: limit.x * phase, y: limit.y * phase };
}

export function motionInput(
  mode: CameraMode, next: CameraMode, camera: Point, excursion: Point,
  handoff: ReturnType<typeof createCameraHandoff>, time: number, period: number | undefined, limit: Point,
) {
  const changingMode = mode !== next;
  const weight = changingMode ? 0 : handoff.weight;
  const aim = changingMode ? NEUTRAL : next === 'pan' ? camera : handoff.pointer;
  const pointer = { x: aim.x * excursion.x, y: aim.y * excursion.y };
  return { weight, pointer, sweep: sweepAt(time, period, limit) };
}

// Baked plates already moved in the pose. Only the correction is applied to
// the frame, while the public readout includes the full displayed motion.
export function plateMotion(
  named: NamedPlanes, plates: LivePlate[], next: CameraMode, worldX: number, worldY: number,
  { weight, pointer, sweep }: ReturnType<typeof motionInput>,
) {
  let centered: Map<string, PosedRegion> | undefined;
  let neutral = true;
  const liveOffsets: [string, Point][] = [];
  const namedShifts = new Map<string, Point>();
  for (const [id, gain] of named.gains) {
    // livePlates follows the bound plate order even when draw order changes.
    const index = named.plateIndex.get(id);
    const state = index === undefined ? undefined : plates[index];
    const live = state?.live ?? NEUTRAL;
    const baked = state?.plate.baked;
    let correction = NEUTRAL;
    let displayed = { x: live.x / worldX, y: live.y / worldY };
    if (next === 'pan') {
      correction = planeShift(pointer, 1);
      displayed = { x: displayed.x + correction.x, y: displayed.y + correction.y };
    } else if (next === 'parallax') {
      const translated = planeShift(pointer, gain);
      const auto = baked ? displayed : planeShift(sweep, gain);
      displayed = { x: (1 - weight) * auto.x + weight * translated.x,
        y: (1 - weight) * auto.y + weight * translated.y };
      correction = baked ? { x: weight * (translated.x - auto.x), y: weight * (translated.y - auto.y) } : displayed;
      if (baked && weight === 1 && pointer.x === 0 && pointer.y === 0) {
        centered ??= new Map();
        centered.set(state.plate.setup.slot, state.plate.setup);
      }
    }
    if (correction.x !== 0 || correction.y !== 0) neutral = false;
    liveOffsets.push([id, displayed]);
    namedShifts.set(id, correction);
  }
  return { offsets: Object.fromEntries(liveOffsets), shifts: namedShifts, centered, neutral };
}

export function keyedMotion(
  keyedGains: ReadonlyMap<string, number>, next: CameraMode,
  { weight, pointer, sweep }: ReturnType<typeof motionInput>,
) {
  const input = next === 'pan' ? pointer : {
    x: (1 - weight) * sweep.x + weight * pointer.x,
    y: (1 - weight) * sweep.y + weight * pointer.y,
  };
  return Object.fromEntries(Array.from(keyedGains, ([id, gain]) => [
    id, next === 'fixed' ? NEUTRAL : planeShift(input, next === 'pan' ? 1 : gain),
  ]));
}
