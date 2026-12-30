import { matchesLimits, PhaseRefusal, type PhaseFailure } from './phase-math.js';
import { finite, positive } from './validation.js';

export type PhaseResult = PhaseFailure | {
  ok: true;
  range: readonly [number, number];
  xAt(phase: number): number;
  phaseAt(x: number, near: number): number;
};

export type PhaseKnot = { time: number; x: number; values: readonly number[] };
type PhaseNode = { x: number; first: number; last: number; values: readonly number[] };
type PhaseArc = { rising: boolean; nodes: readonly PhaseNode[] };
type PhaseSegment = { from: PhaseKnot; to: PhaseKnot; slopes: readonly number[] };

const SCENE_PHASE_CHANNEL_TOLERANCE = 1e-5;
const SCENE_PHASE_ENDPOINT_TOLERANCE = 1e-5;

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

export function sceneArcs(knots: readonly PhaseKnot[], duration: number, channels: readonly string[], timeQuantum: number) {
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

export function sceneInverse(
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
