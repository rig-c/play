import { frameAt, loadRig, scaledFrame } from '../rigFrames';
import { makeGlRoot, MESH_POSE, MESH_RIG } from './stage';
import { DomRenderer } from '../../src/DomRenderer';
import type { PosedFrame } from '../../src/posedFrame';
import { withTrailing } from './clipping';
import { RigPlayer } from '../../src/index';

/** Mesh-canvas backing sizes and counters read right after one render(). */
export interface BackingSnapshot {
  /** Backing store of each mesh canvas, in root child (draw) order. */
  backing: Array<{ width: number; height: number }>;
  /** CSS size written alongside it, same order. */
  css: Array<{ width: string; height: string }>;
  /** canvasReallocCount / meshCount of the render that produced this. */
  reallocCount: number;
  meshDrawnCount: number;
}

export interface BackingProbeResult {
  meshCanvasCount: number;
  /** Live renderer: ratio 2, then 0.5 written on it, then the same pose again. */
  liveHigh: BackingSnapshot;
  liveShrunk: BackingSnapshot;
  liveShrunkAgain: BackingSnapshot;
  /** Fresh renderer given 0.5 before its first render — the oracle. */
  freshLow: BackingSnapshot;
  /** Other direction: a live 0.5 → 2 switch, against a fresh renderer at 2. */
  liveGrown: BackingSnapshot;
  freshHigh: BackingSnapshot;
  /** Grow-only control: ratio held, every mesh bbox shrunk instead. */
  holdBefore: BackingSnapshot;
  holdAfter: BackingSnapshot;
}

/**
 * Mesh-canvas backing sizing across a pixelRatio change.
 *
 * Not observable from a rendered frame either: the picture stays correct
 * whatever the backing size is (the CSS size mirrors it, so the mapping stays
 * 1:1) — only the allocated pixels differ. The oracle is A/B inside one run:
 * a renderer whose ratio changed on the fly must end up with exactly the
 * backing a renderer freshly given that ratio allocates, canvas by canvas. It
 * is an equality, so it needs no threshold and no platform-dependent number.
 *
 * The pose is the mesh probes' deterministic one (`MESH_RIG`, walk, t = 1.2),
 * and the counters are read right after the render they describe — render()
 * resets them on entry.
 */
export async function backingProbe(): Promise<BackingProbeResult> {
  const assets = await loadRig(MESH_RIG);
  const frame = frameAt(assets, MESH_POSE.animation, MESH_POSE.time);

  const roots: HTMLElement[] = [];
  const renderers: DomRenderer[] = [];

  /** A renderer with its own root element, ratio set before the first render. */
  function open(ratio: number): { renderer: DomRenderer; root: HTMLElement } {
    const root = document.createElement('div');
    root.style.position = 'absolute';
    root.style.left = '0';
    root.style.top = '0';
    document.body.appendChild(root);
    const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
    renderer.pixelRatio = ratio;
    roots.push(root);
    renderers.push(renderer);
    return { renderer, root };
  }

  function snapshot(renderer: DomRenderer, root: HTMLElement): BackingSnapshot {
    const canvases = [...root.querySelectorAll('canvas')];
    return {
      backing: canvases.map((canvas) => ({ width: canvas.width, height: canvas.height })),
      css: canvases.map((canvas) => ({ width: canvas.style.width, height: canvas.style.height })),
      reallocCount: renderer.canvasReallocCount,
      meshDrawnCount: renderer.meshCount,
    };
  }

  // A ratio drop on a live renderer, then the same pose once more (the switch
  // must settle: no second reallocation).
  const live = open(2);
  live.renderer.render(frame);
  const liveHigh = snapshot(live.renderer, live.root);
  live.renderer.pixelRatio = 0.5;
  live.renderer.render(frame);
  const liveShrunk = snapshot(live.renderer, live.root);
  live.renderer.render(frame);
  const liveShrunkAgain = snapshot(live.renderer, live.root);

  // The oracle: a renderer that never saw the high ratio.
  const fresh = open(0.5);
  fresh.renderer.render(frame);
  const freshLow = snapshot(fresh.renderer, fresh.root);

  // The other direction, against its own fresh oracle.
  const grown = open(0.5);
  grown.renderer.render(frame);
  grown.renderer.pixelRatio = 2;
  grown.renderer.render(frame);
  const liveGrown = snapshot(grown.renderer, grown.root);
  const freshTwo = open(2);
  freshTwo.renderer.render(frame);
  const freshHigh = snapshot(freshTwo.renderer, freshTwo.root);

  // Grow-only control: the ratio never moves and every mesh bbox shrinks (the
  // same frame at half scale), so the backing must not follow it down.
  const hold = open(1);
  hold.renderer.render(frame);
  const holdBefore = snapshot(hold.renderer, hold.root);
  hold.renderer.render(scaledFrame(frame, 0.5));
  const holdAfter = snapshot(hold.renderer, hold.root);

  const meshCanvasCount = live.root.querySelectorAll('canvas').length;
  for (const renderer of renderers) renderer.dispose();
  for (const root of roots) root.remove();
  assets.dispose();

  return {
    meshCanvasCount,
    liveHigh,
    liveShrunk,
    liveShrunkAgain,
    freshLow,
    liveGrown,
    freshHigh,
    holdBefore,
    holdAfter,
  };
}

