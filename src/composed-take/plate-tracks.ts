import { poseRawSetup, underNoSkin } from '@rig-c/core/core';
import type { ComposedPlane } from '../composed-take.js';
import type { ReadDocument } from '../loadModel.js';
import { frameOf, frameSource } from '../posedFrame.js';

type ModelAnimation = ReadDocument['doc']['animations'][number];

/** @internal */
export type Range = { minX: number; maxX: number; minY: number; maxY: number };
/** @internal */
export const ZERO_RANGE: Range = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
/** @internal */
export type BakedTrack = {
  range: Range;
  amplitudeX: number;
  horizontalRoot: string | undefined;
  keys: readonly { time: number; values: readonly number[] }[];
};

/** @internal */
export function bindPlateTracks(
  read: ReadDocument, animationName: string, trackError: (id: string, detail: string) => Error,
) {
  const doc = underNoSkin(read.doc);
  const skin = doc.skins.find(skin => skin.name === 'default');
  const animation = doc.animations.find(animation => animation.name === animationName)!;
  const setup = poseRawSetup(doc);
  const setupFrame = frameOf(frameSource(doc, read.parsed), setup);
  const bones = new Map(doc.bones.map(bone => [bone.name, bone]));
  const drivers = new Set<string>();

  function checkStable(id: string, slot: string, chain: ReadonlySet<string>, driver: string | undefined,
    { name, timelines }: Pick<ModelAnimation, 'name' | 'timelines'>): void {
    if (timelines.bones.some(row => chain.has(row.name) && row.name !== driver && row.timelines.length)
      || timelines.slots.some(row => row.name === slot && row.timelines.some(timeline => timeline.kind === 'attachment'))
      || timelines.attachments.some(row => row.slot === slot && row.sequence)) {
      throw trackError(id, `has non-translation motion or an unstable attachment in ${JSON.stringify(name)}`);
    }
  }

  function trackFor(id: string, slot: typeof doc.slots[number], baked: ComposedPlane['baked']): BakedTrack | undefined {
    const attachment = slot.setup === null ? undefined : skin?.attachments[slot.name]?.[slot.setup];
    if (attachment?.kind !== 'region' || (attachment.sequenceCount ?? 1) !== 1) {
      throw trackError(id, 'needs one stable setup region');
    }
    const chain = new Set<string>();
    for (let bone = bones.get(slot.bone); bone; bone = bone.parent === undefined ? undefined : bones.get(bone.parent)) {
      chain.add(bone.name);
    }
    const driver = baked?.bone;
    checkStable(id, slot.name, chain, driver, animation);
    for (const { record } of doc.constraints) {
      if (!record) continue;
      if (record.kind === 'slider') {
        checkStable(id, slot.name, chain, undefined, { name: record.animation, timelines: record.timelines });
      } else if (record.kind === 'physics' ? chain.has(record.bone) : record.bones.some(bone => chain.has(bone))) {
        throw trackError(id, `has a moving or constrained plate ancestry (${JSON.stringify(record.name)})`);
      }
    }
    if (baked === undefined) return undefined;
    const parentName = bones.get(slot.bone)?.parent;
    const parent = setup.bones.find(bone => bone.name === parentName);
    if (driver !== slot.bone || !parent?.active || parent.parent !== null || drivers.has(driver)) {
      throw trackError(id, 'needs an independent translate track on its compiled slot’s direct root-child bone');
    }
    drivers.add(driver);

    const rows = animation.timelines.bones.filter(row => row.name === driver);
    const timelines = rows[0]?.timelines;
    const keys = timelines?.[0]?.keys;
    const duration = animation.timelines.duration;
    const isCenter = (key: NonNullable<typeof keys>[number]) => key.values[0] === 0 && key.values[1] === 0;
    if (rows.length !== 1 || timelines?.length !== 1 || timelines[0].kind !== 'translate'
      || !keys || keys.length < 2 || keys[0].time !== 0 || keys[keys.length - 1].time !== duration
      || !isCenter(keys[0]) || !isCenter(keys[keys.length - 1])
      || keys.some((key, i) => key.curve !== 'linear' || !Number.isFinite(key.time)
        || key.values.length !== 2 || !key.values.every(Number.isFinite)
        || (i > 0 && key.time <= keys[i - 1].time))) {
      throw trackError(id, 'needs a finite linear translate loop with ordered keys and setup-center endpoints');
    }

    // Root translation drops out. Its constant matrix maps every local key
    // into the same world axes the renderer uses, with screen Y down.
    const range = { ...ZERO_RANGE };
    let amplitudeX = 0;
    let horizontal = parent.c === 0 && parent.a !== 0;
    for (const { values: [x, y] } of keys) {
      horizontal &&= y === 0;
      amplitudeX = Math.max(amplitudeX, Math.abs(x));
      const dx = parent.a * x + parent.b * y;
      const dy = -(parent.c * x + parent.d * y);
      range.minX = Math.min(range.minX, dx);
      range.maxX = Math.max(range.maxX, dx);
      range.minY = Math.min(range.minY, dy);
      range.maxY = Math.max(range.maxY, dy);
    }
    if (!Object.values(range).every(Number.isFinite)) throw trackError(id, 'has a non-finite world translation envelope');
    return { range, amplitudeX, horizontalRoot: horizontal ? parent.name : undefined, keys };
  }

  return { doc, setupFrame, trackFor };
}
