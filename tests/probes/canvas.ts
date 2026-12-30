import type { SyncResidue } from './mesh';
import { getMeshGlBlitter, glContextCount } from '../../src/MeshGlBlitter';
import { liveGlTextures, makeGlRoot, MESH_POSE, MESH_RIG } from './stage';
import { loadModel, RigPlayer } from '../../src/index';
import { CanvasRenderer } from '../../src/CanvasRenderer';
import { frameAt, loadRig } from '../rigFrames';

/** One canvas-mode renderer's backing store and counters. */
export interface CanvasStageSnapshot {
  width: number;
  height: number;
  pixelRatio: number;
  reallocCount: number;
}

export interface CanvasScaledStageProbeResult {
  devicePixelRatio: number;
  zoom: number;
  /** The harness's own 100 px probe of the scaled root. */
  scaledMeasuredPx: number;
  scaledDefault: CanvasStageSnapshot;
  syncedRatio: number;
  syncedRatioAgain: number;
  /** Right after the sync, before the render that acts on it: the backing is untouched. */
  afterSync: CanvasStageSnapshot;
  scaledSynced: CanvasStageSnapshot;
  scaledSyncedAgain: CanvasStageSnapshot;
  /** Oracle: a fresh canvas renderer given the synced ratio before its first render. */
  freshScaled: CanvasStageSnapshot;
  residue: SyncResidue;
  hidden: { ratioBefore: number; returned: number; ratioAfter: number; measuredPx: number; after: CanvasStageSnapshot };
  unscaled: { ratioBefore: number; returned: number; ratioAfter: number; measuredPx: number; after: CanvasStageSnapshot };
  deadband: { ratioBefore: number; returned: number; ratioAfter: number; measuredPx: number; after: CanvasStageSnapshot };
}

export interface CanvasModeProbeResult {
  webglAvailable: boolean;
  /** WebGL contexts the package had created before and after drawing `count` canvas-mode players. */
  contextsBefore: number;
  contextsAfter: number;
  /** Players whose canvas renderer drew through the shared context. */
  webglPlayers: number;
  /** Players whose visible canvas holds any non-transparent pixel. */
  drawingPlayers: number;
  /** Elements in each root: one canvas in the canvas mode. */
  elementsPerRoot: number[];
  blits: number;
  /** The second draw of a held pose: every player reuses its frame. */
  reusedOnSecondDraw: number;
  /** Live page textures while drawing and after every player is disposed. */
  texturesWhileDrawing: number;
  texturesAfterDispose: number;
  baselineTextures: number;
  /** One player swapped dom → canvas → dom in place: element kinds after each step. */
  swap: Array<{ mode: string; canvases: number; images: number; renderer: string }>;
}

/**
 * The canvas render mode at the context cap: `count` players on one page, each
 * a `RigPlayer` in `mode: 'canvas'`, drawn once and then once more on a held
 * pose. Every one must draw through the package's single shared context —
 * `glContextCount()` is the accounting — and hand its page textures back.
 */
export async function canvasModeProbe(count: number): Promise<CanvasModeProbeResult> {
  const blitter = getMeshGlBlitter();
  const baselineTextures = liveGlTextures();
  const contextsBefore = glContextCount();
  const assets = await loadModel({ modelUrl: '/rigs/walk-packed/skeleton.model.json' });
  const players: RigPlayer[] = [];
  const roots: HTMLElement[] = [];
  for (let i = 0; i < count; i++) {
    const root = makeGlRoot();
    root.style.left = `${100 + (i % 10) * 60}px`;
    root.style.top = `${200 + Math.floor(i / 10) * 200}px`;
    root.style.transform = 'scale(0.25)';
    root.style.transformOrigin = '0 0';
    const player = new RigPlayer(root, assets, { mode: 'canvas' });
    player.renderer.pixelRatio = 0.25;
    player.play(assets.animations[0].name);
    player.seek(0.3 + i * 0.01);
    player.draw();
    players.push(player);
    roots.push(root);
  }
  let webglPlayers = 0;
  let drawingPlayers = 0;
  let blits = 0;
  for (const player of players) {
    const r = player.renderer as CanvasRenderer;
    if (r.backendActive === 'webgl') webglPlayers++;
    blits += r.blits;
    const ctx = r.canvas.getContext('2d');
    if (ctx && r.canvas.width > 0 && r.canvas.height > 0) {
      const { data } = ctx.getImageData(0, 0, r.canvas.width, r.canvas.height);
      for (let k = 3; k < data.length; k += 4) {
        if (data[k] !== 0) {
          drawingPlayers++;
          break;
        }
      }
    }
  }
  let reusedOnSecondDraw = 0;
  for (const player of players) {
    player.draw();
    reusedOnSecondDraw += (player.renderer as CanvasRenderer).framesReused;
  }
  const contextsAfter = glContextCount();
  const elementsPerRoot = roots.map((root) => root.children.length);
  const texturesWhileDrawing = liveGlTextures();

  // The swap: one player, its renderer replaced twice over the same root.
  const swap: CanvasModeProbeResult['swap'] = [];
  const first = players[0];
  const read = (): void => {
    swap.push({
      mode: first.mode,
      canvases: roots[0].querySelectorAll('canvas').length,
      images: roots[0].querySelectorAll('img').length,
      renderer: first.renderer instanceof CanvasRenderer ? 'CanvasRenderer' : 'DomRenderer',
    });
  };
  first.mode = 'dom';
  read();
  first.mode = 'canvas';
  read();

  for (const player of players) player.dispose();
  for (const root of roots) root.remove();
  assets.dispose();
  return {
    webglAvailable: blitter !== null,
    contextsBefore,
    contextsAfter,
    webglPlayers,
    drawingPlayers,
    elementsPerRoot,
    blits,
    reusedOnSecondDraw,
    texturesWhileDrawing,
    texturesAfterDispose: liveGlTextures(),
    baselineTextures,
    swap,
  };
}

