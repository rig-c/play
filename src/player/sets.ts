import { type CompiledDocument, type CoreSlotRow, type LocalAdjust, poseRawSetup, type RawClip, type RawDrawn, type RawPose } from '@rig-c/core/core';
import type { RigSet } from '../loadModel.js';

type SetActivationOptions = { physics?: 'carry' | 'reset'; ease?: number };

/** `options.ease` of a set call, checked before anything changes: 0 when absent. */
export function setEaseOption(call: string, options: SetActivationOptions | undefined): number {
  const ease = options?.ease;
  if (ease === undefined) return 0;
  if (typeof ease !== 'number' || !Number.isFinite(ease) || ease < 0) {
    throw new Error(`${call}: options.ease must be a finite number of seconds at or above 0, got ${typeof ease === 'number' ? String(ease) : JSON.stringify(ease)}`);
  }
  return ease;
}

/**
 * An eased set switch in flight (#174). Each eased bone turns from `from` to
 * `to`, each a fixed local rotation or `null` for the clip's value at the
 * time; `clip` holds the clip's local of each eased bone as the last pose
 * read it, before the override.
 */
export interface SetEase {
  readonly duration: number;
  elapsed: number;
  readonly bones: ReadonlyMap<string, { readonly from: number | null; readonly to: number | null }>;
  readonly clip: Map<string, number>;
  /** The composition drawn until the swap: the one shown when the call was made. */
  readonly fromSet: RigSet | null;
  swapped: boolean;
  readonly physics: 'carry' | 'reset' | undefined;
}

/** u = elapsed / duration, clamped to [0, 1]. */
export function easeProgress(ease: SetEase): number {
  return Math.min(Math.max(ease.elapsed / ease.duration, 0), 1);
}

/** smoothstep(u) = u²(3 − 2u): 0 → 1, flat at both ends, never outside [0, 1]. */
export function smoothstep(u: number): number {
  return u * u * (3 - 2 * u);
}

type EaseLocal = (ease: SetEase, from: number | null, to: number | null, clip: number) => number;

/** The local shown at this progress, from fixed rotations or the clip's local. */
export function easeRotation(ease: SetEase, from: number | null, to: number | null, clip: number, overshoot: boolean): number {
  const start = from ?? clip;
  const end = to ?? clip;
  const u = easeProgress(ease);
  const w = overshoot ? (u < 1 ? 1.2 * u : 1) : smoothstep(u);
  return start + normaliseDegrees(end - start) * w;
}

export function applyEasedLocals(
  easing: SetEase, locals: Parameters<LocalAdjust>[0], drawn: ReadonlyMap<string, number> | null, easeLocal: EaseLocal,
): void {
  for (const bone of easing.bones.keys()) easing.clip.set(bone, locals.bone(bone).rotation);
  if (drawn !== null) {
    for (const [bone, rotation] of drawn) if (!easing.bones.has(bone)) locals.bone(bone).rotation = rotation;
  }
  for (const [bone, { from, to }] of easing.bones) {
    locals.bone(bone).rotation = easeLocal(easing, from, to, easing.clip.get(bone) as number);
  }
}

export function bonesForEase(
  before: ReadonlyMap<string, number> | null, after: ReadonlyMap<string, number> | null, previous: SetEase | null, easeLocal: EaseLocal,
): SetEase['bones'] {
  const candidates = drawnChanged(before, after);
  if (previous !== null) for (const bone of previous.bones.keys()) candidates.add(bone);
  const bones = new Map<string, { from: number | null; to: number | null }>();
  for (const bone of candidates) {
    const to = after?.get(bone) ?? null;
    let from: number | null;
    const eased = previous?.bones.get(bone);
    if (previous !== null && eased !== undefined) {
      // Mid-ease: what it shows now. At u = 0 that is the previous start, the clip's value included.
      from = previous.elapsed > 0 ? easeLocal(previous, eased.from, eased.to, previous.clip.get(bone) as number) : eased.from;
    } else {
      from = before?.get(bone) ?? null;
    }
    if (from === to) continue;
    bones.set(bone, { from, to });
  }
  return bones;
}

export function createEase(
  duration: number, fromSet: RigSet | null, physics: SetEase['physics'],
  before: ReadonlyMap<string, number> | null, after: ReadonlyMap<string, number> | null,
  previous: SetEase | null, easeLocal: EaseLocal,
): SetEase | null {
  const bones = bonesForEase(before, after, previous, easeLocal);
  if (bones.size === 0) return null;
  return { duration, elapsed: 0, bones, clip: new Map(), fromSet, swapped: false, physics };
}

/** `options.physics` of a set call, checked before anything changes. */
export function setPhysicsOption(call: string, options: SetActivationOptions | undefined): 'carry' | 'reset' | undefined {
  if (options === undefined) return undefined;
  if (options === null || typeof options !== 'object') {
    throw new Error(`${call}: options must be an object like { physics: 'carry' }, got ${JSON.stringify(options)}`);
  }
  const physics = options.physics;
  if (physics === undefined || physics === 'carry' || physics === 'reset') return physics;
  throw new Error(`${call}: options.physics must be 'carry' or 'reset', got ${JSON.stringify(physics)}`);
}