export interface MeshContractSnapshot {
  drawn: number;
  reused: number;
  realloc: number;
  activeBackend: 'canvas2d' | 'webgl';
  backing: Array<[number, number]>;
}

function meshContractSnapshot(renderer: DomRenderer, root: HTMLElement): MeshContractSnapshot {
  return {
    drawn: renderer.meshCount,
    reused: renderer.meshReuseCount,
    realloc: renderer.canvasReallocCount,
    activeBackend: renderer.meshBackendActive,
    backing: Array.from(root.querySelectorAll('canvas'), (canvas) => [canvas.width, canvas.height]),
  };
}

export interface MeshSwitchProbeResult {
  slots: string[];
  initial: MeshContractSnapshot;
  held: MeshContractSnapshot;
  switches: Array<{
    knob: 'meshBackend' | 'triangleExpand';
    value: string | number;
    changed: MeshContractSnapshot;
    held: MeshContractSnapshot[];
    sameCanvases: boolean;
  }>;
}

/** #113/13: a live knob invalidates the held raster once, without replacing its backing. */
export async function meshSwitchProbe(): Promise<MeshSwitchProbeResult> {
  const assets = await loadRig('figure');
  const source = frameAt(assets, 'bare', 0);
  const frame = { order: source.order.filter((slot) => slot.kind === 'mesh') };
  const root = makeGlRoot();
  const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
  renderer.pixelRatio = 1;
  renderer.meshBackend = 'canvas2d';
  try {
    const draw = (): MeshContractSnapshot => {
      renderer.render(frame);
      return meshContractSnapshot(renderer, root);
    };
    const initial = draw();
    const canvases = Array.from(root.querySelectorAll('canvas'));
    const held = draw();
    const switches: MeshSwitchProbeResult['switches'] = [];
    const change = (knob: 'meshBackend' | 'triangleExpand', value: 'canvas2d' | 'webgl' | number): void => {
      if (knob === 'meshBackend') renderer.meshBackend = value as 'canvas2d' | 'webgl';
      else renderer.triangleExpand = value as number;
      const changed = draw();
      const held = [draw(), draw()];
      switches.push({ knob, value, changed, held, sameCanvases: canvases.every((canvas, i) => canvas === root.querySelectorAll('canvas')[i]) });
    };
    change('meshBackend', 'webgl');
    change('triangleExpand', 2);
    change('meshBackend', 'canvas2d');
    change('triangleExpand', 0.5);
    return { slots: frame.order.map((slot) => slot.slot), initial, held, switches };
  } finally {
    renderer.dispose();
    root.remove();
    assets.dispose();
  }
}