/**
 * `CanvasRenderer.syncPixelRatio()` against a CSS-scaled stage — the DOM
 * tier's probe above, on the one-canvas mode: the renderer that synced under
 * a `scale(z)` wrapper must hold exactly the backing store a renderer freshly
 * given that ratio allocates, with the same residue and the same three
 * controls (not laid out, unscaled, inside the deadband).
 */
export async function canvasScaledStageProbe(): Promise<CanvasScaledStageProbeResult> {
  const assets = await loadRig(MESH_RIG);
  const frame = frameAt(assets, MESH_POSE.animation, MESH_POSE.time);
  const ZOOM = 0.25;
  const PROBE_PX = 100;
  const wrappers: HTMLElement[] = [];
  const renderers: CanvasRenderer[] = [];

  function open(transform: string, display = ''): { renderer: CanvasRenderer; root: HTMLElement } {
    const wrapper = document.createElement('div');
    wrapper.style.position = 'absolute';
    wrapper.style.left = '0';
    wrapper.style.top = '0';
    wrapper.style.transformOrigin = '0 0';
    if (transform) wrapper.style.transform = transform;
    if (display) wrapper.style.display = display;
    const root = document.createElement('div');
    root.style.position = 'relative';
    wrapper.appendChild(root);
    document.body.appendChild(wrapper);
    wrappers.push(wrapper);
    const renderer = new CanvasRenderer(root, assets.pageImages);
    renderers.push(renderer);
    return { renderer, root };
  }
  function measurePx(root: HTMLElement): number {
    const box = document.createElement('div');
    box.style.position = 'absolute';
    box.style.left = '0';
    box.style.top = '0';
    box.style.width = `${PROBE_PX}px`;
    box.style.height = `${PROBE_PX}px`;
    box.style.visibility = 'hidden';
    root.appendChild(box);
    const rect = box.getBoundingClientRect();
    box.remove();
    return Math.max(rect.width, rect.height);
  }
  function snapshot(renderer: CanvasRenderer, root: HTMLElement): CanvasStageSnapshot {
    const canvas = root.querySelector('canvas');
    return {
      width: canvas?.width ?? -1,
      height: canvas?.height ?? -1,
      pixelRatio: renderer.pixelRatio,
      reallocCount: renderer.canvasReallocCount,
    };
  }
  function held(renderer: CanvasRenderer, root: HTMLElement) {
    const ratioBefore = renderer.pixelRatio;
    const measuredPx = measurePx(root);
    const returned = renderer.syncPixelRatio();
    const ratioAfter = renderer.pixelRatio;
    renderer.render(frame);
    return { ratioBefore, returned, ratioAfter, measuredPx, after: snapshot(renderer, root) };
  }

  const live = open(`scale(${ZOOM})`);
  live.renderer.render(frame);
  const scaledDefault = snapshot(live.renderer, live.root);
  const scaledMeasuredPx = measurePx(live.root);
  const before = [...live.root.children];
  const syncedRatio = live.renderer.syncPixelRatio();
  const after = [...live.root.children];
  const residue: SyncResidue = {
    childCountBefore: before.length,
    childCountAfter: after.length,
    tagsBefore: before.map((el) => el.tagName.toLowerCase()),
    tagsAfter: after.map((el) => el.tagName.toLowerCase()),
    sameElements: before.length === after.length && before.every((el, index) => el === after[index]),
  };
  const afterSync = snapshot(live.renderer, live.root);
  live.renderer.render(frame);
  const scaledSynced = snapshot(live.renderer, live.root);
  const syncedRatioAgain = live.renderer.syncPixelRatio();
  live.renderer.render(frame);
  const scaledSyncedAgain = snapshot(live.renderer, live.root);

  const fresh = open(`scale(${ZOOM})`);
  fresh.renderer.pixelRatio = syncedRatio;
  fresh.renderer.render(frame);
  const freshScaled = snapshot(fresh.renderer, fresh.root);

  const hiddenStage = open(`scale(${ZOOM})`, 'none');
  hiddenStage.renderer.pixelRatio = 3;
  hiddenStage.renderer.render(frame);
  const hidden = held(hiddenStage.renderer, hiddenStage.root);

  const plain = open('');
  plain.renderer.render(frame);
  const unscaled = held(plain.renderer, plain.root);

  const near = open(`scale(${ZOOM})`);
  near.renderer.pixelRatio = syncedRatio * 1.0004;
  near.renderer.render(frame);
  const deadband = held(near.renderer, near.root);

  for (const renderer of renderers) renderer.dispose();
  for (const wrapper of wrappers) wrapper.remove();
  assets.dispose();
  return {
    devicePixelRatio: window.devicePixelRatio,
    zoom: ZOOM,
    scaledMeasuredPx,
    scaledDefault,
    syncedRatio,
    syncedRatioAgain,
    afterSync,
    scaledSynced,
    scaledSyncedAgain,
    freshScaled,
    residue,
    hidden,
    unscaled,
    deadband,
  };
}
