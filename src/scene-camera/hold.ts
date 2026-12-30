import { openTrack, underNoSkin, type CompiledDocument, type LiveTrack } from '@rig-c/core/core';
import type { AdjustableBones, BoneLocals } from '../player.js';
import { isRecord } from './validation.js';

export const numericBoneChannels = {
  translate: ['x', 'y'], translatex: ['x'], translatey: ['y'],
  scale: ['scaleX', 'scaleY'], scalex: ['scaleX'], scaley: ['scaleY'],
  shear: ['shearX', 'shearY'], shearx: ['shearX'], sheary: ['shearY'],
  rotate: ['rotation'],
} as const satisfies Record<string, readonly (keyof BoneLocals)[]>;

const nameEscapes = { '%25': '%', '%20': ' ', '%2E': '.', '%2F': '/' } as const;
const encodedBone = /^bone ((?:[^%. /]|%25|%20|%2E|%2F)+)\.([a-z]+)$/;

/** @internal */
export type SceneHoldBinding =
  | { behavior: 'additive' }
  | { behavior: 'refused'; reason: string; phaseKind?: 'coverage' }
  | {
    behavior: 'hold';
    backdropSteps: ReadonlySet<number>;
    channels: ReadonlyMap<string, ReadonlySet<keyof BoneLocals>>;
    backdropAncestry: ReadonlySet<string>;
    apply: (bones: AdjustableBones, time: number) => void;
  };