export interface MovingMeshClipProbeResult {
  slots: string[];
  sameMeshGeometry: boolean;
  polygonDeltas: number[];
  runs: Array<{
    backend: 'canvas2d' | 'webgl';
    path: 'root' | 'element';
    first: MeshContractSnapshot;
    moved: MeshContractSnapshot;
    held: MeshContractSnapshot;
    clipWrites: [number, number, number];
    pathsBefore: string[];
    pathsAfter: string[];
  }>;
}

/** #113/14: the two authored clip polygons differ by (7,7); neither mesh moves. */
export async function movingMeshClipProbe(): Promise<MovingMeshClipProbeResult> {
  const assets = await loadRig('figure');
  try {
    const meshes = (animation: string): PosedFrame => ({
      order: frameAt(assets, animation, 0).order.filter((slot) => slot.kind === 'mesh'),
    });
    const before = meshes('tilted');
    const after = meshes('tilted_moved');
    const firstClip = before.order[0].clip;
    const nextClip = after.order[0].clip;
    if (!firstClip || !nextClip) throw new Error('figure tilted frames must carry their authored clips');
    const sameMeshGeometry = before.order.every((slot, i) => {
      const next = after.order[i];
      return slot.kind === 'mesh' && next.kind === 'mesh'
        && JSON.stringify(slot.vertices) === JSON.stringify(next.vertices)
        && slot.uvs === next.uvs && slot.triangles === next.triangles;
    });
    const runs: MovingMeshClipProbeResult['runs'] = [];
    for (const backend of ['canvas2d', 'webgl'] as const) {
      for (const path of ['root', 'element'] as const) {
        const root = makeGlRoot();
        const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
        renderer.pixelRatio = 1;
        renderer.meshBackend = backend;
        try {
          // The existing undrawn trailing-slot control closes the root fast path,
          // leaving the same two real mesh slots on the per-element clip path.
          const draw = (frame: PosedFrame): MeshContractSnapshot => {
            renderer.render(path === 'element' ? withTrailing(frame) : frame);
            return meshContractSnapshot(renderer, root);
          };
          const paths = (): string[] => path === 'root'
            ? [root.style.clipPath]
            : Array.from(root.querySelectorAll('canvas'), (canvas) => canvas.style.clipPath);
          const first = draw(before);
          const firstWrites = renderer.clipWriteCount;
          const pathsBefore = paths();
          const moved = draw(after);
          const movedWrites = renderer.clipWriteCount;
          const pathsAfter = paths();
          const held = draw(after);
          runs.push({ backend, path, first, moved, held, clipWrites: [firstWrites, movedWrites, renderer.clipWriteCount], pathsBefore, pathsAfter });
        } finally {
          renderer.dispose();
          root.remove();
        }
      }
    }
    return {
      slots: before.order.map((slot) => slot.slot),
      sameMeshGeometry,
      polygonDeltas: nextClip.polygon.map((v, i) => v - firstClip.polygon[i]),
      runs,
    };
  } finally {
    assets.dispose();
  }
}

export interface HeldMeshTranslateProbeResult {
  runs: Array<{
    backend: 'canvas2d' | 'webgl';
    slots: string[];
    first: MeshContractSnapshot;
    moved: MeshContractSnapshot;
    held: MeshContractSnapshot;
    time: [number, number];
    vertexDeltas: number[];
    cssDelta: [number, number];
    screenDelta: [number, number];
    screenSizeUnchanged: boolean;
    sameCanvas: boolean;
    changedRasterChannels: number;
    centreAlpha: number;
  }>;
}