/** The bones whose drawn rotation differs between `before` and `after` (added, removed or changed). */
export function drawnChanged(before: ReadonlyMap<string, number> | null, after: ReadonlyMap<string, number> | null): Set<string> {
  const changed = new Set<string>();
  if (before !== null) for (const [bone, rotation] of before) if (after?.get(bone) !== rotation) changed.add(bone);
  if (after !== null) for (const [bone, rotation] of after) if (before?.get(bone) !== rotation) changed.add(bone);
  return changed;
}

/** Whether `slotName` is hidden by `set` (`set.hides` or a `<base>_still` companion of a covered/hidden base slot). */
export function hiddenBySet(slotName: string, set: RigSet): boolean {
  if (set.hides.includes(slotName)) return true;
  if (slotName.endsWith('_still') && !(slotName in set.slots)) {
    const base = slotName.slice(0, -'_still'.length);
    if (base in set.slots || set.hides.includes(base)) return true;
  }
  return false;
}

/**
 * The slots `set` touches on `view`: every slot it covers plus every slot it
 * hides (`hides` and `<base>_still` companions). Two active sets must touch
 * disjoint slots (#168).
 */
export function touchedBySet(view: CompiledDocument, set: RigSet): ReadonlySet<string> {
  const touched = new Set<string>();
  for (const slot of view.slots) {
    if (slot.name in set.slots || hiddenBySet(slot.name, set)) touched.add(slot.name);
  }
  return touched;
}

/** Degrees into (-180, 180]. */
export function normaliseDegrees(deg: number): number {
  let v = ((deg % 360) + 360) % 360;
  if (v > 180) v -= 360;
  return v;
}

/** Setup pose with the active sets' already-resolved local rotations. */
export function poseWithDrawnLocals(view: CompiledDocument, drawn: ReadonlyMap<string, number>): RawPose {
  return poseRawSetup({
    ...view,
    bones: view.bones.map((bone) => {
      const rotation = drawn.get(bone.name);
      return rotation === undefined ? bone : { ...bone, rotation };
    }),
  });
}

/**
 * The local rotations that put `drawn`'s bones at their world rotations at
 * the setup pose (#170), the way `@rig-c/parts` poses a set for `check --set`
 * (`poseRigBonesForDrawn`): bones in document order, each drawn bone's local
 * rotation the drawn angle less its world rotation at local 0, under its
 * already-posed parents, with no constraint applied. A bone hanging from a
 * stopped link's drawn twin `<link>_d` reads its parent as `<link>`, as
 * parts reads it (parts #404).
 */
export function drawnLocals(view: CompiledDocument, drawn: Readonly<Record<string, number>>): ReadonlyMap<string, number> {
  const names = new Set(view.bones.map((b) => b.name));
  const realParent = (parent: string | undefined): string | undefined =>
    parent !== undefined && parent.endsWith('_d') && names.has(parent.slice(0, -2)) ? parent.slice(0, -2) : parent;
  const bones = view.bones.map((b) => ({ ...b, parent: realParent(b.parent) }));
  const locals = new Map<string, number>();
  for (let i = 0; i < bones.length; i++) {
    const target = drawn[bones[i].name];
    if (target === undefined) continue;
    bones[i] = { ...bones[i], rotation: 0 };
    const pose = poseRawSetup({ ...view, bones, slots: [], constraints: [] });
    const world = pose.bones.find((b) => b.name === bones[i].name);
    if (world === undefined) throw new Error(`drawn bone ${JSON.stringify(bones[i].name)} was not posed`);
    const rotation = normaliseDegrees(target - normaliseDegrees((Math.atan2(world.c, world.a) * 180) / Math.PI));
    bones[i] = { ...bones[i], rotation };
    locals.set(bones[i].name, rotation);
  }
  return locals;
}

/**
 * One set equivalent to `sets` applied together, or `null` for none. One set is
 * returned as it is; several, already checked disjoint, merge their `slots` and
 * `hides` (a slot one set touches no other set names, so the merge hides and
 * covers exactly what each set does alone and does not depend on order).
 */
export function composeSets(sets: readonly RigSet[]): RigSet | null {
  if (sets.length === 0) return null;
  if (sets.length === 1) return sets[0];
  const drawn = sets.filter((s) => s.drawn !== undefined);
  return {
    name: sets.map((s) => s.name).join('+'),
    slots: Object.assign({}, ...sets.map((s) => s.slots)) as Record<string, string>,
    hides: sets.flatMap((s) => s.hides),
    ...(drawn.length === 0 ? {} : { drawn: Object.assign({}, ...drawn.map((s) => s.drawn)) as Record<string, number> }),
  };
}

