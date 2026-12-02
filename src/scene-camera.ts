import {
  activeBones, bezierPolyline, CORE_DOCUMENT_SPEC, CoreInputError, documentPageLookup, drawnRegions, f32,
  openTrack, poseRawAnimation, readModel, regionPageUvs, underNoSkin, type CompiledDocument, type LiveTrack,
} from '@rig-c/core/core';
import type { CanvasViewport } from './CanvasRenderer.js';
import type { AdjustableBones, BoneLocals } from './player.js';

export type SceneCameraClock =
  | { basis: 'authored' | 'compiled'; seconds: number; endpoint?: 'phase' }
  | { endpoint: 'terminal' };

export interface SceneCameraFrame {
  readonly animation: string;
  readonly authoredSeconds: number;
  readonly compiledSeconds: number;
  /** Authored offsets in scene pixels, with Y down. */
  readonly pan: readonly [number, number];
  readonly zoom: number;
  readonly viewWorld: Readonly<CanvasViewport>;
  readonly output: Readonly<{ width: number; height: number }>;
  readonly loop: boolean;
}

export interface BoundSceneCamera {
  sample(animation: string, clock: SceneCameraClock): SceneCameraFrame | null;
}

export type SceneCameraRefusal = 'SCENE_CAMERA_REPORT_INVALID' | 'SCENE_CAMERA_MODEL_MISMATCH'
  | 'SCENE_CAMERA_CLIP_MISMATCH' | 'SCENE_CAMERA_CLOCK_INVALID' | 'SCENE_CAMERA_VIEW_INVALID'
  | 'SCENE_CAMERA_REPORT_TOO_LARGE';

// Parts 9da1aee / Core 3.11.0 wrote 7,777,629 UTF-8 bytes with two camera
// tracks and one figure per row. At 12 fps the 600-second shot has 7,201 rows
// and the 4-second idle has 49. Round up to the next power-of-two MiB (8 MiB).
// This budgets about ten minutes for the measured one-figure format, at
// about 1,072 bytes per added row. Budget about half the time for two figures
// if each is charged the full one-figure row cost.
export const SCENE_CAMERA_REPORT_MAX_BYTES = 8 * 1024 * 1024;

type Refuse = (code: SceneCameraRefusal, detail: string, cause?: unknown) => never;
type Sample = Pick<SceneCameraFrame, 'pan' | 'zoom'>;
type Key = Sample & { t: number; curve?: number[] | 'stepped' };
type Track = {
  duration: number;
  compiledDuration: number;
  loop: boolean;
  authoredTime: (compiledTime: number) => number;
  sample: (time: number, compiledTime?: number, backdropSteps?: ReadonlySet<number>) => Sample;
  phaseKnots: (backdropSteps: ReadonlySet<number>) => Set<number>;
  phaseLimit: (phase: number, left: boolean, backdropSteps: ReadonlySet<number>) => Sample;
};

type BoneTimeline = CompiledDocument['animations'][number]['timelines']['bones'][number]['timelines'][number];
type RuntimeKey = BoneTimeline['keys'][number];

const PAN_CURVE_LENGTH = 8;
const SHA256 = /^[a-f0-9]{64}$/;
const floatBits = new DataView(new ArrayBuffer(4));
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const phaseKeyTimeUnits = new WeakMap<object, number>();

function isReportBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Reflect.get(typedArrayPrototype, Symbol.toStringTag, value) === 'Uint8Array';
}

/** @internal Shared by the streaming loader and direct raw-byte binding. */
export function checkSceneCameraReportSize(byteLength: number, refuse: Refuse): void {
  if (byteLength > SCENE_CAMERA_REPORT_MAX_BYTES) {
    refuse('SCENE_CAMERA_REPORT_TOO_LARGE',
      `observed ${byteLength} raw report bytes with a cap of ${SCENE_CAMERA_REPORT_MAX_BYTES} bytes`);
  }
}