/** #113/18, #130: move duo's held sheet through the core adjust hook. */
export async function heldMeshTranslateProbe(options: { startX?: number; moveX?: number; moveY?: number } = {}): Promise<HeldMeshTranslateProbeResult> {
  const assets = await loadRig('duo');
  const runs: HeldMeshTranslateProbeResult['runs'] = [];
  const startX = options.startX ?? 90;
  const moveX = options.moveX ?? 7;
  const moveY = options.moveY ?? 5;
  try {
    for (const backend of ['canvas2d', 'webgl'] as const) {
      const root = makeGlRoot();
      // #130 restores the original x=90 regression: 26→33 crosses a
      // Float32 exponent boundary and one measured delta is 7 + 2^-19.
      // It must reuse, as must the x=200 exact-translation control.
      const player = new RigPlayer(root, assets, {
        meshBackend: backend,
        adjust: (bones) => { bones.bone('sheet').x = startX; },
      });
      const renderer = player.renderer as DomRenderer;
      renderer.pixelRatio = 1;
      try {
        player.play('shift', { loop: false });
        player.pause();
        player.draw();
        const first = meshContractSnapshot(renderer, root);
        const canvas = root.querySelector('canvas');
        if (!canvas) throw new Error('duo sheet canvas missing');
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('duo sheet has no 2d blit context');
        const original = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        // Computed matrix() serialization rounds large coordinates to a few
        // significant digits; the inline translate retains the exact pixels.
        const beforeMatrix = new DOMMatrix(canvas.style.transform);
        const beforeBox = canvas.getBoundingClientRect();
        const timeBefore = player.time;
        const beforeMesh = player.posedFrame(['sheet']).order[0];
        if (beforeMesh.kind !== 'mesh') throw new Error('duo sheet is not a mesh');
        // Defaults are the authored setup (90,100) moved (+7,+5).
        player.adjust = (bones) => {
          bones.bone('sheet').x = startX + moveX;
          bones.bone('sheet').y += moveY;
        };
        const afterMesh = player.posedFrame(['sheet']).order[0];
        if (afterMesh.kind !== 'mesh') throw new Error('duo sheet is not a mesh after adjust');
        player.draw();
        const moved = meshContractSnapshot(renderer, root);
        const movedMatrix = new DOMMatrix(canvas.style.transform);
        const movedBox = canvas.getBoundingClientRect();
        const raster = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let changedRasterChannels = 0;
        for (let i = 0; i < original.length; i++) if (original[i] !== raster[i]) changedRasterChannels++;
        // The centre of the sheet is opaque ramp art, strictly inside both triangles.
        const centreAlpha = ctx.getImageData(65, 25, 1, 1).data[3];
        player.draw();
        runs.push({
          backend,
          slots: player.posedFrame(['sheet']).order.map((slot) => slot.slot),
          first,
          moved,
          held: meshContractSnapshot(renderer, root),
          time: [timeBefore, player.time],
          // The renderer reads every posed vertex through Float32 scratch;
          // the core's unrotated b=cos(90°) leaves a sub-ulp world offset.
          vertexDeltas: afterMesh.vertices.map((v, i) => Math.fround(v) - Math.fround(beforeMesh.vertices[i])),
          cssDelta: [movedMatrix.e - beforeMatrix.e, movedMatrix.f - beforeMatrix.f],
          screenDelta: [movedBox.x - beforeBox.x, movedBox.y - beforeBox.y],
          screenSizeUnchanged: movedBox.width === beforeBox.width && movedBox.height === beforeBox.height,
          sameCanvas: canvas === root.querySelector('canvas'),
          changedRasterChannels,
          centreAlpha,
        });
      } finally {
        player.dispose();
        root.remove();
      }
    }
    return { runs };
  } finally {
    assets.dispose();
  }
}

export interface MeshRoundingDeformProbeResult {
  runs: Array<{
    backend: 'canvas2d' | 'webgl';
    anchor: MeshContractSnapshot[];
    stationary: MeshContractSnapshot[];
    orthogonal: MeshContractSnapshot[];
    integerDeform: MeshContractSnapshot[];
    integerDeformWidths: number[];
    fractionalDeform: MeshContractSnapshot[];
    fractionalDeformWidths: number[];
    halfPixelTie: MeshContractSnapshot[];
    halfPixelTieWidths: number[];
    shapeChanges: number[][];
  }>;
}

