import type { MeshBackend } from '../../src/DomRenderer';
import type { ModelAssets } from '../../src/loadModel';

export type SceneName = 'mesh' | 'held' | 'rigid' | 'many';
export type RuntimeMode = 'both' | 'all' | 'dom' | 'canvas' | 'official';
export type SideName = 'dom' | 'canvas' | 'official';

export interface SceneSpec {
  /** A build under `/rigs/`. */
  rig: string;
  animation: string;
  timeScale: number;
  /** Players per side. */
  count: number;
  /**
   * Stage scale for **one rig filling the pane**. A grid divides it by the
   * column count (`layoutFor`), so a rig keeps the same size relative to its
   * cell however dense the grid gets and a count sweep varies the number of
   * rigs rather than how much of each one is cropped away.
   */
  scale: number;
  /** What each rig is clipped to, in all panes. */
  clip: 'pane' | 'cell';
}

export interface BenchConfig {
  params: URLSearchParams;
  sceneName: SceneName;
  scene: SceneSpec;
  modelUrl: string;
  runtime: RuntimeMode;
  backend: MeshBackend;
  skin: string | undefined;
  dprOverride: number | null;
  countersOnly: boolean;
  preserveDrawingBuffer: boolean;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Cell extends Rect {
  /** Where this rig's root (its world origin) sits, in stage px. */
  originX: number;
  originY: number;
}

export interface Layout {
  columns: number;
  rows: number;
  /** Stage scale per rig — the scene's one-per-pane scale over the columns. */
  scale: number;
  cells: Cell[];
  /** The rect a rig is clipped to: the pane, or its cell. */
  clipOf(index: number): Rect;
  clipTarget: 'pane' | 'cell';
}

export interface Side {
  /** Runs one frame; returns the ms spent posing (the rest is draw). */
  frame(delta: number): number;
  /** The stats string for this side, given the fps the loop measured. */
  stats(fps: number | null, updateMs: number | null, renderMs: number | null, frames: number): string;
  counters(): SideCounters;
  /** Recomputed on resize. */
  layout(): void;
  /** Largest gap, in CSS px, between the grid's origin for a rig and this side's. */
  originDelta(): number;
  dispose(): void;
}

export interface SideCounters {
  players: number;
  drawnPlayers: number | null;
  meshesDrawn: number | null;
  reused: number;
  drawCalls: number | null;
  triangles: number;
  blits: number | null;
  reallocs: number;
  backingPixels: number;
  contexts: number;
  liveContexts: number | null;
}

/**
 * The stats each side publishes, also on `window.rigPlayBench` so
 * `scripts/bench.mjs` can read them without scraping the DOM.
 */
export interface SideReading {
  fps: number | null;
  poseMs: number | null;
  renderMs: number | null;
  stats: string;
  originDeltaPx: number;
  counters: SideCounters;
}

export interface BenchReading {
  scene: SceneName;
  runtime: RuntimeMode;
  model: string;
  pair: { jsonUrl: string; atlasUrl: string } | null;
  pairedJsonSha256: string | null;
  animation: string;
  skin: string | null;
  count: number;
  backend: MeshBackend;
  devicePixelRatio: number;
  clipTarget: 'pane' | 'cell';
  columns: number;
  rows: number;
  cellScale: number;
  measurement: 'counters' | 'device';
  unavailableReason: string | null;
  preserveDrawingBuffer: boolean;
  pmaAdditiveBatching: false;
  frames: number;
  sides: Record<SideName, SideReading | null>;
  // Existing report fields stay readable by callers of the original page.
  domOriginDeltaPx: number | null;
  canvasOriginDeltaPx: number | null;
  domStats: string;
  canvasStats: string;
  domFps: number | null;
  canvasFps: number | null;
  glContexts: number;
}

export type BenchStage = ModelAssets['stage'];
