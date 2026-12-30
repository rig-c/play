import type { CanvasViewport } from '../CanvasRenderer.js';
import { cameraLimits } from '../composed-camera.js';

type Point = { readonly x: number; readonly y: number };
export type Layout = {
  cssWidth: number;
  cssHeight: number;
  width: number;
  height: number;
  dpr: number;
  excursion: Point;
  native: boolean;
};

export function measureLayout(
  surface: HTMLElement, dpr: number, stage: CanvasViewport, explicit: Point | undefined, layout?: Layout,
): Layout {
  const box = surface.getBoundingClientRect();
  const cssWidth = box.width || stage.width;
  const cssHeight = box.height || stage.height;
  if (layout?.cssWidth === cssWidth && layout.cssHeight === cssHeight && layout.dpr === dpr) return layout;
  const width = Math.ceil(cssWidth * dpr);
  const height = Math.ceil(cssHeight * dpr);
  const pixelRatio = width / stage.width;
  const native = [stage.x, stage.y, stage.width, stage.height].every(Number.isInteger)
    && stage.width * pixelRatio === width && stage.height * pixelRatio === height;
  const excursion = explicit ?? cameraLimits(cssWidth, cssHeight);
  return { cssWidth, cssHeight, width, height, dpr, native, excursion };
}

const DEFAULT_TRANSITION_MS = 120;

export function displacementLimits(options: {
  maxDisplacement?: Point;
  autoSweep?: { periodSeconds: number; maxDisplacement: Point };
  transitionMs?: number;
}, invalid: (detail: string) => Error) {
  const override = options.maxDisplacement;
  const validLimit = (limit: Point) => limit && Number.isFinite(limit.x) && limit.x >= 0
    && Number.isFinite(limit.y) && limit.y >= 0;
  if (override !== undefined && !validLimit(override)) {
    throw invalid('x and y must both be finite nonnegative CSS pixel excursions');
  }
  const explicit = override && { ...override };
  const sweep = options.autoSweep;
  if (sweep !== undefined && (!sweep || !Number.isFinite(sweep.periodSeconds) || sweep.periodSeconds <= 0
    || !validLimit(sweep.maxDisplacement))) {
    throw invalid('autoSweep needs a positive finite periodSeconds and finite nonnegative axis caps');
  }
  const sweepLimit = sweep ? { ...sweep.maxDisplacement } : { x: 0, y: 0 };
  const sweepPeriod = sweep?.periodSeconds;
  const transitionSeconds = (options.transitionMs === undefined ? DEFAULT_TRANSITION_MS : options.transitionMs) / 1000;
  if (!Number.isFinite(options.transitionMs ?? DEFAULT_TRANSITION_MS) || !(transitionSeconds > 0)) {
    throw invalid('transitionMs must be positive and finite');
  }
  return { explicit, sweepLimit, sweepPeriod, transitionSeconds };
}