/** Real core bone scales hold the left edge and deform only the sheet's right edge. */
export async function meshRoundingDeformProbe(): Promise<MeshRoundingDeformProbeResult> {
  const assets = await loadRig('duo');
  const runs: MeshRoundingDeformProbeResult['runs'] = [];
  try {
    for (const backend of ['canvas2d', 'webgl'] as const) {
      const sequence = (states: Array<{ x: number; y: number; stretch: number }>): { snapshots: MeshContractSnapshot[]; changes: number[][]; widths: number[] } => {
        const root = makeGlRoot();
        const player = new RigPlayer(root, assets, { meshBackend: backend });
        const renderer = player.renderer as DomRenderer;
        renderer.pixelRatio = 1;
        const snapshots: MeshContractSnapshot[] = [];
        const changes: number[][] = [];
        const widths: number[] = [];
        let firstVertices: readonly number[] | null = null;
        try {
          player.play('shift', { loop: false });
          player.pause();
          for (const state of states) {
            player.adjust = (bones) => {
              const sheet = bones.bone('sheet');
              // Authored left/right vertices are ±64: translating by 64s
              // cancels the left edge's -64s and moves the right edge by 128s.
              sheet.x = state.x + 64 * state.stretch;
              sheet.y = state.y;
              sheet.scaleX = 1 + state.stretch;
            };
            const mesh = player.posedFrame(['sheet']).order[0];
            if (mesh.kind !== 'mesh') throw new Error('duo sheet is not a mesh');
            if (!firstVertices) firstVertices = [...mesh.vertices];
            changes.push(mesh.vertices.map((v, i) => v - firstVertices![i]));
            widths.push(Math.fround(mesh.vertices[2]) - Math.fround(mesh.vertices[0]));
            player.draw();
            snapshots.push(meshContractSnapshot(renderer, root));
          }
          return { snapshots, changes, widths };
        } finally {
          player.dispose();
          root.remove();
        }
      };
      // Moving farther from zero enlarges the Float32 quantum. Returning
      // with accumulated right-edge stretch must compare with the original
      // raster's geometry, not the intervening frame that was reused.
      const anchor = sequence([
        { x: -90, y: 100, stretch: 0 },
        { x: -200, y: 100, stretch: 1e-8 },
        { x: -97, y: 105, stretch: 2e-8 },
        { x: -97, y: 105, stretch: 2e-8 },
      ]);
      // A stationary axis stays exact, even below its half-ULP allowance:
      // these stretches produce a one-ULP change at the x≈-26 corner.
      const stationary = sequence([
        { x: -90, y: 100, stretch: 0 },
        { x: -90, y: 100, stretch: 1e-8 },
      ]);
      const orthogonal = sequence([
        { x: -90, y: 100, stretch: 0 },
        { x: -90, y: 105, stretch: 1e-8 },
      ]);
      // Above 2^24, old half-ULP is a whole pixel. Returning to a small
      // coordinate with a +1px right-edge deformation must still rasterize:
      // the shared integer translation cannot absorb a different integer
      // displacement of one vertex (#130 independent review).
      const integerDeform = sequence([
        { x: 2 ** 24 + 64, y: 100, stretch: 0 },
        { x: 164, y: 100, stretch: 1 / 128 },
      ]);
      // Strictly less than half a pixel alone is insufficient: the current
      // small coordinate must refuse this newly representable quarter pixel.
      const fractionalDeform = sequence([
        { x: 2 ** 24 + 64, y: 100, stretch: 0 },
        { x: 164, y: 100, stretch: 1 / 512 },
      ]);
      // At 2^23 the half-ULP is 0.5: a shape exactly half a pixel from
      // the old raster has no unique nearest-integer offset and must redraw.
      const halfPixelTie = sequence([
        { x: 200, y: 0, stretch: 1 / 256 },
        { x: 2 ** 23 + 64, y: 0, stretch: 1 / 256 },
      ]);
      runs.push({ backend, anchor: anchor.snapshots, stationary: stationary.snapshots, orthogonal: orthogonal.snapshots,
        integerDeform: integerDeform.snapshots, integerDeformWidths: integerDeform.widths,
        fractionalDeform: fractionalDeform.snapshots, fractionalDeformWidths: fractionalDeform.widths,
        halfPixelTie: halfPixelTie.snapshots, halfPixelTieWidths: halfPixelTie.widths, shapeChanges: anchor.changes });
    }
    return { runs };
  } finally {
    assets.dispose();
  }
}

