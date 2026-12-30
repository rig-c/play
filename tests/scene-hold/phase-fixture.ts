import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { type SceneHoldWindow } from '../scene-camera-harness.js';
import {
  type Frame, origin, prefix, fixtureRoot, authored, readReport, plantReport, phase, unshifted,
} from './harness.js';

const phaseZoom = 16 / 15;
export const phaseHalfTravel = 20;
const swing = (time: number) => 1 - Math.abs(2 - time);
export const repeatedCycles = 9;
const repeatedPeriod = 10 / 3;
export const keysPerCycle = 16;
export const segmentsPerArc = keysPerCycle / 2;
const repeatedDuration = repeatedCycles * repeatedPeriod;
export const repeatedPan = { x: 12, y: 10 };
export const repeatedForegroundX = 7;
// Accumulate each cycle's authored key times from its sequential cycle origin.
const repeatedTimes = (() => {
  const times: number[] = [];
  let cycleStart = 0;
  for (let cycle = 0; cycle < repeatedCycles; cycle++, cycleStart += repeatedPeriod) {
    let time = cycleStart;
    for (let key = 0; key < keysPerCycle; key++, time += repeatedPeriod / keysPerCycle) times.push(time);
  }
  return [...times, repeatedDuration];
})();
const repeatedReportTimes = repeatedTimes.map(time => Number(time.toFixed(6)));
// Compare six-decimal report times to the float32 at or below each authored
// model time. If mapping an otherwise shared key to compiled seconds splits
// it by double roundoff, store the preceding float32 to keep the knots distinct.
export const repeatedModelTimes = (() => {
  const stored = new Float32Array(1);
  const bits = new Uint32Array(stored.buffer);
  return repeatedTimes.map((time, i) => {
    const reportTime = repeatedReportTimes[i];
    const mappedReportTime = reportTime / repeatedDuration * repeatedDuration;
    stored[0] = time;
    if (stored[0] > time || (stored[0] === reportTime && mappedReportTime !== reportTime)) bits[0]--;
    return stored[0];
  });
})();
const latePeak = (repeatedCycles - 2) * keysPerCycle + segmentsPerArc;
const bumpPeak = segmentsPerArc;
export const channelFloor = 1e-5;
const repeatedTimeQuantum = 2 ** (Math.floor(Math.log2(repeatedDuration)) - 23) + 1e-6;
export const twiceRepeatedTimeQuantum = 2 * repeatedTimeQuantum;
export const bumpSpan = Math.min(
  repeatedModelTimes[bumpPeak] - repeatedModelTimes[bumpPeak - 1],
  repeatedModelTimes[bumpPeak + 1] - repeatedModelTimes[bumpPeak],
);
// With zero neighbours the steepest adjacent slope is bump / bumpSpan.
// Solve bump = 2 * (channelFloor + (bump / bumpSpan) * 2Q).
export const foregroundBump = Math.fround(2 * channelFloor / (1 - 2 * twiceRepeatedTimeQuantum / bumpSpan));
type PhaseVariant = 'symmetric' | 'disagreeing-arcs' | 'off-grid-rotation' | 'curve-reversal'
  | 'repeated' | 'repeated-disagreeing-channel' | 'repeated-short-cycle';

export function repeatedCameraKeys(shortCycle = false) {
  return repeatedReportTimes.map((time, i) => {
    const knot = i % keysPerCycle;
    const distance = Math.min(knot, keysPerCycle - knot);
    const value = distance === segmentsPerArc / 2 ? 0 : -Math.cos(Math.PI * distance / segmentsPerArc);
    return {
      time,
      value: shortCycle && i === latePeak ? 0.9 : value,
    };
  });
}

export function linearSample(keys: readonly { time: number; value: number }[], time: number) {
  const next = keys.findIndex(key => key.time > time);
  if (next === 0) return keys[0].value;
  if (next === -1) return keys[keys.length - 1].value;
  const a = keys[next - 1], b = keys[next];
  return a.value + (b.value - a.value) * ((time - a.time) / (b.time - a.time));
}

