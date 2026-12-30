import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import type { Backend, Mode, backdrop } from './harness.js';

export const PLANES = ['background', 'figure', 'foreground'] as const;
export type Point = { x: number; y: number };
export const check = (row: number, name: string) => `C2-${row} ${name}`;

export function closePoint(actual: Point, expected: Point, label: string): void {
  expect(actual.x, `${label} x`).toBeCloseTo(expected.x, 8);
  expect(actual.y, `${label} y`).toBeCloseTo(expected.y, 8);
}

export function offsets(camera: Point, mode: Mode) {
  const gains = mode === 'pan' ? [1, 1, 1] : mode === 'parallax' ? [-0.55, 0, 0.55] : [0, 0, 0];
  return Object.fromEntries(PLANES.map((plane, index) => [
    plane, { x: -camera.x * gains[index], y: camera.y * gains[index] },
  ])) as Record<(typeof PLANES)[number], Point>;
}

export function poseDigest(bytes: string) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function assertOpaque(result: Pick<Awaited<ReturnType<typeof backdrop>>, 'backend' | 'nonOpaque' | 'corners'>, backend: Backend): void {
  expect(result.backend, 'requested backend drew').toBe(backend);
  expect(result.nonOpaque, 'backdrop-only alpha < 255').toBe(0);
  expect(result.corners).toEqual([255, 255, 255, 255]);
}