export interface ScaledStageSnapshot {
  /** Backing store of each mesh canvas, in root child (draw) order. */
  backing: Array<{ width: number; height: number }>;
  /** Σ width × height read back from the DOM. */
  domBackingPixels: number;
  /** What renderer.meshBackingPixels reported at the same moment. */
  reportedBackingPixels: number;
  reallocCount: number;
  meshDrawnCount: number;
  pixelRatio: number;
}

/** What one syncPixelRatio() call did to the root's children. */
export interface SyncResidue {
  childCountBefore: number;
  childCountAfter: number;
  /** Slot element tags in root child order, before and after. */
  tagsBefore: string[];
  tagsAfter: string[];
  /** Element-by-element identity (===), in order — a left-behind probe breaks it. */
  sameElements: boolean;
}

/** A syncPixelRatio() call that must change nothing, plus the render after it. */
export interface HeldRatioCase {
  ratioBefore: number;
  returned: number;
  ratioAfter: number;
  /** The harness's own 100 px probe of that root, in CSS px (0 = not laid out). */
  measuredPx: number;
  after: ScaledStageSnapshot;
}

export interface ScaledStageProbeResult {
  devicePixelRatio: number;
  zoom: number;
  meshCanvasCount: number;
  /** The harness's own probe of the scaled root: 100 px × zoom. */
  scaledMeasuredPx: number;
  /** Default ratio under the scaled wrapper — the oversampling state. */
  scaledDefault: ScaledStageSnapshot;
  syncedRatio: number;
  syncedRatioAgain: number;
  /** Right after the sync, before the render that acts on it. */
  afterSync: ScaledStageSnapshot;
  /** The render after the sync, and the render after the second sync. */
  scaledSynced: ScaledStageSnapshot;
  scaledSyncedAgain: ScaledStageSnapshot;
  /** Oracle: a fresh renderer given the synced ratio before its first render. */
  freshScaled: ScaledStageSnapshot;
  residue: SyncResidue;
  /** display:none wrapper: nothing to measure, so nothing may move. */
  hidden: HeldRatioCase;
  /** Negative control: an unscaled root must come back to devicePixelRatio. */
  unscaled: HeldRatioCase;
  /** A ratio a hair off the measured one — inside the deadband, so it holds. */
  deadband: HeldRatioCase;
}

/**
 * syncPixelRatio() against a CSS-scaled stage.
 *
 * Invisible in a rendered frame, like the backing probe above and for the same
 * reason: the picture is correct at any ratio — only the allocated pixels
 * differ. So the oracle is A/B inside one run again. A renderer that synced its
 * ratio under a `scale(z)` wrapper must hold exactly the backing a renderer
 * freshly given that ratio allocates, canvas by canvas; an equality, no
 * threshold, nothing platform-dependent. The residue and the not-laid-out and
 * unscaled controls are what stop that equality from passing vacuously.
 *
 * Pose: the mesh probes' deterministic one (`MESH_RIG`, walk, t = 1.2).
 */