// Derive test-only pairs from the public Parts/Core fixture. Reuse its image
// page and life tracks. Generate the camera keys and 12 Hz rows for the new
// swing, then bind its exact model bytes. The original Parts pair stays intact.
export async function plantPhaseFixture(page: Page, variant: PhaseVariant = 'symmetric') {
  type BoneKeys = { name: string; timelines: { name: string; keys: unknown[] }[] };
  const model: { animations: { name: string; duration: number; bones: BoneKeys[] }[] } =
    JSON.parse(await readFile(join(fixtureRoot, 'scene-hold', 'skeleton.model.json'), 'utf8'));
  const idle = model.animations.find(row => row.name === 'idle')!;
  const bone = (name: string) => idle.bones.find(row => row.name === name)!;
  const repeated = variant.startsWith('repeated');
  const duration = repeated ? repeatedDuration : idle.duration;
  const cameraKeys = repeated ? repeatedCameraKeys(variant === 'repeated-short-cycle')
    : [0, 2, 4].map(time => ({ time, value: swing(time) }));
  const modelKeys = repeated ? cameraKeys.map(({ value }, i) => ({ time: repeatedModelTimes[i], value })) : cameraKeys;
  idle.duration = duration;
  const panTravel = repeated ? repeatedPan : { x: phaseHalfTravel, y: 19 };
  const backdropX = modelKeys.map(({ time, value }) => ({
    time: Math.fround(time), value: Math.fround(2 * value),
  }));
  for (const [name, x, y] of [
    ['backdrop', 2, 0], ['foreground', repeated ? repeatedForegroundX : 3, 0], ['actor:placement', 5, -4],
  ] as const) {
    bone(name).timelines = [{
      name: 'translate',
      keys: modelKeys.map(({ time, value }, i) => ({
        time, x: x * value,
        y: variant === 'repeated-disagreeing-channel' && name === 'foreground' && i === bumpPeak ? foregroundBump : y * value,
      })),
    }];
  }
  const report = await readReport();
  if (variant === 'disagreeing-arcs') {
    // The asymmetry exists only between two report rows on the return arc.
    bone('foreground').timelines[0].keys = [0, 2, 3, 3 + 1 / 32, 3 + 1 / 16, 4]
      .map(time => ({ time, x: 3 * swing(time), y: time === 3 + 1 / 32 ? 2 : 0 }));
  }
  if (variant === 'off-grid-rotation') {
    // Bump once on each arc at the same x, between the seam and its adjacent
    // rows. Every sampled backdrop quad still agrees with the symmetric case.
    bone('backdrop').timelines.push({
      name: 'rotate',
      keys: [0, 1 / 32, 1 / 16, 4 - 1 / 16, 4 - 1 / 32, 4]
        .map(time => ({ time, value: time === 1 / 32 || time === 4 - 1 / 32 ? 1 : 0 })),
    });
    report.scene_driven!.idle.timelines.push('bone backdrop.rotate');
    report.scene_driven!.idle.timelines.sort();
  }
  const body = JSON.stringify(model);
  const modelUrl = `${prefix}/owned/${variant}.model.json`;
  await page.route(`${origin}${modelUrl}`, route => route.fulfill({ body, contentType: 'application/json' }));
  const camera = report.camera!;
  const stockQuad = camera.tracks.idle.frames[0].backdrop_quad;
  const keys: { t: number; pan: number[]; zoom: number; curve?: number[] }[] =
    cameraKeys.map(({ time: t, value }) => ({ t, pan: [panTravel.x * value, panTravel.y * value], zoom: phaseZoom }));
  if (variant === 'curve-reversal') {
    // The rising key interval stays inside the global range but reverses
    // direction in its interior. A key-endpoint-only check would miss it.
    keys[0].curve = [0.5, 45, 1.5, -45, 0.5, 42.75, 1.5, -42.75, 0.5, 0.9375, 1.5, 0.9375];
  }
  const sampleTimes = repeated ? Array.from({ length: duration * 12 + 1 }, (_, frame) => {
    const authored_time = frame / 12;
    return { frame, authored_time, compiled_time: authored_time / duration * duration };
  }) : camera.tracks.idle.frames;
  const coverageRows = sampleTimes.map(({ frame, compiled_time, authored_time }) => {
    const progress = repeated ? linearSample(cameraKeys, authored_time) : swing(compiled_time);
    const pan = [panTravel.x * progress, panTravel.y * progress];
    const [x, y] = pan.map(value => 64 + value);
    const view = [x - 60, y - 60, x + 60, y + 60];
    const offset = repeated ? linearSample(backdropX, compiled_time) : 2 * progress;
    const backdrop_quad = stockQuad.map(([a, b]) => [a + offset, b]);
    return { frame, compiled_time, authored_time, pan, zoom: phaseZoom, view, backdrop_quad };
  });
  camera.model_sha256 = createHash('sha256').update(body).digest('hex');
  const generated = { ...report, idle_duration: duration, camera: { ...camera,
    tracks: { ...camera.tracks, idle: { ...camera.tracks.idle, duration, compiled_duration: duration, keys, frames: coverageRows } },
  } };
  if (variant === 'curve-reversal') {
    const samples = await page.evaluate(args => (window as SceneHoldWindow).sceneHoldTest.sampleCompiledKey(
      args.input, args.report, 'idle', args.seconds,
    ), { input: { ...authored, modelUrl }, report: generated, seconds: coverageRows.map(row => row.compiled_time) });
    coverageRows.forEach((row, i) => {
      const sample = samples[i];
      if (!sample) throw new Error(`Expected the curved camera at row ${i}`);
      const { viewWorld: { x, y, width, height }, pan, zoom } = sample;
      row.pan = [...pan];
      row.zoom = zoom;
      row.view = [64 + x, 128 - y - height, 64 + x + width, 128 - y];
    });
  }
  return { ...await plantReport(page, variant, generated), modelUrl };
}

export function displayedView(row: Frame) {
  if (!row.view) throw new Error('Expected a projected view in the pointer phase trace');
  return row.view;
}

export function backdropMargin(row: Frame) {
  const points = unshifted(row, 'backdrop');
  const { width, height } = row.draw;
  const corners = [[0, 0], [width, 0], [width, height], [0, height]];
  return Math.min(...corners.flatMap(([x, y]) => corners.map((_, edge) => {
    const i = 2 * edge, j = (i + 2) % points.length;
    const dx = points[j] - points[i], dy = points[j + 1] - points[i + 1];
    return (dx * (y - points[i + 1]) - dy * (x - points[i])) / Math.hypot(dx, dy);
  })));
}

export function checkPhaseView(row: Frame, time: number, x: number, pan = { x: phaseHalfTravel, y: 19 }) {
  expect(phase(row)).toBeCloseTo(time, 7);
  const view = displayedView(row);
  expect(view.x).toBeCloseTo(x, 7);
  expect(view.y).toBeCloseTo(64 - pan.y * x / pan.x, 7);
  expect(view.zoom).toBeCloseTo(phaseZoom, 10);
}
