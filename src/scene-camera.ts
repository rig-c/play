import type { CanvasViewport } from './CanvasRenderer.js';
import type { CompiledDocument } from '@rig-c/core/core';
import { bindSceneHold as resolveSceneHold, type SceneHoldBinding as HoldBinding } from './scene-camera/hold.js';
import { buildScenePhase as certifyScenePhase, type PhaseInput } from './scene-camera/phase.js';
import type { PhaseResult } from './scene-camera/phase-travel.js';
import { readCameraHeader, recordPhaseKeyTimeUnits, requireDigest, sceneCameraDriftEvidence as readDriftEvidence } from './scene-camera/report.js';
import { readTrack, type Track } from './scene-camera/track.js';
import { durationValue, isRecord, positive, usableZoom } from './scene-camera/validation.js';
import { cameraView, validViewport } from './scene-camera/viewport.js';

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

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;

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

/** @internal Read the expected digest before the model loader parses its response. */
export function sceneCameraModelDigest(report: unknown, refuse: Refuse): string | null {
  const camera = readCameraHeader(report, refuse);
  return camera === null ? null : requireDigest(camera.digest, refuse);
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

/** @internal */
export type SceneHoldBinding = HoldBinding;

/** @internal Resolve once per take against the exact digest-bound document. */
export const bindSceneHold: (
  report: unknown, doc: CompiledDocument, name: string, view: SceneCameraFrame | null,
  loop: boolean, backdrop: string | undefined, dialBones: ReadonlySet<string>,
) => SceneHoldBinding = resolveSceneHold;

/** @internal Admit extra translation using only the producer's sampled geometry. */
export const sceneCameraDriftEvidence: (report: unknown, refuse: Refuse) => ReturnType<typeof readDriftEvidence> = readDriftEvidence;

/** @internal Certify horizontal phase travel on a digest-bound scene hold. */
export const buildScenePhase: (input: PhaseInput<SceneCameraFrame>) => PhaseResult = certifyScenePhase;