/**
 * Applies `set` to `raw` over `view`: every slot the set covers takes the set's
 * attachment posed against `raw.bones` (keeping the slot's animated colour and
 * dark tint from `raw.slots`); every slot the set `hides` (plus any `<base>_still`
 * slot of a covered or hidden base slot) takes `attachment: null` and is removed
 * from `shown` / `drawn` / `clips`; every uncovered slot keeps its exact `raw.slots`
 * row, `shown` entry and `drawn` geometry (including any track attachment,
 * mesh deform or sequence frame).
 */
export function applySetToPose(view: CompiledDocument, raw: RawPose, set: RigSet): RawPose {
  const coveredNames = new Set(Object.keys(set.slots));
  const overrideSlots = view.slots.flatMap((slot) => {
    const setup = set.slots[slot.name];
    return setup !== undefined ? [{ ...slot, setup }] : [];
  });
  const world = new Map(
    raw.bones.map((bone) => [
      bone.name,
      { a: bone.a, b: bone.b, c: bone.c, d: bone.d, worldX: bone.worldX, worldY: bone.worldY },
    ]),
  );
  const overridePose =
    overrideSlots.length > 0
      ? poseRawSetup(
          { ...view, slots: overrideSlots, constraints: [] },
          { evaluate: () => world, constraints: () => [] },
        )
      : null;
  const overRowBySlot = new Map<string, CoreSlotRow>();
  const overShownBySlot = new Map<string, RawPose['shown'][number]>();
  const overDrawnBySlot = new Map<string, RawDrawn>();
  const overClipBySlot = new Map<string, RawClip>();
  if (overridePose !== null) {
    for (const row of overridePose.slots) overRowBySlot.set(row[0], row);
    for (const s of overridePose.shown) overShownBySlot.set(s.slot, s);
    for (const d of overridePose.drawn) overDrawnBySlot.set(d.slot, d);
    for (const c of overridePose.clips) overClipBySlot.set(c[0], c);
  }
  const rawShownBySlot = new Map(raw.shown.map((s) => [s.slot, s]));
  const rawDrawnBySlot = new Map(raw.drawn.map((d) => [d.slot, d]));
  const rawClipBySlot = new Map(raw.clips.map((c) => [c[0], c]));
  const hiddenSlot = (slotName: string): boolean => hiddenBySet(slotName, set);
  const slots: CoreSlotRow[] = raw.slots.map((rawRow): CoreSlotRow => {
    const slotName = rawRow[0];
    if (hiddenSlot(slotName)) {
      return [slotName, null, rawRow[2], rawRow[3], rawRow[4], rawRow[5], rawRow[6], null, rawRow[8]];
    }
    const overRow = overRowBySlot.get(slotName);
    if (overRow !== undefined) {
      return [slotName, overRow[1], rawRow[2], rawRow[3], rawRow[4], rawRow[5], rawRow[6], overRow[7], rawRow[8]];
    }
    return rawRow;
  });
  const shown: RawPose['shown'][number][] = [];
  const drawn: RawDrawn[] = [];
  const clips: RawClip[] = [];
  for (const slotName of raw.drawOrder) {
    if (hiddenSlot(slotName)) continue;
    if (coveredNames.has(slotName)) {
      const s = overShownBySlot.get(slotName);
      if (s !== undefined) shown.push(s);
      const d = overDrawnBySlot.get(slotName);
      if (d !== undefined) drawn.push(d);
      const c = overClipBySlot.get(slotName);
      if (c !== undefined) clips.push(c);
    } else {
      const s = rawShownBySlot.get(slotName);
      if (s !== undefined) shown.push(s);
      const d = rawDrawnBySlot.get(slotName);
      if (d !== undefined) drawn.push(d);
      const c = rawClipBySlot.get(slotName);
      if (c !== undefined) clips.push(c);
    }
  }
  return {
    ...raw,
    slots,
    shown,
    drawn,
    clips,
  };
}

export function assertDisjoint(sets: readonly RigSet[], touched: (set: RigSet) => ReadonlySet<string>): void {
  for (let i = 0; i < sets.length; i++) {
    for (let j = 0; j < i; j++) {
      const other = touched(sets[j]);
      for (const slot of touched(sets[i])) {
        if (other.has(slot)) {
          throw new Error(
            `sets ${JSON.stringify(sets[j].name)} and ${JSON.stringify(sets[i].name)} both touch slot ${JSON.stringify(slot)}; ` +
              'active sets must cover and hide disjoint slots',
          );
        }
      }
      const otherDrawn = sets[j].drawn;
      for (const bone of Object.keys(sets[i].drawn ?? {})) {
        if (otherDrawn !== undefined && bone in otherDrawn) {
          throw new Error(
            `sets ${JSON.stringify(sets[j].name)} and ${JSON.stringify(sets[i].name)} both pose bone ${JSON.stringify(bone)}; ` +
              'active sets must draw disjoint bones',
          );
        }
      }
    }
  }
}
