import { type CompiledDocument, eventsFired, type RawPose, type TrackEntryView } from '@rig-c/core/core';
import type { RigEvent } from '../player.js';

type Entries = ReadonlyArray<TrackEntryView | null>;

export function sameEntry(before: TrackEntryView | null, after: TrackEntryView | null): boolean {
  return before !== null && after !== null && before.animation === after.animation &&
    before.loop === after.loop && after.trackTime >= before.trackTime;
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
        const last = sameEntry(b, a) ? (b as TrackEntryView).animationTime : -1;
        n = eventsFired(keys, last, a.animationTime, undefined, a.animationTime < last).length;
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
