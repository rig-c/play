import { bezierPolyline, type CompiledDocument } from '@rig-c/core/core';
import { finite } from './validation.js';

export type BoneTimeline = CompiledDocument['animations'][number]['timelines']['bones'][number]['timelines'][number];
type RuntimeKey = BoneTimeline['keys'][number];

export type PhaseFailure = { ok: false; kind: 'unavailable' | 'coverage'; reason: string };

export class PhaseRefusal extends Error {
  constructor(readonly kind: PhaseFailure['kind'], reason: string) {
    super(reason);
  }
}

export function runtimeKnots(keys: readonly RuntimeKey[], channel: number, label: string): number[] {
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

export const edgeTolerance = (...values: number[]) => 4 * Number.EPSILON * Math.max(1, ...values.map(Math.abs));
export const matchesLimits = (a: readonly number[], b: readonly number[]) =>
  a.every((value, i) => Math.abs(value - b[i]) <= edgeTolerance(value, b[i]));
