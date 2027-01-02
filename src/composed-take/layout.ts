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
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const cssWidth = Number.isFinite(box.width) && box.width > 0 ? box.width : stage.width;
  const cssHeight = Number.isFinite(box.height) && box.height > 0 ? box.height : stage.height;
  if (layout?.cssWidth === cssWidth && layout.cssHeight === cssHeight && layout.dpr === safeDpr) return layout;
  const width = Math.ceil(cssWidth * safeDpr);
  const height = Math.ceil(cssHeight * safeDpr);
  const pixelRatio = width / stage.width;
  const native = [stage.x, stage.y, stage.width, stage.height].every(Number.isInteger)
    && stage.width * pixelRatio === width && stage.height * pixelRatio === height;
  const excursion = explicit ?? cameraLimits(cssWidth, cssHeight);
  return { cssWidth, cssHeight, width, height, dpr: safeDpr, native, excursion };
}

const DEFAULT_TRANSITION_MS = 120;

export function displacementLimits(options: {
  maxDisplacement?: Point;
  autoSweep?: { periodSeconds: number; maxDisplacement: Point };
  transitionMs?: number;
}, invalid: (detail: string) => Error) {
  const override = Object.hasOwn(options, 'maxDisplacement') ? options.maxDisplacement : undefined;
  const validLimit = (limit: unknown): limit is Point => !!limit && typeof limit === 'object' && !Array.isArray(limit)
    && Object.hasOwn(limit, 'x') && Object.hasOwn(limit, 'y')
    && typeof (limit as Point).x === 'number' && Number.isFinite((limit as Point).x) && (limit as Point).x >= 0
    && typeof (limit as Point).y === 'number' && Number.isFinite((limit as Point).y) && (limit as Point).y >= 0;
  if (override !== undefined && !validLimit(override)) {
    throw invalid('x and y must both be finite nonnegative CSS pixel excursions');
  }
  const explicit = override && { x: override.x, y: override.y };
  const sweep = Object.hasOwn(options, 'autoSweep') ? options.autoSweep : undefined;
  if (sweep !== undefined && (!sweep || typeof sweep !== 'object' || Array.isArray(sweep)
    || !Object.hasOwn(sweep, 'periodSeconds') || !Object.hasOwn(sweep, 'maxDisplacement')
    || typeof sweep.periodSeconds !== 'number' || !Number.isFinite(sweep.periodSeconds) || sweep.periodSeconds <= 0
    || !validLimit(sweep.maxDisplacement))) {
    throw invalid('autoSweep needs a positive finite periodSeconds and finite nonnegative axis caps');
  }
  const sweepLimit = sweep ? { x: sweep.maxDisplacement.x, y: sweep.maxDisplacement.y } : { x: 0, y: 0 };
  const sweepPeriod = sweep?.periodSeconds;
  const transitionMs = Object.hasOwn(options, 'transitionMs') ? options.transitionMs : undefined;
  const rawTransition = transitionMs === undefined ? DEFAULT_TRANSITION_MS : transitionMs;
  if (typeof rawTransition !== 'number' || !Number.isFinite(rawTransition) || !(rawTransition > 0)) {
    throw invalid('transitionMs must be positive and finite');
  }
  const transitionSeconds = rawTransition / 1000;
  return { explicit, sweepLimit, sweepPeriod, transitionSeconds };
}