/** @internal Decode the exact bounded byte range as UTF-8 JSON. */
export function decodeSceneCameraReport(bytes: Uint8Array, refuse: Refuse, observePhaseKeyTimes = false): unknown {
  const byteLength = Reflect.get(typedArrayPrototype, 'byteLength', bytes) as number;
  checkSceneCameraReportSize(byteLength, refuse);
  try {
    // Fix the checked extent even for a length-tracking view of a growable buffer.
    const buffer = Reflect.get(typedArrayPrototype, 'buffer', bytes) as ArrayBufferLike;
    const byteOffset = Reflect.get(typedArrayPrototype, 'byteOffset', bytes) as number;
    const view = new Uint8Array(buffer, byteOffset, byteLength);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(view);
    const report: unknown = JSON.parse(text);
    if (observePhaseKeyTimes) recordPhaseKeyTimeUnits(report, text);
    return report;
  } catch (error) {
    return refuse('SCENE_CAMERA_REPORT_INVALID', 'the scene report is not valid UTF-8 JSON', error);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const durationValue = (value: unknown): value is number => finite(value) && value >= 0;
const positive = (value: unknown): value is number => finite(value) && value > 0;
const usableZoom = (zoom: unknown): zoom is number => positive(zoom) && positive(1 / zoom);
const isDigest = (value: unknown): value is string => typeof value === 'string' && SHA256.test(value);
const matchesSample = (a: Sample, b: Sample): boolean =>
  a.pan[0] === b.pan[0] && a.pan[1] === b.pan[1] && a.zoom === b.zoom;

function recordPhaseKeyTimeUnits(report: unknown, text: string): void {
  if (!isRecord(report) || report.spec !== 'spine-parts-scene-report/2' || !isRecord(report.camera)
    || !isRecord(report.camera.tracks)) return;

  // Quote t tokens with a fraction or exponent in the already validated JSON.
  // This preserves trailing zeroes without reviver context.source. The other
  // alternative consumes whole JSON strings, including escaped quotes.
  const quoted = text.replace(/("(?:t|\\u0074)"\s*:\s*)(-?\d+(?:\.\d+(?:[eE][+-]?\d+)?|[eE][+-]?\d+))|"[^"\\]*(?:\\[\s\S][^"\\]*)*"/g,
    (token, prefix: string | undefined, source: string | undefined) => source === undefined ? token : `${prefix}"${source}"`);
  if (quoted === text) return;
  const written = JSON.parse(quoted) as { camera: { tracks: Record<string, unknown> } };
  for (const [name, track] of Object.entries(report.camera.tracks)) {
    const writtenTrack = written.camera.tracks[name];
    if (!isRecord(track) || !Array.isArray(track.keys) || !isRecord(writtenTrack) || !Array.isArray(writtenTrack.keys)) continue;
    // Use the finest fractional place visible anywhere in this track. Bare
    // integer keys give no evidence of rounding and contribute no report unit.
    let place = 0;
    for (const [i, key] of track.keys.entries()) {
      if (!isRecord(key) || !finite(key.t)) continue;
      const writtenKey: unknown = writtenTrack.keys[i];
      if (!isRecord(writtenKey) || typeof writtenKey.t !== 'string') continue;
      const [mantissa, exponent = '0'] = writtenKey.t.split(/[eE]/);
      const fraction = mantissa.split('.')[1]?.length ?? 0;
      place = Math.min(place, Number(exponent) - fraction);
    }
    if (place < 0) phaseKeyTimeUnits.set(track, 10 ** place);
  }
}

function readCameraHeader(report: unknown, refuse: Refuse) {
  if (isRecord(report) && report.spec === 'spine-parts-scene-report/1') return null;
  if (!isRecord(report) || report.spec !== 'spine-parts-scene-report/2' || !isRecord(report.camera)) {
    return refuse('SCENE_CAMERA_REPORT_INVALID', 'expected a scene report /1 or a scene report /2 with a camera record');
  }
  const { canvas, camera } = report;
  const { backdrop, fps, coverage, tracks, model_sha256: digest } = camera;
  if (typeof backdrop !== 'string' || !backdrop.length || fps !== 12 || !isRecord(tracks) || Object.keys(tracks).length === 0
    || !isRecord(coverage) || coverage.status !== 'PASS' || coverage.max_edge_overrun_px !== 0
    || coverage.nonopaque_source_texels !== 0 || coverage.nonopaque_output_pixels !== 0
    || !isRecord(canvas) || !positive(canvas.width) || !positive(canvas.height)) {
    return refuse('SCENE_CAMERA_REPORT_INVALID', 'expected a canvas and a keyed 12 fps camera with PASS coverage and zero overruns and alpha counts');
  }
  return { width: canvas.width, height: canvas.height, backdrop, fps, tracks, digest };
}

function requireDigest(digest: unknown, refuse: Refuse): string {
  if (digest === undefined || digest === null) {
    return refuse('SCENE_CAMERA_MODEL_MISMATCH', 'the scene camera report needs a model SHA-256');
  }
  if (!isDigest(digest)) return refuse('SCENE_CAMERA_REPORT_INVALID', 'the model SHA-256 must be 64 lowercase hexadecimal digits');
  return digest;
}

/** @internal Read the expected digest before the model loader parses its response. */
export function sceneCameraModelDigest(report: unknown, refuse: Refuse): string | null {
  const camera = readCameraHeader(report, refuse);
  return camera === null ? null : requireDigest(camera.digest, refuse);
}

const numericBoneChannels = {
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
  report: unknown, doc: CompiledDocument, name: string, view: SceneCameraFrame | null,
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

type ScreenShift = { x: number; y: number };

function finiteTuple(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && [...value].every(finite);
}

/** @internal Admit extra translation using only the producer's sampled geometry. */
export function sceneCameraDriftEvidence(report: unknown, refuse: Refuse) {
  const camera = readCameraHeader(report, refuse);
  if (!camera) return null;
  const { backdrop, width, height, fps, tracks } = camera;
  return {
    backdrop,
    failure(animation: string, pointer: ScreenShift, sweep: ScreenShift, backingPixel: ScreenShift): string | undefined {
      const track = tracks[animation];
      if (!isRecord(track) || !durationValue(track.duration) || !durationValue(track.compiled_duration)
        || !Array.isArray(track.frames)) return 'missing sampled backdrop geometry';
      const { duration, compiled_duration: compiled, frames } = track;
      const ticks = Math.ceil(duration * fps);
      const terminal = ticks > 0 && (ticks - 1) / fps >= duration ? ticks - 1 : ticks;
      if (ticks >= 0xffffffff || frames.length !== terminal + 1) {
        return `incomplete sampled backdrop geometry at ${fps} fps through ${duration} s`;
      }
      for (const [i, row] of frames.entries()) {
        const at = i === terminal ? duration : i / fps;
        const label = `sample ${i} at ${at} authored s`;
        if (!isRecord(row) || row.frame !== i || row.authored_time !== at
          || row.compiled_time !== (i === terminal ? compiled : at / duration * compiled)
          || !usableZoom(row.zoom) || !finiteTuple(row.view, 4) || !Array.isArray(row.backdrop_quad)
          || row.backdrop_quad.length !== 4 || ![...row.backdrop_quad].every(point => finiteTuple(point, 2))) {
          return `${label} has invalid backdrop evidence`;
        }
        const { zoom, view: [left, top, right, bottom], backdrop_quad: quad } = row;
        const viewWidth = right - left, viewHeight = bottom - top;
        // Use the producer's coordinate-scale tolerance for double-precision edge contact.
        const tolerance = 4 * Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(top), Math.abs(right), Math.abs(bottom));
        if (!positive(viewWidth) || !positive(viewHeight)
          || Math.abs(viewWidth - width / zoom) > tolerance || Math.abs(viewHeight - height / zoom) > tolerance) {
          return `${label} has a view inconsistent with its output size and zoom`;
        }
        const px = pointer.x / zoom, py = pointer.y / zoom;
        const sx = sweep.x / zoom, sy = sweep.y / zoom;
        if (![px, py, sx, sy].every(finite)) return `${label} has a nonfinite scene excursion`;
        const gx = backingPixel.x / zoom, gy = backingPixel.y / zoom;
        if (!positive(gx) || !positive(gy)) return `${label} has an invalid backing-pixel edge guard`;

        const edgeTolerance = Math.max(tolerance, 4 * Number.EPSILON * Math.max(...quad.flat().map(Math.abs)));
        let winding = 0;
        for (const [edge, [x, y]] of quad.entries()) {
          const [nextX, nextY] = quad[(edge + 1) % 4];
          const dx = nextX - x, dy = nextY - y;
          const length = Math.hypot(dx, dy);
          const nx = -dy / length, ny = dx / length;
          const distance = ([a, b]: number[]) => nx * (a - x) + ny * (b - y);
          const a = distance(quad[(edge + 2) % 4]), b = distance(quad[(edge + 3) % 4]);
          if (edge === 0) winding = Math.sign(a);
          const side = ['left', 'top', 'right', 'bottom'][edge];
          if (!positive(length) || !finite(a) || !finite(b) || !(a * winding > 0 && b * winding > 0)) {
            return `${label} has an invalid convex backdrop quad at its ${side} edge`;
          }
          const margin = winding * distance([nx * winding >= 0 ? left : right, ny * winding >= 0 ? top : bottom]);
          // Pointer travel fills a rectangle. Both sweep axes share one sine,
          // so the sweep is a segment. A convex handoff uses the greater support.
          const excursion = Math.max(Math.abs(nx * px) + Math.abs(ny * py), Math.abs(nx * sx + ny * sy));
          if (!finite(margin) || !finite(excursion)) return `${label} has nonfinite ${side} edge margin or excursion`;
          // The raster needs one backing pixel along both axes at the drift limit.
          const guard = Math.abs(nx) * gx + Math.abs(ny) * gy;
          const requiredExcursion = excursion + guard;
          if (!positive(guard) || !finite(requiredExcursion)) return `${label} has an invalid ${side} edge guard or guarded excursion`;
          if (margin - requiredExcursion < -edgeTolerance) {
            return `${label}, ${side} edge margin ${margin} scene px, required excursion ${excursion} scene px, edge guard ${guard} scene px`;
          }
        }
      }
      return undefined;
    },
  };
}

function storedTime(time: number): number {
  const named = f32(time);
  const nearest = Math.fround(time);
  if (named === time || nearest <= time || !Number.isFinite(nearest)) return named;
  floatBits.setFloat32(0, nearest);
  floatBits.setUint32(0, floatBits.getUint32(0) - 1);
  return f32(floatBits.getFloat32(0));
}

function coreSampler(keys: Key[], duration: number, label: string, refuse: Refuse) {
  const times = keys.map(key => storedTime(key.t));
  for (const [i, key] of keys.entries()) {
    if (!Number.isFinite(times[i]) || (i > 0 && times[i] <= times[i - 1])
      || !key.pan.every(value => Number.isFinite(Math.fround(value))) || !positive(Math.fround(1 / key.zoom))) {
      refuse('SCENE_CAMERA_REPORT_INVALID', `${label} key ${i} cannot be stored in a float32 translation timeline`);
    }
  }
  const name = 'camera';
  try {
    // The three channels are the world translations of two independent roots,
    // as in Parts. The synthetic document never carries model or report data
    // beyond these normalized timelines.
    const doc = readModel(JSON.stringify({
      spec: CORE_DOCUMENT_SPEC, referenceScale: 1, stage: null,
      bones: [{ name: 'pan' }, { name: 'span' }], slots: [], skins: [], constraints: [], events: [],
      animations: [{
        name, duration, slots: [], constraints: { ik: [], transform: [], path: [], physics: [], slider: [] },
        attachments: [], drawOrder: [], events: [],
        bones: [
          { name: 'pan', timelines: [{ name: 'translate', keys: keys.map((key, i) => ({
            time: times[i], x: f32(key.pan[0]), y: f32(key.pan[1]),
            curve: Array.isArray(key.curve) ? key.curve.slice(0, PAN_CURVE_LENGTH) : key.curve,
          })) }] },
          { name: 'span', timelines: [{ name: 'translatex', keys: keys.map((key, i) => ({
            time: times[i], value: f32(1 / key.zoom),
            curve: Array.isArray(key.curve) ? key.curve.slice(PAN_CURVE_LENGTH) : key.curve,
          })) }] },
        ],
      }],
      editorOrder: { skins: [], animations: [name] },
      images: [], pageGrids: [], droppedStates: [], absentParts: [], meshBones: [], meshes: [], physics: [],
      deformTransforms: [], trackDerivations: [], rig: {}, pages: [], spine: { sha256: '0'.repeat(64) },
    }), label);
    const sample = (time: number): Sample => {
      try {
        const [pan, span] = poseRawAnimation(doc, name, time === 0 ? [] : [time]).at(-1)!.bones;
        const zoom = 1 / span.worldX;
        if (!finite(pan.worldX) || !finite(pan.worldY) || !usableZoom(zoom)) {
          return refuse('SCENE_CAMERA_VIEW_INVALID', `${label} evaluates at ${time} s to nonfinite pan or unusable zoom`);
        }
        return { pan: [pan.worldX, pan.worldY], zoom };
      } catch (error) {
        if (!(error instanceof CoreInputError)) throw error;
        return refuse('SCENE_CAMERA_VIEW_INVALID', `${label} cannot be evaluated at ${time} s`, error);
      }
    };
    return { sample, timelines: doc.animations[0].timelines.bones.flatMap(bone => bone.timelines) };
  } catch (error) {
    if (!(error instanceof CoreInputError)) throw error;
    return refuse('SCENE_CAMERA_REPORT_INVALID', `${label} cannot be read as a Core timeline`, error);
  }
}

function validViewport(view: unknown): view is CanvasViewport {
  return isRecord(view) && finite(view.x) && finite(view.y) && positive(view.width) && positive(view.height)
    && finite(view.x + view.width) && view.x + view.width > view.x
    && finite(view.y + view.height) && view.y + view.height > view.y;
}

function cameraView(stage: CanvasViewport, { pan, zoom }: Sample, label: string, refuse: Refuse): CanvasViewport {
  const centerX = stage.x + stage.width / 2 + pan[0];
  const centerY = stage.y + (stage.height - (stage.height / 2 + pan[1]));
  const halfWidth = stage.width / zoom / 2;
  const halfHeight = stage.height / zoom / 2;
  const x = centerX - halfWidth;
  const y = centerY - halfHeight;
  const width = centerX + halfWidth - x;
  const height = centerY + halfHeight - y;
  const view = { x, y, width, height };
  if (!usableZoom(zoom) || !validViewport(view) || !positive(width * zoom) || !positive(height * zoom)) {
    refuse('SCENE_CAMERA_VIEW_INVALID', `${label} needs a finite, positive, noncollapsed camera view`);
  }
  return view;
}

function readTrack(raw: unknown, compiled: number, stage: CanvasViewport, label: string, refuse: Refuse): Track {
  if (!isRecord(raw) || !durationValue(raw.duration) || !durationValue(raw.compiled_duration)
    || typeof raw.loop !== 'boolean' || !Array.isArray(raw.keys) || raw.keys.length === 0 || !Array.isArray(raw.frames)) {
    return refuse('SCENE_CAMERA_REPORT_INVALID', `${label} needs keys, durations, a loop flag and a frames list`);
  }
  const { duration, loop } = raw;
  if (raw.compiled_duration !== compiled || (duration === 0) !== (compiled === 0)) {
    refuse('SCENE_CAMERA_CLIP_MISMATCH', `${label} cannot map ${duration} authored s and ${raw.compiled_duration} reported compiled s to ${compiled} model s`);
  }
  const keys: Key[] = [];
  for (const [i, key] of raw.keys.entries()) {
    const at = `${label} key ${i}`;
    if (!isRecord(key) || Object.keys(key).some(field => !['t', 'pan', 'zoom', 'curve'].includes(field))) {
      return refuse('SCENE_CAMERA_REPORT_INVALID', `${at} needs normalized t, pan, zoom and an optional outgoing curve`);
    }
    const { t, pan, zoom, curve } = key;
    if (!finite(t) || (i === 0 ? t !== 0 : t <= keys[i - 1].t)
      || !Array.isArray(pan) || pan.length !== 2 || !finite(pan[0]) || !finite(pan[1]) || !usableZoom(zoom)) {
      return refuse('SCENE_CAMERA_REPORT_INVALID', `${at} needs ordered finite seconds from zero, finite pan and positive zoom`);
    }
    if (curve !== undefined) {
      const validCurve = curve === 'stepped' || (Array.isArray(curve) && curve.length === 12 && [...curve].every(
        value => finite(value) && Number.isFinite(Math.fround(value)) && f32(value) === value,
      ));
      if (!validCurve || i === raw.keys.length - 1) {
        return refuse('SCENE_CAMERA_REPORT_INVALID', `${at} needs a nonterminal outgoing curve (stepped or twelve float32 decimals)`);
      }
    }
    const normalized: Key = { t, pan: [pan[0], pan[1]], zoom, curve: Array.isArray(curve) ? [...curve] : curve };
    cameraView(stage, normalized, at, refuse);
    keys.push(normalized);
  }
  const first = keys[0], last = keys[keys.length - 1];
  if (last.t !== duration || (loop && !matchesSample(first, last))) {
    refuse('SCENE_CAMERA_REPORT_INVALID', `${label} must end at its authored duration and close exactly when looped`);
  }

  const sampler = keys.some(key => key.curve !== undefined) ? coreSampler(keys, duration, label, refuse) : undefined;
  const core = sampler?.sample;
  const start = core?.(0), end = core?.(Math.fround(storedTime(duration)));
  if (start && end && loop && !matchesSample(start, end)) {
    refuse('SCENE_CAMERA_REPORT_INVALID', `${label} must close exactly at the Core-evaluated loop endpoints`);
  }
  const easedStart = first.curve !== undefined;
  const easedEnd = keys.at(-2)?.curve !== undefined;
  const easedSeam = loop && (easedStart || easedEnd);
  if (start && (easedSeam || easedStart)) cameraView(stage, start, label, refuse);
  if (end && (easedSeam || easedEnd)) cameraView(stage, end, label, refuse);
  // Parts uses this direction to map authored coverage ticks into the model.
  // Comparing there preserves the exact side of a step at a compiled boundary.
  const compiledKeys = keys.map(key => key.t === duration ? compiled : key.t / duration * compiled);
  const authoredKeys = new Map(compiledKeys.map((time, i) => [time, keys[i].t]));
  const authoredTime = (time: number) => authoredKeys.get(time) ?? time / compiled * duration;
  const boundary = (i: number, steps?: ReadonlySet<number>): number => sharedStep(i, steps)
    ? Math.fround(compiledKeys[i]) : compiledKeys[i];
  const sharedStep = (i: number, steps?: ReadonlySet<number>): boolean => i > 0 && i < keys.length - 1
    && keys[i - 1].curve === 'stepped' && steps?.has(Math.fround(compiledKeys[i])) === true;

  function segment(time: number, compiledTime?: number, steps?: ReadonlySet<number>, left = false): number {
    let low = 0, high = keys.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const start = compiledTime === undefined ? keys[mid].t : boundary(mid, steps);
      const at = compiledTime ?? time;
      if (start < at || (start === at && !left)) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  function sampleSegment(low: number, time: number, compiledTime?: number, steps?: ReadonlySet<number>): Sample {
    const from = keys[low], to = keys[low + 1];
    if (compiledTime !== undefined && sharedStep(low, steps)) time = Math.max(from.t, time);
    if (from.curve === 'stepped' && core && compiledTime !== undefined) return core(from.t);
    if (from.curve !== undefined && core) return core(time);
    if (time === from.t || to === undefined) return from;
    const phase = (time - from.t) / (to.t - from.t);
    const mix = (a: number, b: number): number => a + (b - a) * phase;
    return { pan: [mix(from.pan[0], to.pan[0]), mix(from.pan[1], to.pan[1])], zoom: 1 / mix(1 / from.zoom, 1 / to.zoom) };
  }

  return {
    duration, compiledDuration: compiled, loop, authoredTime,
    sample(time, compiledTime, backdropSteps) {
      // A mixed loop uses the same precision at both sides of its seam.
      if (time === 0 && (easedSeam || easedStart) && start) return start;
      if (time === duration && (easedSeam || easedEnd) && end) return end;
      return sampleSegment(segment(time, compiledTime, backdropSteps), time, compiledTime, backdropSteps);
    },
    phaseKnots(steps) {
      const knots = new Set(compiledKeys);
      let previous = -Infinity;
      for (const [i, key] of keys.entries()) {
        const at = boundary(i, steps);
        if (at <= previous) throw new PhaseRefusal('unavailable', `${label} has collapsed camera key times`);
        if (key.curve === 'stepped' && !matchesSample(key, keys[i + 1])) {
          throw new PhaseRefusal('unavailable', `${label} has a changing camera step at ${boundary(i + 1, steps)} compiled s`);
        }
        knots.add(at);
        previous = at;
      }
      for (const timeline of sampler?.timelines ?? []) {
        for (let channel = 0; channel < timeline.keys[0].values.length; channel++) {
          for (const time of runtimeKnots(timeline.keys, channel, label)) {
            if (time > 0 && time < duration) knots.add(time / duration * compiled);
          }
        }
      }
      return knots;
    },
    phaseLimit(phase, left, steps) {
      const time = authoredTime(phase);
      return sampleSegment(segment(time, phase, steps, left), time, phase, steps);
    },
  };
}

function cameraTimes(track: Track, clock: SceneCameraClock, refuse: Refuse): { authoredSeconds: number; compiledSeconds: number } {
  const { duration, compiledDuration, loop } = track;
  if (isRecord(clock) && clock.endpoint === 'terminal' && !('basis' in clock) && !('seconds' in clock)) {
    return { authoredSeconds: duration, compiledSeconds: compiledDuration };
  }
  if (!isRecord(clock) || (clock.endpoint !== undefined && clock.endpoint !== 'phase')
    || (clock.basis !== 'authored' && clock.basis !== 'compiled') || !durationValue(clock.seconds)) {
    return refuse('SCENE_CAMERA_CLOCK_INVALID', 'expected terminal or finite nonnegative phase seconds on the authored or compiled clock');
  }
  const authored = clock.basis === 'authored';
  const limit = authored ? duration : compiledDuration;
  const otherLimit = authored ? compiledDuration : duration;
  const time = limit === 0 || clock.seconds === 0 ? 0 : loop ? clock.seconds % limit : Math.min(clock.seconds, limit);
  const otherTime = time === limit ? otherLimit : authored ? time / limit * otherLimit : track.authoredTime(time);
  return authored ? { authoredSeconds: time, compiledSeconds: otherTime } : { authoredSeconds: otherTime, compiledSeconds: time };
}

/** @internal The public wrapper provides the composed-take error constructor. */
export function bindSceneCameraReport(
  report: unknown,
  model: { sha256: string; stage: CanvasViewport | null; animations: readonly { name: string; duration: number }[] },
  refuse: Refuse,
): { sample(animation: string, clock: SceneCameraClock, backdropSteps?: ReadonlySet<number>): SceneCameraFrame | null } | null {
  const document = isReportBytes(report) ? decodeSceneCameraReport(report, refuse) : report;
  const camera = readCameraHeader(document, refuse);
  if (camera === null) return null;
  if (!validViewport(model?.stage)) return refuse('SCENE_CAMERA_VIEW_INVALID', 'the model needs a finite, positive, noncollapsed stage');
  if (model.sha256 !== requireDigest(camera.digest, refuse)) {
    refuse('SCENE_CAMERA_MODEL_MISMATCH', 'the scene camera SHA-256 does not match the consumed model');
  }
  const { x, y, width, height } = model.stage;
  const stage = { x, y, width, height };
  if (camera.width !== stage.width || camera.height !== stage.height) {
    refuse('SCENE_CAMERA_MODEL_MISMATCH', 'the report canvas dimensions must match the model stage');
  }

  const durations = new Map<string, number>();
  if (!Array.isArray(model.animations)) refuse('SCENE_CAMERA_CLIP_MISMATCH', 'the model needs an animation list');
  for (const animation of model.animations) {
    if (!isRecord(animation) || typeof animation.name !== 'string' || !animation.name.length
      || durations.has(animation.name) || !durationValue(animation.duration)) {
      refuse('SCENE_CAMERA_CLIP_MISMATCH', 'the model needs unique animation names with finite nonnegative durations');
    }
    durations.set(animation.name, animation.duration);
  }
  const bound = new Map<string, Track>();
  for (const [animation, raw] of Object.entries(camera.tracks)) {
    const label = `scene camera track ${JSON.stringify(animation)}`;
    const duration = durations.get(animation);
    if (duration === undefined) return refuse('SCENE_CAMERA_CLIP_MISMATCH', `${label} is absent from the model`);
    bound.set(animation, readTrack(raw, duration, stage, label, refuse));
  }
  const output = Object.freeze({ width: stage.width, height: stage.height });
  return Object.freeze({
    sample(animation: string, clock: SceneCameraClock, backdropSteps?: ReadonlySet<number>): SceneCameraFrame | null {
      if (!durations.has(animation)) refuse('SCENE_CAMERA_CLIP_MISMATCH', `unknown model animation ${JSON.stringify(animation)}`);
      const track = bound.get(animation);
      if (!track) return null;
      const times = cameraTimes(track, clock, refuse);
      const compiledPhase = 'basis' in clock && clock.basis === 'compiled' ? times.compiledSeconds : undefined;
      const { pan, zoom } = track.sample(times.authoredSeconds, compiledPhase, backdropSteps);
      const viewWorld = cameraView(stage, { pan, zoom }, `scene camera track ${JSON.stringify(animation)} at ${times.authoredSeconds} s`, refuse);
      return Object.freeze({
        animation, ...times, pan: Object.freeze([pan[0], pan[1]] as const), zoom,
        viewWorld: Object.freeze(viewWorld), output, loop: track.loop,
      });
    },
  });
}

/** @internal Shared by the public projection and the pose-to-backing transform. */
export function sceneCameraTransform(frame: SceneCameraFrame, refuse: Refuse) {
  if (!frame || !validViewport(frame.viewWorld) || !usableZoom(frame.zoom)
    || !frame.output || !positive(frame.output.width) || !positive(frame.output.height)
    || !positive(frame.viewWorld.width * frame.zoom) || !positive(frame.viewWorld.height * frame.zoom)) {
    return refuse('SCENE_CAMERA_VIEW_INVALID', 'expected finite authored output dimensions and a positive, noncollapsed camera view');
  }
  const { viewWorld, zoom, output } = frame;
  return { origin: { x: viewWorld.x, y: viewWorld.y + viewWorld.height }, zoom, width: output.width, height: output.height };
}

/** @internal The public wrapper provides the composed-take error constructor. */
export function projectSceneCamera(frame: SceneCameraFrame, refuse: Refuse) {
  const { origin, zoom, width, height } = sceneCameraTransform(frame, refuse);
  return {
    worldToOutput: ({ x, y }: { x: number; y: number }) => ({ x: (x - origin.x) * zoom, y: (origin.y - y) * zoom }),
    outputToWorld: ({ x, y }: { x: number; y: number }) => ({ x: origin.x + x / zoom, y: origin.y - y / zoom }),
    outputClip: { x: 0, y: 0, width, height },
  };
}

type PhaseFailure = { ok: false; kind: 'unavailable' | 'coverage'; reason: string };
type PhaseResult = PhaseFailure | {
  ok: true;
  range: readonly [number, number];
  xAt(phase: number): number;
  phaseAt(x: number, near: number): number;
};

type PhaseInput = {
  report: unknown;
  doc: CompiledDocument;
  animation: string;
  /** Compiled seconds, with a distinct terminal view at exactly the duration. */
  viewAt: (phase: number) => SceneCameraFrame | null;
  backdrop: string;
  pageImages: ReadonlyMap<string, HTMLImageElement>;
  binding: Extract<SceneHoldBinding, { behavior: 'hold' }>;
};

class PhaseRefusal extends Error {
  constructor(readonly kind: PhaseFailure['kind'], reason: string) {
    super(reason);
  }
}

function runtimeKnots(keys: readonly RuntimeKey[], channel: number, label: string): number[] {
  const knots: number[] = [];
  for (const [i, key] of keys.entries()) {
    if (!finite(key.time) || !finite(key.values[channel]) || (i > 0 && !(keys[i - 1].time < key.time))) {
      throw new PhaseRefusal('unavailable', `${label} has invalid Core key times or values`);
    }
    knots.push(key.time);
    if (!Array.isArray(key.curve)) continue;
    const to = keys[i + 1];
    const [x1, y1, x2, y2] = key.curve.slice(channel * 4, channel * 4 + 4);
    const points = bezierPolyline(key.stated.time, key.stated.values[channel], x1, y1, x2, y2,
      to.stated.time, to.stated.values[channel]);
    for (let j = 0; j < points.length; j += 2) {
      const time = points[j];
      if (!(knots[knots.length - 1] < time && time < to.time) || !finite(points[j + 1])) {
        throw new PhaseRefusal('unavailable', `${label} has unordered or nonfinite Core curve knots`);
      }
      knots.push(time);
    }
  }
  return knots;
}

type OwnedChannel = { bone: string; field: keyof BoneLocals; timeline: BoneTimeline; channel: number };

function effectiveChannels(source: CompiledDocument['animations'][number], binding: PhaseInput['binding']): OwnedChannel[] {
  const effective: OwnedChannel[] = [];
  for (const { name, timelines } of source.timelines.bones) {
    const fields = binding.channels.get(name);
    if (fields === undefined) continue;
    const found = new Set<keyof BoneLocals>();
    // Core writes every keyed local in timeline order, including before a
    // timeline's first key. Only the last writer for each field is effective.
    for (const timeline of [...timelines].reverse()) {
      if (timeline.kind === 'inherit') continue;
      for (const [channel, field] of numericBoneChannels[timeline.kind].entries()) {
        if (!fields.has(field) || found.has(field)) continue;
        found.add(field);
        effective.push({ bone: name, field, timeline, channel });
      }
    }
  }
  return effective;
}

type PhaseKnot = { time: number; x: number; values: readonly number[] };
type PhaseNode = { x: number; first: number; last: number; values: readonly number[] };
type PhaseArc = { rising: boolean; nodes: readonly PhaseNode[] };
type PhaseSegment = { from: PhaseKnot; to: PhaseKnot; slopes: readonly number[] };

const SCENE_PHASE_CHANNEL_TOLERANCE = 1e-5;
const SCENE_PHASE_ENDPOINT_TOLERANCE = 1e-5;

const edgeTolerance = (...values: number[]) => 4 * Number.EPSILON * Math.max(1, ...values.map(Math.abs));
const matchesLimits = (a: readonly number[], b: readonly number[]) =>
  a.every((value, i) => Math.abs(value - b[i]) <= edgeTolerance(value, b[i]));
const viewValues = ({ pan, zoom }: Sample): readonly number[] => [pan[0], pan[1], 1 / zoom];

function bracket<T>(nodes: readonly T[], target: number, value: (node: T) => number): number {
  let low = 0, high = nodes.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (value(nodes[mid]) <= target) low = mid;
    else high = mid - 1;
  }
  return low;
}

function between(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function phaseSlopeWindows(knots: readonly PhaseKnot[], duration: number, timeQuantum: number) {
  const count = knots.length - 1;
  // A range maximum tree lets overlapping windows reuse the same compiled
  // slopes, including stationary x intervals and both sides of the seam.
  const tree: number[][] = new Array(2 * count);
  for (let i = 0; i < count; i++) {
    const from = knots[i], to = knots[i + 1];
    tree[count + i] = from.values.map((value, channel) => Math.abs(to.values[channel] - value) / (to.time - from.time));
  }
  for (let i = count - 1; i > 0; i--) {
    tree[i] = tree[2 * i].map((slope, channel) => Math.max(slope, tree[2 * i + 1][channel]));
  }

  return (first: number, last: number): readonly number[] => {
    const slopes = knots[0].values.map(() => 0);
    function includeNode(index: number) {
      for (const [channel, slope] of tree[index].entries()) slopes[channel] = Math.max(slopes[channel], slope);
    }
    function includeRange(from: number, to: number) {
      if (!(from < to && to > 0 && from < duration)) return;
      const start = bracket(knots, from, knot => knot.time);
      const end = bracket(knots, to, knot => knot.time);
      const pastEnd = knots[end].time < to ? Math.min(count, end + 1) : end;
      for (let left = start + count, right = pastEnd + count; left < right; left >>>= 1, right >>>= 1) {
        if (left % 2 === 1) includeNode(left++);
        if (right % 2 === 1) includeNode(--right);
      }
    }

    // Indices retain the loop copy while the bounds use original compiled
    // times. Split at the seam without subtracting unwrapped knot times.
    const from = knots[first % count].time - timeQuantum;
    const to = knots[last % count].time + timeQuantum;
    if (Math.floor(first / count) !== Math.floor(last / count)) {
      includeRange(from, duration);
      includeRange(0, to);
    } else {
      includeRange(from, to);
      if (from < 0) includeRange(duration + from, duration);
      if (to > duration) includeRange(0, to - duration);
    }
    return slopes;
  };
}

function compareArcChannels(
  a: readonly PhaseSegment[], b: readonly PhaseSegment[], min: number, max: number,
  channels: readonly string[], timeQuantum: number,
): void {
  function valueAt({ from, to }: PhaseSegment, x: number, channel: number): number {
    if (x === from.x) return from.values[channel];
    if (x === to.x) return to.values[channel];
    return between(from.values[channel], to.values[channel], (x - from.x) / (to.x - from.x));
  }

  // Walk the union of both arcs' x boundaries. The difference is affine
  // inside each interval and its allowance is constant for that segment pair.
  let i = 0, j = 0, left = min;
  while (left < max) {
    const first = a[i], second = b[j];
    const right = Math.min(first.to.x, second.to.x);
    const boundaries = [left, right];
    for (const [channel, name] of channels.entries()) {
      const maxSlope = Math.max(first.slopes[channel], second.slopes[channel]);
      // Each arc can contribute a separate timing error of up to Q.
      const tolerance = SCENE_PHASE_CHANNEL_TOLERANCE + 2 * (maxSlope * timeQuantum);
      for (const x of boundaries) {
        const firstValue = valueAt(first, x, channel), secondValue = valueAt(second, x, channel);
        const difference = Math.abs(firstValue - secondValue);
        if (!finite(tolerance) || !finite(difference) || difference > tolerance) {
          throw new PhaseRefusal('unavailable',
            `scene-driven channels disagree between arcs at view-centre x ${x}. ${name} values ${firstValue} and ${secondValue}, difference ${difference}, allowed tolerance ${tolerance}`);
        }
      }
    }
    left = right;
    if (right === first.to.x) i++;
    if (right === second.to.x) j++;
  }
}

function sceneArcs(knots: readonly PhaseKnot[], duration: number, channels: readonly string[], timeQuantum: number) {
  const last = knots.length - 1;
  const edges = knots.slice(0, last).flatMap((knot, i) => {
    const sign = Math.sign(knots[i + 1].x - knot.x);
    return sign === 0 ? [] : [{ i, sign }];
  });
  const changes = edges.filter((edge, j) => edge.sign !== edges[(j + edges.length - 1) % edges.length].sign);
  if (changes.length < 2 || changes.length % 2 !== 0) {
    throw new PhaseRefusal('unavailable', 'view-centre x needs an even number of monotonic arcs (at least two)');
  }
  let min = knots[0].x, max = min;
  for (const { x } of knots) {
    min = Math.min(min, x);
    max = Math.max(max, x);
  }
  if (!positive(max - min)) {
    throw new PhaseRefusal('unavailable', 'view-centre x has an invalid travel range');
  }

  const slopesInWindow = phaseSlopeWindows(knots, duration, timeQuantum);
  const segmentSlopes = knots.slice(0, last).map((_, i) => slopesInWindow(i, i + 1));
  function buildArc(start: number, end: number, rising: boolean): PhaseArc & { segments: PhaseSegment[] } {
    const walk: PhaseKnot[] = [];
    const segments: PhaseSegment[] = [];
    let lastMovingEnd = start;
    for (let index = start; index <= end; index++) {
      const i = index % last;
      const knot = knots[i];
      walk.push({ ...knot, time: knot.time + (index >= last ? duration : 0) });
      // Use the original compiled interval for slope, including the terminal
      // knot at the seam and the adjacent end of any plateau.
      const next = knots[i + 1];
      if (index < end && knot.x !== next.x) {
        const slopes = segmentSlopes[i];
        segments.push(rising ? { from: knot, to: next, slopes } : { from: next, to: knot, slopes });
        lastMovingEnd = index + 1;
      }
    }
    if (!rising) {
      walk.reverse();
      segments.reverse();
    }
    const nodes: PhaseNode[] = [];
    for (const knot of walk) {
      const node = nodes[nodes.length - 1];
      if (!node || knot.x !== node.x) {
        nodes.push({ x: knot.x, first: knot.time, last: knot.time, values: knot.values });
        continue;
      }
      if (!matchesLimits(knot.values, node.values)) {
        throw new PhaseRefusal('unavailable', `scene-driven channels change at fixed view-centre x ${knot.x}`);
      }
      node.first = Math.min(node.first, knot.time);
      node.last = Math.max(node.last, knot.time);
    }
    // A clamp keeps x fixed. Its nominal phase can still be anywhere on the
    // endpoint plateau, and the timing error can reach beyond that plateau.
    const left = segments[0].from, right = segments[segments.length - 1].to;
    if (min < left.x) {
      const slopes = rising ? slopesInWindow(start, start) : slopesInWindow(lastMovingEnd, end);
      segments.unshift({ from: { ...left, x: min }, to: left, slopes });
    }
    if (right.x < max) {
      const slopes = rising ? slopesInWindow(lastMovingEnd, end) : slopesInWindow(start, start);
      segments.push({ from: right, to: { ...right, x: max }, slopes });
    }
    return { rising, nodes, segments };
  }

  // Each turn is shared by two arcs. Splitting at the outgoing edge leaves
  // the preceding plateau on the arriving arc, including across the seam.
  for (const { i, sign } of changes) {
    const x = knots[i].x;
    if (Math.abs(x - (sign === 1 ? min : max)) > SCENE_PHASE_ENDPOINT_TOLERANCE) {
      throw new PhaseRefusal('unavailable', `view-centre x arc endpoint ${x} does not reach its global extremum`);
    }
  }
  const arcs = changes.map(({ i, sign }, j) => {
    const next = changes[(j + 1) % changes.length].i;
    return buildArc(i, next > i ? next : next + last, sign === 1);
  });
  for (const [i, { segments }] of arcs.entries()) {
    for (let j = i + 1; j < arcs.length; j++) {
      compareArcChannels(segments, arcs[j].segments, min, max, channels, timeQuantum);
    }
  }
  return { arcs, range: [min, max] as const };
}

function proveOpaqueBackdrop(
  doc: CompiledDocument, pose: LiveTrack['first'], backdrop: string, pageImages: PhaseInput['pageImages'],
): void {
  const slot = doc.slots.find(slot => slot.name === backdrop);
  const attachment = slot?.setup == null ? undefined
    : doc.skins.find(skin => skin.name === 'default')?.attachments[backdrop]?.[slot.setup];
  const drawn = pose.drawn.find(drawn => drawn.slot === backdrop);
  const row = pose.slots.find(row => row[0] === backdrop);
  if (!slot || !activeBones(doc).has(slot.bone) || attachment?.kind !== 'region' || attachment.sequenceCount !== undefined
    || drawn?.kind !== 'region' || drawn.colour[3] !== 1 || row?.[5] !== 1 || row[8] !== 'Normal' || doc.pages === null) {
    throw new PhaseRefusal('coverage', `backdrop ${JSON.stringify(backdrop)} needs a stable opaque normal-blend region`);
  }
  const { drawn: regions } = drawnRegions(doc, pose.shown, [backdrop], {
    lookup: documentPageLookup(doc.pages), sequences: new Map(),
  });
  const found = regions?.[0]?.found;
  const image = found && pageImages.get(found.page.name);
  if (!found || !image || !positive(image.naturalWidth) || !positive(image.naturalHeight)) {
    throw new PhaseRefusal('coverage', 'the backdrop atlas page has no loaded image');
  }

  const uv = regionPageUvs(found.region, found.page);
  const xs = uv.filter((_, i) => i % 2 === 0), ys = uv.filter((_, i) => i % 2 === 1);
  function footprint(values: number[], size: number): [number, number] {
    const lo = Math.min(...values), hi = Math.max(...values);
    if (!(0 <= lo && lo < hi && hi <= 1)) throw new PhaseRefusal('coverage', 'invalid backdrop atlas UV bounds');
    // Sample positions are relative to texel centres. Include both bilinear
    // taps at each limit; WebGL clamps at the page edge.
    const float32Guard = 4 * 2 ** -24 * size;
    return [
      Math.max(0, Math.floor(lo * size - 0.5 - float32Guard)),
      Math.min(size, Math.floor(hi * size - 0.5 + float32Guard) + 2),
    ];
  }
  const [left, right] = footprint(xs, image.naturalWidth);
  const [top, bottom] = footprint(ys, image.naturalHeight);
  const width = right - left, height = bottom - top;
  const canvas = image.ownerDocument.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) throw new Error('no 2D context');
    context.drawImage(image, left, top, width, height, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] !== 255) throw new PhaseRefusal('coverage', 'the backdrop atlas region or its bilinear support has nonopaque texels');
    }
  } catch (error) {
    if (error instanceof PhaseRefusal) throw error;
    throw new PhaseRefusal('coverage', 'the backdrop atlas pixels could not be read');
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function coverageProof(quad: readonly number[]) {
  if (quad.length !== 8 || !quad.every(finite)) throw new PhaseRefusal('coverage', 'invalid backdrop quad');
  const edges = [0, 2, 4, 6].map((i) => {
    const next = (i + 2) % 8;
    const dx = quad[next] - quad[i], dy = quad[next + 1] - quad[i + 1];
    const length = Math.hypot(dx, dy);
    const nx = -dy / length, ny = dx / length;
    const opposite = (i + 4) % 8, far = (i + 6) % 8;
    const winding = Math.sign(nx * (quad[opposite] - quad[i]) + ny * (quad[opposite + 1] - quad[i + 1]));
    if (!positive(length) || winding === 0 ||
      !(winding * (nx * (quad[far] - quad[i]) + ny * (quad[far + 1] - quad[i + 1])) > 0)) {
      throw new PhaseRefusal('coverage', 'backdrop needs a convex, nondegenerate quad');
    }
    return { i, x: nx * winding, y: ny * winding, dx, dy };
  });
  return (at: number, corners: readonly number[], view: CanvasViewport, output: SceneCameraFrame['output'], zoom: number) => {
    const left = view.x, top = view.y + view.height;
    const right = left + output.width / zoom, bottom = top - output.height / zoom;
    if (corners.length !== 8 || !corners.every(finite) || ![left, top, right, bottom].every(finite) ||
      !(left < right && bottom < top)) {
      throw new PhaseRefusal('coverage', `nonfinite backdrop or view at ${at} compiled s`);
    }
    const tolerance = edgeTolerance(left, top, right, bottom, ...corners, ...quad);
    for (const { i, x, y, dx, dy } of edges) {
      const next = (i + 2) % 8;
      if (Math.abs(corners[next] - corners[i] - dx) > tolerance ||
        Math.abs(corners[next + 1] - corners[i + 1] - dy) > tolerance) {
        throw new PhaseRefusal('coverage', `backdrop quad changes shape at ${at} compiled s`);
      }
      const a = x >= 0 ? left : right, b = y >= 0 ? bottom : top;
      const margin = x * (a - corners[i]) + y * (b - corners[i + 1]);
      if (!finite(margin) || margin < -tolerance) {
        throw new PhaseRefusal('coverage', `backdrop edge ${i / 2} has margin ${margin} scene px at ${at} compiled s`);
      }
    }
  };
}

function sceneInverse(
  knots: readonly PhaseKnot[], duration: number, arcs: readonly PhaseArc[], range: readonly [number, number],
): PhaseResult {
  function nearest({ nodes, rising }: PhaseArc, x: number, near: number): number {
    x = Math.max(nodes[0].x, Math.min(nodes[nodes.length - 1].x, x));
    const i = bracket(nodes, x, point => point.x);
    const a = nodes[i], b = nodes[i + 1];
    let { first, last } = a;
    if (x !== a.x) {
      first = last = between(rising ? a.last : a.first, rising ? b.first : b.last, (x - a.x) / (b.x - a.x));
    }
    // Project onto each nearby copy of the solution interval. Visit them
    // in time order so a tie within this arc keeps the earlier copy.
    const turn = Math.floor((near - first) / duration);
    let phase = near, distance = Infinity;
    for (const copy of [turn - 1, turn, turn + 1]) {
      const offset = copy * duration;
      const candidate = Math.max(first + offset, Math.min(near, last + offset));
      const delta = Math.abs(candidate - near);
      if (delta < distance) {
        phase = candidate;
        distance = delta;
      }
    }
    return phase;
  }
  return {
    ok: true, range,
    xAt(phase) {
      const time = phase % duration;
      const i = bracket(knots, time, knot => knot.time);
      const a = knots[i], b = knots[i + 1];
      return time === a.time ? a.x : between(a.x, b.x, (time - a.time) / (b.time - a.time));
    },
    phaseAt(x, near) {
      let phase = near, distance = Infinity, rising = false;
      for (const arc of arcs) {
        const candidate = nearest(arc, x, near);
        const delta = Math.abs(candidate - near);
        if (delta < distance || (delta === distance && (arc.rising === rising ? candidate < phase : arc.rising))) {
          phase = candidate;
          distance = delta;
          rising = arc.rising;
        }
      }
      // Keep the closest branch across the seam at time zero. The player
      // accepts only nonnegative track time, so use its equivalent phase.
      return phase < 0 ? phase + Math.ceil(-phase / duration) * duration : phase;
    },
  };
}

/** @internal Certify horizontal phase travel on a digest-bound scene hold. */
export function buildScenePhase({ report, doc, animation, viewAt, backdrop, pageImages, binding }: PhaseInput): PhaseResult {
  try {
    const refuse: Refuse = (_code, reason) => {
      throw new PhaseRefusal('unavailable', reason);
    };
    const header = readCameraHeader(report, refuse);
    const stage = doc.stated?.stage;
    const source = doc.animations.find(take => take.name === animation);
    const duration = source?.timelines.duration;
    if (!source || !positive(duration) || !header || header.backdrop !== backdrop || !validViewport(stage)) {
      return { ok: false, kind: 'unavailable', reason: 'horizontal travel needs a keyed, positive-duration scene camera loop' };
    }
    const rawTrack = header.tracks[animation];
    const camera = readTrack(rawTrack, duration, stage, `scene camera track ${JSON.stringify(animation)}`, refuse);
    if (!camera.loop) return { ok: false, kind: 'unavailable', reason: 'horizontal travel needs a looping camera track' };
    const steps = binding.backdropSteps;
    const cameraKnots = camera.phaseKnots(steps);
    const times = new Set(cameraKnots);
    const modelKeys = new Set<number>();
    const modelSteps = new Map<number, number[]>();
    const owned = effectiveChannels(source, binding);
    for (const [index, { bone, timeline, channel }] of owned.entries()) {
      const label = `bone ${JSON.stringify(bone)}.${timeline.kind}`;
      for (const at of runtimeKnots(timeline.keys, channel, label)) {
        if (at >= 0 && at <= duration) times.add(at);
      }
      for (const [i, { time }] of timeline.keys.entries()) {
        if (time <= 0) continue;
        modelKeys.add(time);
        if (i > 0 && timeline.keys[i - 1].curve !== 'stepped') continue;
        const fields = modelSteps.get(time) ?? [];
        fields.push(index);
        modelSteps.set(time, fields);
      }
    }

    const poseDoc = underNoSkin(doc);
    let track: LiveTrack | undefined;
    let values: readonly number[] = [];
    let leftAt: number | undefined;
    function poseAt(at: number, left: boolean) {
      leftAt = left ? at : undefined;
      const previous = track?.trackTime ?? 0;
      if (!track || at <= previous || previous + (at - previous) !== at) {
        track = openTrack(poseDoc, animation, {
          loop: false, reset: 'animation', clock: () => 0,
          adjust(locals) {
            values = owned.map(({ bone, field }) => locals.bone(bone)[field]);
          },
        }, {
          search(keys, time) {
            // Ask Core to evaluate the exact one-sided limit at its key,
            // with the previous effective key or the setup value before it.
            let lo = -1, hi = keys.length;
            while (hi - lo > 1) {
              const mid = (lo + hi) >>> 1;
              if (keys[mid].time < time || (keys[mid].time === time && time !== leftAt)) lo = mid;
              else hi = mid;
            }
            return lo;
          },
        });
      }
      const pose = at === 0 ? track.first : track.step(at - track.trackTime);
      return { pose, values };
    }

    const firstPose = poseAt(0, false);
    const knots: PhaseKnot[] = [];
    const coverage: {
      at: number; quad: readonly number[]; view: CanvasViewport; output: SceneCameraFrame['output']; zoom: number;
    }[] = [];
    let rotating = false;
    const fixed = owned.map(({ bone, field }) => binding.backdropAncestry.has(bone) && field !== 'x' && field !== 'y');
    const centreX = stage.x + stage.width / 2;
    let previousLimit: Sample | undefined;
    for (const at of [...times].sort((a, b) => a - b)) {
      const view = viewAt(at);
      if (view === null || view.animation !== animation || !view.loop || view.compiledSeconds !== at) {
        throw new PhaseRefusal('unavailable', `missing compiled camera view at ${at} s`);
      }
      const actual = viewValues(view);
      const right = at === 0 ? firstPose : poseAt(at, false);
      const steppedFields = modelSteps.get(at);
      const left = modelKeys.has(at) ? poseAt(at, true) : right;
      if (steppedFields?.some(i => left.values[i] !== right.values[i]) || !matchesLimits(left.values, right.values)) {
        throw new PhaseRefusal('unavailable', `scene-driven channels have a step at ${at} compiled s`);
      }
      rotating ||= fixed.some((mustBeFixed, i) => mustBeFixed &&
        (left.values[i] !== firstPose.values[i] || right.values[i] !== firstPose.values[i]));
      const x = centreX + actual[0];
      const quad = right.pose.drawn.find(row => row.slot === backdrop)?.vertices ?? [];
      if (at > 0) {
        const sample = cameraKnots.has(at) ? camera.phaseLimit(at, true, steps) : view;
        if (!matchesLimits(viewValues(sample), actual)) {
          throw new PhaseRefusal('unavailable', `camera has a discontinuity before ${at} compiled s`);
        }
        const sign = Math.sign(sample.pan[0] - previousLimit!.pan[0]);
        if (sign !== Math.sign(x - knots[knots.length - 1].x)) {
          throw new PhaseRefusal('unavailable', `the camera slope cannot be resolved at ${at} compiled s`);
        }
        const leftQuad = left.pose.drawn.find(row => row.slot === backdrop)?.vertices ?? [];
        coverage.push({ at, quad: leftQuad, view: cameraView(stage, sample, animation, refuse), output: view.output, zoom: sample.zoom });
      }
      if (at < duration) {
        const sample = cameraKnots.has(at) ? camera.phaseLimit(at, false, steps) : view;
        if (!matchesLimits(viewValues(sample), actual)) {
          throw new PhaseRefusal('unavailable', `camera has a discontinuity after ${at} compiled s`);
        }
        previousLimit = sample;
        coverage.push({ at, quad, view: cameraView(stage, sample, animation, refuse), output: view.output, zoom: sample.zoom });
      }
      coverage.push({ at, quad, view: view.viewWorld, output: view.output, zoom: view.zoom });
      knots.push({ time: at, x, values: [actual[1], actual[2], ...right.values] });
    }

    const first = knots[0], terminal = knots[knots.length - 1];
    if (!matchesLimits([first.x, ...first.values], [terminal.x, ...terminal.values])) {
      throw new PhaseRefusal('unavailable', 'view and scene-driven channels need a continuous loop seam');
    }
    terminal.x = first.x;
    const coreTimeUnit = 2 ** Math.max(-149, Math.floor(Math.log2(duration)) - 23);
    const authoredTimeUnit = isRecord(rawTrack) ? phaseKeyTimeUnits.get(rawTrack) : undefined;
    const timeQuantum = coreTimeUnit + ((authoredTimeUnit ?? 0) / camera.duration) * duration;
    const channels = ['view y', 'reciprocal zoom', ...owned.map(({ bone, field }) => `${bone}.${field}`)];
    const { arcs, range } = sceneArcs(knots, duration, channels, timeQuantum);
    if (rotating) throw new PhaseRefusal('coverage', 'backdrop ancestry needs constant rotation, scale and shear');
    proveOpaqueBackdrop(poseDoc, firstPose.pose, backdrop, pageImages);

    // With a fixed basis throughout the admitted ancestry, only the
    // translated world origins can change. Those origins, the view centre
    // and its half-spans (linear in reciprocal zoom) are affine on each
    // interval of this joint partition. Every inward edge margin is affine
    // there too, so checking both limits suffices for all interior phases.
    const proveCoverage = coverageProof(coverage[0].quad);
    for (const { at, quad, view, output, zoom } of coverage) proveCoverage(at, quad, view, output, zoom);
    return sceneInverse(knots, duration, arcs, range);
  } catch (error) {
    if (error instanceof PhaseRefusal) return { ok: false, kind: error.kind, reason: error.message };
    if (error instanceof CoreInputError) return { ok: false, kind: 'unavailable', reason: error.message };
    throw error;
  }
}
