import { CoreInputError, openTrack, underNoSkin, type CompiledDocument, type LiveTrack } from '@rig-c/core/core';
import type { CanvasViewport } from '../CanvasRenderer.js';
import type { BoneLocals } from '../player.js';
import { numericBoneChannels, type SceneHoldBinding } from './hold.js';
import { coverageProof, proveOpaqueBackdrop } from './phase-coverage.js';
import { matchesLimits, PhaseRefusal, runtimeKnots, type BoneTimeline } from './phase-math.js';
import { sceneArcs, sceneInverse, type PhaseKnot, type PhaseResult } from './phase-travel.js';
import { observedPhaseKeyTimeUnit, readCameraHeader } from './report.js';
import { readTrack } from './track.js';
import { isRecord, positive, type Refuse } from './validation.js';
import { cameraView, validViewport, type OutputSize, type Sample } from './viewport.js';

type PhaseView = Sample & {
  readonly animation: string;
  readonly compiledSeconds: number;
  readonly loop: boolean;
  readonly viewWorld: Readonly<CanvasViewport>;
  readonly output: OutputSize;
};

export type PhaseInput<View extends PhaseView = PhaseView> = {
  report: unknown;
  doc: CompiledDocument;
  animation: string;
  /** Compiled seconds, with a distinct terminal view at exactly the duration. */
  viewAt: (phase: number) => View | null;
  backdrop: string;
  pageImages: ReadonlyMap<string, HTMLImageElement>;
  binding: Extract<SceneHoldBinding, { behavior: 'hold' }>;
};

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

const viewValues = ({ pan, zoom }: Sample): readonly number[] => [pan[0], pan[1], 1 / zoom];

/** @internal Certify horizontal phase travel on a digest-bound scene hold. */
export function buildScenePhase({ report, doc, animation, viewAt, backdrop, pageImages, binding }: PhaseInput): PhaseResult {
  try {
    const refuse: Refuse<string> = (_code, reason) => {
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
      at: number; quad: readonly number[]; view: CanvasViewport; output: OutputSize; zoom: number;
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
    const authoredTimeUnit = isRecord(rawTrack) ? observedPhaseKeyTimeUnit(rawTrack) : undefined;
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
