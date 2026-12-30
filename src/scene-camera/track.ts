import { CORE_DOCUMENT_SPEC, CoreInputError, f32, poseRawAnimation, readModel } from '@rig-c/core/core';
import type { CanvasViewport } from '../CanvasRenderer.js';
import { PhaseRefusal, runtimeKnots } from './phase-math.js';
import { durationValue, finite, isRecord, positive, usableZoom, type Refuse } from './validation.js';
import { cameraView, type Sample } from './viewport.js';

type TrackRefusal = Refuse<'SCENE_CAMERA_REPORT_INVALID' | 'SCENE_CAMERA_CLIP_MISMATCH' | 'SCENE_CAMERA_VIEW_INVALID'>;

type Key = Sample & { t: number; curve?: number[] | 'stepped' };
export type Track = {
  duration: number;
  compiledDuration: number;
  loop: boolean;
  authoredTime: (compiledTime: number) => number;
  sample: (time: number, compiledTime?: number, backdropSteps?: ReadonlySet<number>) => Sample;
  phaseKnots: (backdropSteps: ReadonlySet<number>) => Set<number>;
  phaseLimit: (phase: number, left: boolean, backdropSteps: ReadonlySet<number>) => Sample;
};

const PAN_CURVE_LENGTH = 8;
const floatBits = new DataView(new ArrayBuffer(4));

const matchesSample = (a: Sample, b: Sample): boolean =>
  a.pan[0] === b.pan[0] && a.pan[1] === b.pan[1] && a.zoom === b.zoom;

function storedTime(time: number): number {
  const named = f32(time);
  const nearest = Math.fround(time);
  if (named === time || nearest <= time || !Number.isFinite(nearest)) return named;
  floatBits.setFloat32(0, nearest);
  floatBits.setUint32(0, floatBits.getUint32(0) - 1);
  return f32(floatBits.getFloat32(0));
}

function coreSampler(keys: Key[], duration: number, label: string, refuse: TrackRefusal) {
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

export function readTrack(raw: unknown, compiled: number, stage: CanvasViewport, label: string, refuse: TrackRefusal): Track {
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
