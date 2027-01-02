import { type CompiledDocument, eventsFired, type LiveTrack, type LiveTracks, type RawPose, type TrackEntryView } from '@rig-c/core/core';
import type { RuntimeFrames } from '../liveFrame.js';

type RigComplete = { animation: string; track: number };
type RigEvent = { name: string; time: number; int: number; float: number; string: string | null; track?: number };

type Entries = ReadonlyArray<TrackEntryView | null>;

export function currentEntry(
  track: number, animation: string | null, loop: boolean, runtimeFrames: RuntimeFrames | null,
  tracks: LiveTracks | null, single: LiveTrack | null,
) {
  if (runtimeFrames !== null) {
    if (track !== 0 || animation === null) return null;
    const pose = runtimeFrames.pose;
    return { animation, loop, trackTime: pose.trackTime, animationTime: pose.time, duration: runtimeFrames.model.animation(animation).duration, alpha: 1, additive: false };
  }
  if (tracks !== null) {
    const view = tracks.current(track);
    return view === null
      ? null
      : { animation: view.animation, loop: view.loop, trackTime: view.trackTime, animationTime: view.animationTime, duration: view.duration, alpha: view.alpha, additive: view.additive };
  }
  if (track !== 0 || single === null) return null;
  return { animation, loop, trackTime: single.trackTime, animationTime: single.animationTime, duration: single.duration, alpha: 1, additive: false };
}

export function sameEntry(before: TrackEntryView | null, after: TrackEntryView | null): boolean {
  return before !== null && after !== null && before.animation === after.animation &&
    before.loop === after.loop && after.trackTime >= before.trackTime;
}

export function dispatchRuntimeEvents(
  keys: RuntimeFrames['pose']['events'], listeners: ReadonlySet<(event: RigEvent) => void>,
): void {
  // A listener may play/seek/advance again, overwriting the borrowed list.
  // Preserve this delivery batch exactly as the oracle's detached rows do.
  for (const key of keys.slice()) {
    const event: RigEvent = { name: key.name, time: key.time, int: key.int, float: key.float, string: key.string, track: 0 };
    for (const listener of listeners) listener(event);
  }
}

export function dispatchSingleEvents(pose: RawPose, listeners: ReadonlySet<(event: RigEvent) => void>): void {
  for (const [name, time, int, float, string] of pose.events) {
    const event: RigEvent = { name, time, int, float, string, track: 0 };
    for (const listener of listeners) listener(event);
  }
}

/** One notification per step, even if the step crosses multiple cycles. */
export function dispatchCompletion(
  animation: string, track: number, loop: boolean, duration: number, before: number, after: number,
  listeners: ReadonlySet<(event: RigComplete) => void>,
): void {
  const fired = loop
    ? duration === 0 || Math.floor(after / duration) > Math.floor(before / duration)
    : before < duration && after >= duration;
  if (!fired) return;
  const payload: RigComplete = { animation, track };
  for (const listener of listeners) listener(payload);
}

export function dispatchTrackCompletions(
  before: Entries, after: Entries, listeners: ReadonlySet<(event: RigComplete) => void>,
): void {
  // Tracks opened by a listener were not stepped in this batch.
  for (let t = 0; t < after.length; t++) {
    const a = after[t];
    const b = before[t];
    if (b === null || a === null || a.animation === null || !sameEntry(b, a)) continue;
    dispatchCompletion(a.animation, t, a.loop, a.duration, b.trackTime, a.trackTime, listeners);
  }
}

/** Leave events unattributed if the per-track counts disagree with the pose. */
export function dispatchTrackEvents(
  view: CompiledDocument, pose: RawPose, before: Entries, after: Entries,
  listeners: ReadonlySet<(event: RigEvent) => void>,
): void {
  // Attribute by count: what each track's current entry fired over the step.
  const counts: number[] = [];
  let total = 0;
  for (let t = 0; t < after.length; t++) {
    const a = after[t];
    const b = before[t];
    let n = 0;
    if (a !== null && a.animation !== null) {
      const keys = view.animations.find((anim) => anim.name === a.animation)?.timelines.events ?? [];
      if (keys.length > 0) {
        const continued = sameEntry(b, a);
        const last = continued ? (b as TrackEntryView).animationTime : -1;
        const wrapped = continued && (a.animationTime < last || (a.animationTime === last && a.trackTime > (b as TrackEntryView).trackTime));
        n = eventsFired(keys, last, a.animationTime, undefined, wrapped).length;
      }
    }
    counts.push(n);
    total += n;
  }
  const attributed = total === pose.events.length;
  let track = 0;
  let left = counts[0] ?? 0;
  for (const [name, time, int, float, string] of pose.events) {
    if (attributed) {
      while (left === 0 && track < counts.length - 1) {
        track++;
        left = counts[track];
      }
      left--;
    }
    const event: RigEvent = attributed ? { name, time, int, float, string, track } : { name, time, int, float, string };
    for (const listener of listeners) listener(event);
  }
}
