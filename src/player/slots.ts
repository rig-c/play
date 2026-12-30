import type { CompiledDocument, LiveTracks, RawPose } from '@rig-c/core/core';
import type { RigSet } from '../loadModel.js';
import { hiddenBySet } from './sets.js';

/** An allow list as a predicate. */
export function predicateOf(names: readonly string[]): (slot: string) => boolean {
  const allowed = new Set(names);
  return (slot) => allowed.has(slot);
}

export function collectSlotIdentities(
  setupPose: RawPose, pose: RawPose, raw: RawPose, shownSet: RigSet | null,
  drawsActiveSlot: (slot: string) => boolean, isTimelineKeyedNull: (slot: string, time: number) => boolean,
) {
  const shownBySlot = new Map(pose.shown.map((s) => [s.slot, s]));
  const setupShownSlots = new Set(setupPose.shown.map((s) => s.slot));
  const rawRowBySlot = new Map(raw.slots.map((r) => [r[0], r]));
  const slots = [];
  for (let z = 0; z < pose.drawOrder.length; z++) {
    const slotName = pose.drawOrder[z];
    if (shownSet !== null && hiddenBySet(slotName, shownSet)) {
      slots.push(Object.freeze({
        slot: slotName,
        z,
        attachment: null,
        skin: null,
        reason: 'set-hide' as const,
      }));
      continue;
    }
    const shown = shownBySlot.get(slotName);
    const isDrawableKind =
      shown !== undefined &&
      (shown.geometry.kind === 'region' || shown.geometry.kind === 'mesh' || shown.geometry.kind === 'linkedmesh');
    if (shown !== undefined && isDrawableKind) {
      if (drawsActiveSlot(slotName)) {
        slots.push(Object.freeze({
          slot: slotName,
          z,
          attachment: shown.name,
          skin: shown.skin,
          reason: null,
        }));
      } else {
        slots.push(Object.freeze({
          slot: slotName,
          z,
          attachment: null,
          skin: null,
          reason: 'hidden' as const,
        }));
      }
      continue;
    }
    const rawRow = rawRowBySlot.get(slotName);
    const overriddenBySet = shownSet !== null && slotName in shownSet.slots;
    const setupHadAttachment = setupShownSlots.has(slotName);
    const isTimelineNull =
      !overriddenBySet &&
      ((setupHadAttachment && rawRow?.[1] === null) ||
        isTimelineKeyedNull(slotName, raw.animationTime));
    slots.push(Object.freeze({
      slot: slotName,
      z,
      attachment: null,
      skin: null,
      reason: isTimelineNull ? ('timeline-null' as const) : ('no-attachment' as const),
    }));
  }
  return slots;
}

/** Whether the last attachment key clears the slot, or undefined when the animation has no key here. */
export function animationKeysNull(
  view: CompiledDocument, slotName: string, animName: string | null, time: number,
): boolean | undefined {
  if (animName === null) return undefined;
  const anim = view.animations.find((a) => a.name === animName);
  if (anim === undefined) return undefined;
  const target = anim.timelines.slots.find((s) => s.name === slotName);
  if (target === undefined) return undefined;
  let keyed: boolean | undefined;
  for (const tl of target.timelines) {
    if (tl.kind !== 'attachment') continue;
    let activeKey: { time: number; name?: string | null } | null = null;
    for (const k of tl.keys) {
      if (k.time <= time) activeKey = k;
      else break;
    }
    if (activeKey !== null) {
      keyed = activeKey.name === null || activeKey.name === undefined;
    }
  }
  return keyed;
}

export function timelineClearsSlot(
  view: CompiledDocument, tracks: LiveTracks | null, trackCount: number, single: string | null,
  slotName: string, animationTime: number,
): boolean {
  if (tracks !== null) {
    let result = false;
    for (let t = 0; t < trackCount; t++) {
      const cur = tracks.current(t);
      if (cur !== null && cur.animation !== null) {
        const k = animationKeysNull(view, slotName, cur.animation, cur.animationTime);
        if (k !== undefined) result = k;
      }
    }
    return result;
  }
  return single !== null && animationKeysNull(view, slotName, single, animationTime) === true;
}

type SlotSelection = readonly string[] | ((slot: string) => boolean) | null;

export function selectSlots(view: CompiledDocument, filter: SlotSelection) {
  if (filter === null) return { filter, draws: () => true };
  if (typeof filter === 'function') return { filter, draws: filter };
  if (!Array.isArray(filter)) throw new Error(`slots must be an array of slot names, a function, or null, got ${typeof filter}`);
  const known = new Set(view.slots.map(slot => slot.name));
  const unknown = filter.filter(name => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(`no slot named ${unknown.map(n => JSON.stringify(n)).join(', ')} in this document (slots: ${[...known].join(', ')})`);
  }
  return { filter: [...filter], draws: predicateOf(filter) };
}
