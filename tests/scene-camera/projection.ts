import { expect, type Page } from '@playwright/test';
import type { Backend, Clock, Draw, MountOptions, Move, Point, SceneCameraWindow, Source } from '../scene-camera-harness.js';
import { outputClip, type Sample } from './fixtures.js';

const absoluteTolerance = 0.001;
export function authored(seconds: number): Clock {
  return { basis: 'authored', seconds };
}
export function mounted(page: Page, options: MountOptions, actions: Move[]) {
  return page.evaluate(({ options, actions }) => (window as SceneCameraWindow).sceneCameraTest.mounted(options, actions), { options, actions });
}
export function direct(page: Page, source: Source, backend: Backend, animation: string, clocks: Clock[], options?: { backdropControlIndex?: number }) {
  return page.evaluate(args => (window as SceneCameraWindow).sceneCameraTest.direct(args), { ...source, backend, animation, clocks, ...options });
}
export function close(actual: number[], expected: number[], label: string, tolerance = absoluteTolerance) {
  expect(actual, label).toHaveLength(expected.length);
  const max = Math.max(...actual.map((value, i) => Math.abs(value - expected[i])));
  expect(max, label).toBeLessThanOrEqual(tolerance);
}
export const coordinates = ({ x, y }: Point) => [x, y];
export function slot(draw: Draw, name: string) {
  const found = draw.slots.find(row => row.name === name);
  if (!found) throw new Error(`Missing drawn slot ${name}`);
  return found;
}
function figureBounds(draw: Draw) {
  const all = draw.slots.filter(({ name }) => name.startsWith('actor:')).flatMap(({ points }) => points);
  const xs = all.filter((_, i) => i % 2 === 0), ys = all.filter((_, i) => i % 2 !== 0);
  expect(all.length).toBeGreaterThan(0);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
export function projectScene([x, y]: number[], sample: Pick<Sample, 'view' | 'zoom'>) {
  return [(x - sample.view[0]) * sample.zoom, (y - sample.view[1]) * sample.zoom];
}
export function checkReport(draw: Draw, sample: Sample, label: string) {
  close(figureBounds(draw), sample.figures.find(row => row.id === 'actor')!.bounds!, `${label} figure bounds`);
  close(slot(draw, 'backdrop').points, sample.backdrop_quad.flatMap(point => projectScene(point, sample)), `${label} posed backdrop`);
}
export function checkProjection(actual: Awaited<ReturnType<typeof direct>>[number], sample: Pick<Sample, 'view' | 'zoom'>) {
  const { point, device, outside, outsideWorld } = actual;
  expect(actual.outputClip).toEqual(outputClip);
  close(coordinates(device), projectScene([point.x + 64, 128 - point.y], sample), 'public world to authored output');
  close(coordinates(actual.roundTrip), coordinates(point), 'world round trip');
  close(coordinates(outsideWorld), [
    outside.x / sample.zoom + sample.view[0] - 64, 128 - (outside.y / sample.zoom + sample.view[1]),
  ], 'inverse off the output clip');
  close(coordinates(actual.outsideRoundTrip), coordinates(outside), 'unclamped output round trip');
}
export function checkDraws(draws: Draw[], backend: Backend) {
  expect(draws.map(draw => draw.backend)).toEqual(draws.map(() => backend));
  expect(draws.some(draw => draw.triangles > 0 && draw.reused === 0)).toBe(true);
}