/** @internal Resolve once per take against the exact digest-bound document. */
export function bindSceneHold(
  report: unknown, doc: CompiledDocument, name: string, view: object | null,
  loop: boolean, backdrop: string | undefined, dialBones: ReadonlySet<string>,
): SceneHoldBinding {
  const reject = (reason: string): SceneHoldBinding => ({ behavior: 'refused', reason });
  const rejectBackdrop = (reason: string): SceneHoldBinding => ({ behavior: 'refused', reason, phaseKind: 'coverage' });
  if (!isRecord(report) || !Object.hasOwn(report, 'scene_driven')) return { behavior: 'additive' };
  const declaration = report.scene_driven;
  if (!isRecord(declaration)) return reject('invalid scene_driven declaration');
  if (!Object.hasOwn(declaration, name)) return { behavior: 'additive' };
  const take = declaration[name];
  if (!isRecord(take) || typeof take.view !== 'boolean' || !Array.isArray(take.timelines)) {
    return reject(`invalid scene_driven entry for ${JSON.stringify(name)}`);
  }
  if (report.spec !== 'spine-parts-scene-report/2') return reject('scene report /1 has no digest-bound keyed camera');
  if (take.view !== (view !== null)) return reject(`scene_driven.view disagrees with keyed camera for ${JSON.stringify(name)}`);
  if (!take.view) return reject(`scene_driven.view is false for ${JSON.stringify(name)}`);
  if (!loop) return reject(`non-looping take ${JSON.stringify(name)}`);
  const animation = doc.animations.find(row => row.name === name);
  if (animation === undefined) return reject(`unknown take ${JSON.stringify(name)}`);
  const source = animation.timelines;
  const selected = new Map<string, Set<string>>();
  const channels = new Map<string, Set<keyof BoneLocals>>();
  for (const address of take.timelines) {
    const match = typeof address === 'string' ? encodedBone.exec(address) : null;
    if (match === null || match[0] !== address || !Object.hasOwn(numericBoneChannels, match[2])) {
      return reject(`unsupported or malformed timeline address ${JSON.stringify(address)}`);
    }
    const bone = match[1].replace(/%25|%20|%2E|%2F/g, escape => nameEscapes[escape as keyof typeof nameEscapes]);
    const property = match[2] as keyof typeof numericBoneChannels;
    const target = source.bones.find(row => row.name === bone);
    if (!target?.timelines.some(timeline => timeline.kind === property) || selected.get(bone)?.has(property)) {
      return reject(`unresolved or repeated timeline address ${JSON.stringify(address)}`);
    }
    const properties = selected.get(bone) ?? new Set<string>();
    properties.add(property);
    selected.set(bone, properties);
    const fields = channels.get(bone) ?? new Set<keyof BoneLocals>();
    for (const field of numericBoneChannels[property]) {
      fields.add(field);
    }
    channels.set(bone, fields);
  }

  for (const target of source.bones) {
    const fields = channels.get(target.name);
    if (!fields) continue;
    for (const { kind } of target.timelines) {
      if (kind === 'inherit' || selected.get(target.name)?.has(kind)) continue;
      if (numericBoneChannels[kind].some(field => fields.has(field))) {
        return reject(`scene and life timelines share a local on bone ${JSON.stringify(target.name)}.${kind}`);
      }
    }
  }

  const slot = doc.slots.find(row => row.name === backdrop);
  if (!slot) return rejectBackdrop(`unresolved backdrop slot ${JSON.stringify(backdrop)}`);
  const skin = doc.skins.find(row => row.name === 'default');
  const region = slot.setup === null ? undefined : skin?.attachments[slot.name]?.[slot.setup];
  if (region?.kind !== 'region') return rejectBackdrop(`backdrop slot ${JSON.stringify(backdrop)} needs a stable setup region`);
  const ancestry = new Set<string>();
  const bonesByName = new Map(doc.bones.map(bone => [bone.name, bone]));
  for (let bone = bonesByName.get(slot.bone); bone !== undefined;
    bone = bone.parent === undefined ? undefined : bonesByName.get(bone.parent)) {
    ancestry.add(bone.name);
  }
  for (const bone of ancestry) {
    const live = source.bones.find(row => row.name === bone)?.timelines.find(timeline => !selected.get(bone)?.has(timeline.kind));
    if (live) return rejectBackdrop(`backdrop ${JSON.stringify(backdrop)} depends on live bone ${JSON.stringify(bone)}.${live.kind}`);
    if (dialBones.has(bone)) return rejectBackdrop(`backdrop ${JSON.stringify(backdrop)} depends on pointer dial bone ${JSON.stringify(bone)}`);
  }
  const slotKey = source.slots.find(row => row.name === backdrop)?.timelines[0];
  if (slotKey) return rejectBackdrop(`backdrop slot ${JSON.stringify(backdrop)} has a live ${slotKey.kind} timeline`);
  if (source.attachments.some(row => row.slot === backdrop)) {
    return rejectBackdrop(`backdrop slot ${JSON.stringify(backdrop)} has a live attachment timeline`);
  }
  if (source.drawOrder.length) return rejectBackdrop('backdrop depends on live drawOrder');
  const backdropIndex = doc.slots.indexOf(slot);
  for (const [index, earlier] of doc.slots.slice(0, backdropIndex).entries()) {
    for (const attachment of Object.values(skin?.attachments[earlier.name] ?? {})) {
      const geometry = attachment.geometry;
      if (geometry?.kind !== 'clipping') continue;
      const end = doc.slots.findIndex(row => row.name === geometry.end);
      if (end <= index || end >= backdropIndex) {
        return rejectBackdrop(`backdrop ${JSON.stringify(backdrop)} depends on clipping slot ${JSON.stringify(earlier.name)}`);
      }
    }
  }
  for (const { record } of doc.constraints) {
    if (record === undefined) continue;
    const writesBackdrop = record.kind === 'slider'
      ? record.timelines.bones.some(row => ancestry.has(row.name)) ||
        record.timelines.slots.some(row => row.name === backdrop) ||
        record.timelines.attachments.some(row => row.slot === backdrop) || record.timelines.drawOrder.length > 0
      : record.kind === 'physics' ? ancestry.has(record.bone) : record.bones.some(bone => ancestry.has(bone));
    if (writesBackdrop) return rejectBackdrop(`backdrop ${JSON.stringify(backdrop)} depends on ${record.kind} constraint ${JSON.stringify(record.name)}`);
  }

  // The public reader's key.time is the stored float32 phase Core applies.
  const backdropSteps = new Set<number>();
  for (const { name, timelines } of source.bones) {
    if (!ancestry.has(name)) continue;
    for (const { keys } of timelines) {
      for (let i = 1; i < keys.length; i++) {
        if (keys[i - 1].curve === 'stepped') backdropSteps.add(keys[i].time);
      }
    }
  }
  const owned = [...channels].map(([name, fields]) => ({ name, fields: [...fields], values: [] as number[] }));
  const sampleDoc = underNoSkin(doc);
  let sampler: LiveTrack | undefined;
  const openSampler = () => openTrack(sampleDoc, name, {
    loop: true,
    reset: 'animation',
    // Read authored values before the solve. The sampler has no physics history
    // to advance and its raw poses and events are discarded.
    clock: () => 0,
    adjust(locals) {
      for (const { name, fields, values } of owned) {
        const local = locals.bone(name);
        for (const [i, field] of fields.entries()) values[i] = local[field];
      }
    },
  });
  return {
    behavior: 'hold',
    backdropSteps,
    channels,
    backdropAncestry: ancestry,
    apply(bones, time) {
      if (owned.length === 0) return;
      const previous = sampler?.trackTime ?? 0;
      // Reopen after a seek, or if the sum would land on the wrong side of
      // a stepped key. A single step from zero lands exactly on `time`.
      if (sampler === undefined || time < previous || previous + (time - previous) !== time) {
        sampler = openSampler();
      }
      if (time !== sampler.trackTime) sampler.step(time - sampler.trackTime);
      for (const { name, fields, values } of owned) {
        const live = bones.bone(name);
        for (const [i, field] of fields.entries()) live[field] = values[i];
      }
    },
  };
}
