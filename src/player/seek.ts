import type { LiveTrack, LiveTracks, PhysicsParameterRead, RawPose } from '@rig-c/core/core';
import { captureStepperState, restoreStepperState, type StepperStateSnapshot } from './physics.js';

/** Up to 4,096 steps (~68.3 s at 60 Hz) are kept at stride 1; beyond that, every 8th step is kept. */
const SEEK_FINE_STEP_LIMIT = 4096;
export const SEEK_COARSE_STRIDE = 8;
/** Maximum number of exact target-time snapshots retained per player. */
const SEEK_EXACT_LIMIT = 1024;

export interface SeekGridEntry {
  readonly state: StepperStateSnapshot;
  readonly rawPose: RawPose;
  readonly parameters: ReadonlyMap<string, PhysicsParameterRead>;
}

export interface SeekExactEntry extends SeekGridEntry {
  readonly pose: RawPose;
}

export interface SeekCache {
  readonly mode: 'track' | 'tracks';
  readonly frontier: LiveTrack | LiveTracks;
  frontierSteps: number;
  readonly grid: Map<number, SeekGridEntry>;
  readonly exact: Map<number, SeekExactEntry>;
}

/** Replay a fixed grid of steps, then step the remaining distance to `time`. */
export function replaySteps(stepper: LiveTrack | LiveTracks, time: number, seekStep: number, step: (dt: number) => void): void {
  const steps = Math.floor(time / seekStep);
  for (let i = 0; i < steps; i++) step(seekStep);
  const rest = time - stepper.trackTime;
  if (rest > 0) step(rest);
}

/** The runtime seek uses the same floating-point additions as a replay. */
export function replayClock(time: number, seekStep: number): number {
  const steps = Math.floor(time / seekStep);
  let clock = 0;
  for (let i = 0; i < steps; i++) clock += seekStep;
  const rest = time - clock;
  if (rest > 0) clock += rest;
  return clock;
}

type Stepper = LiveTrack | LiveTracks;
type ReadParameters = (live: Stepper) => ReadonlyMap<string, PhysicsParameterRead>;

export function createSeekCache(
  mode: SeekCache['mode'], frontier: Stepper, rawPose: RawPose, readParameters: ReadParameters,
): SeekCache {
  const initial = { state: captureStepperState(frontier), rawPose, parameters: readParameters(frontier) };
  return { mode, frontier, frontierSteps: 0, grid: new Map([[0, initial]]), exact: new Map() };
}

function extendGrid(
  cache: SeekCache, steps: number, seekStep: number,
  readParameters: ReadParameters, current: () => boolean,
): void {
  while (cache.frontierSteps < steps) {
    const raw = cache.frontier.step(seekStep);
    if (!current()) return;
    cache.frontierSteps++;
    if (cache.frontierSteps <= SEEK_FINE_STEP_LIMIT || cache.frontierSteps % SEEK_COARSE_STRIDE === 0) {
      cache.grid.set(cache.frontierSteps, {
        state: captureStepperState(cache.frontier),
        rawPose: raw,
        parameters: readParameters(cache.frontier),
      });
    }
  }
}

/** Restore an exact hit or walk from the last retained grid point. A callback
 * may replace the playing entry at any step, including on the cache frontier.
 * Never restore the old clock over a replacement or publish a stale pose. */
export function seekPose(
  cache: SeekCache, stepper: Stepper, time: number, seekStep: number,
  readParameters: ReadParameters, current: () => boolean, poseOf: (raw: RawPose) => RawPose,
): SeekExactEntry | null {
  const exact = cache.exact.get(time);
  if (exact !== undefined) {
    restoreStepperState(stepper, exact.state);
    return exact;
  }
  const steps = Math.floor(time / seekStep);
  extendGrid(cache, steps, seekStep, readParameters, current);
  if (!current()) return null;
  const baseStep = cache.grid.has(steps) ? steps : steps - (steps % SEEK_COARSE_STRIDE);
  const base = cache.grid.get(baseStep)!;
  restoreStepperState(stepper, base.state);
  let rawPose = base.rawPose;
  for (let i = baseStep; i < steps; i++) {
    rawPose = stepper.step(seekStep);
    if (!current()) return null;
  }
  const rest = time - stepper.trackTime;
  if (rest > 0) {
    rawPose = stepper.step(rest);
    if (!current()) return null;
  }
  const parameters = rest > 0 || baseStep !== steps ? readParameters(stepper) : base.parameters;
  const pose = poseOf(rawPose);
  const entry = { state: captureStepperState(stepper), rawPose, pose, parameters };
  rememberExact(cache, time, entry);
  return entry;
}

function rememberExact(cache: SeekCache, time: number, entry: SeekExactEntry): void {
  if (cache.exact.size >= SEEK_EXACT_LIMIT) {
    const oldest = cache.exact.keys().next().value;
    if (oldest !== undefined) cache.exact.delete(oldest);
  }
  cache.exact.set(time, entry);
}