export async function scaledStageProbe(): Promise<ScaledStageProbeResult> {
  const assets = await loadRig(MESH_RIG);
  const frame = frameAt(assets, MESH_POSE.animation, MESH_POSE.time);

  const ZOOM = 0.25;
  const PROBE_PX = 100;
  const wrappers: HTMLElement[] = [];
  const renderers: DomRenderer[] = [];

  /**
   * A renderer on its own root, inside a wrapper carrying the CSS transform —
   * the shape a pan/zoom stage has: the renderer is handed the inner element
   * and never sees the scale.
   */
  function open(transform: string, display = ''): { renderer: DomRenderer; root: HTMLElement } {
    const wrapper = document.createElement('div');
    wrapper.style.position = 'absolute';
    wrapper.style.left = '0';
    wrapper.style.top = '0';
    wrapper.style.transformOrigin = '0 0';
    wrapper.style.transform = transform;
    wrapper.style.display = display;
    const root = document.createElement('div');
    root.style.position = 'absolute';
    root.style.left = '0';
    root.style.top = '0';
    wrapper.appendChild(root);
    document.body.appendChild(wrapper);
    const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
    wrappers.push(wrapper);
    renderers.push(renderer);
    return { renderer, root };
  }

  /**
   * The harness's own copy of the measurement, independent of the renderer's:
   * it says what the root's on-screen scale really is, which is what keeps the
   * scaled and not-laid-out cases from passing for the wrong reason.
   */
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

  function snapshot(renderer: DomRenderer, root: HTMLElement): ScaledStageSnapshot {
    const canvases = [...root.querySelectorAll('canvas')];
    const backing = canvases.map((canvas) => ({ width: canvas.width, height: canvas.height }));
    return {
      backing,
      domBackingPixels: backing.reduce((sum, size) => sum + size.width * size.height, 0),
      reportedBackingPixels: renderer.meshBackingPixels,
      reallocCount: renderer.canvasReallocCount,
      meshDrawnCount: renderer.meshCount,
      pixelRatio: renderer.pixelRatio,
    };
  }

  /** Sync a ratio that must not move, then render once more. */
  function held(renderer: DomRenderer, root: HTMLElement): HeldRatioCase {
    const ratioBefore = renderer.pixelRatio;
    const measuredPx = measurePx(root);
    const returned = renderer.syncPixelRatio();
    const ratioAfter = renderer.pixelRatio;
    renderer.render(frame);
    return { ratioBefore, returned, ratioAfter, measuredPx, after: snapshot(renderer, root) };
  }

  // The stage: a renderer that knows nothing about the wrapper's scale, so its
  // first frame rasters at devicePixelRatio and oversamples by 1/ZOOM.
  const live = open(`scale(${ZOOM})`);
  live.renderer.render(frame);
  const scaledDefault = snapshot(live.renderer, live.root);
  const scaledMeasuredPx = measurePx(live.root);

  // Residue: the slot elements must be the same elements, in the same order,
  // on both sides of the call.
  const before = [...live.root.children];
  const syncedRatio = live.renderer.syncPixelRatio();
  const after = [...live.root.children];
  const residue: SyncResidue = {
    childCountBefore: before.length,
    childCountAfter: after.length,
    tagsBefore: before.map((el) => el.tagName.toLowerCase()),
    tagsAfter: after.map((el) => el.tagName.toLowerCase()),
    sameElements:
      before.length === after.length && before.every((el, index) => el === after[index]),
  };
  const afterSync = snapshot(live.renderer, live.root);

  live.renderer.render(frame);
  const scaledSynced = snapshot(live.renderer, live.root);
  const syncedRatioAgain = live.renderer.syncPixelRatio();
  live.renderer.render(frame);
  const scaledSyncedAgain = snapshot(live.renderer, live.root);

  // The oracle: same scale, same pose, that ratio from the start.
  const fresh = open(`scale(${ZOOM})`);
  fresh.renderer.pixelRatio = syncedRatio;
  fresh.renderer.render(frame);
  const freshScaled = snapshot(fresh.renderer, fresh.root);

  // Not laid out: the marker ratio is one nothing could measure, so a sync that
  // "measured" anything at all would overwrite it.
  const hiddenStage = open(`scale(${ZOOM})`, 'none');
  hiddenStage.renderer.pixelRatio = 3;
  hiddenStage.renderer.render(frame);
  const hidden = held(hiddenStage.renderer, hiddenStage.root);

  // Negative control: no transform above the root at all.
  const plain = open('');
  plain.renderer.render(frame);
  const unscaled = held(plain.renderer, plain.root);

  // Deadband: 0.04% off the measured ratio — a real difference, too small to
  // be worth recreating every GPU surface for.
  const near = open(`scale(${ZOOM})`);
  near.renderer.pixelRatio = syncedRatio * 1.0004;
  near.renderer.render(frame);
  const deadband = held(near.renderer, near.root);

  const meshCanvasCount = live.root.querySelectorAll('canvas').length;
  for (const renderer of renderers) renderer.dispose();
  for (const wrapper of wrappers) wrapper.remove();
  assets.dispose();

  return {
    devicePixelRatio: window.devicePixelRatio,
    zoom: ZOOM,
    meshCanvasCount,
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
