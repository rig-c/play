import type { bindSceneCamera, mountComposedTake } from '../../src/composed-take.js';
import type { CanvasRenderer } from '../../src/index.js';

export type Take = Awaited<ReturnType<typeof mountComposedTake>>;
type Camera = Parameters<Take['setCamera']>[0];
type AutoSweep = NonNullable<Parameters<typeof mountComposedTake>[1]['autoSweep']>;
export type Clock = Parameters<NonNullable<ReturnType<typeof bindSceneCamera>>['sample']>[1];
export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Backend = CanvasRenderer['backend'];

export interface Source {
  modelUrl: string;
  sceneReportUrl?: string;
}
export interface MountOptions extends Source {
  backend: Backend;
  animation: string;
  loop: boolean;
  movingBackdrop?: boolean;
  bakedForeground?: false;
  camera?: Camera;
  pointerTurn?: boolean;
  maxDisplacement?: Point;
  autoSweep?: AutoSweep;
}
export interface Move {
  play?: { animation: string; loop: boolean };
  seek?: number;
  pause?: boolean;
  advance?: number;
  camera?: Camera;
  pointer?: Point;
}
