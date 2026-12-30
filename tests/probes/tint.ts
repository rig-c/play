import { frameAt, loadRig } from '../rigFrames';
import type { ReadDocument } from '../../src/loadModel';
import { openTracks, type RawPose, underNoSkin } from '@rig-c/core/core';
import { frameOf, frameSource, type PosedFrame } from '../../src/posedFrame';
import { type ModelAssets, RigPlayer } from '../../src/index';
import { makeGlRoot } from './stage';
import { CanvasRenderer } from '../../src/CanvasRenderer';
import { getMeshGlBlitter } from '../../src/MeshGlBlitter';

export interface DarkTintProbeResult {
  webglAvailable: boolean;
  /** Per time: the frame's dark colour on each slot, and the GL raster held to c·light + (1 − c)·dark. */
  times: Array<{
    time: number;
    swatchDark: number[] | null;
    sheetDark: number[] | null;
    /** Interior pixels compared, per slot, and the worst channel error in 8-bit levels. */
    swatchPixels: number;
    sheetPixels: number;
    swatchMaxError: number;
    sheetMaxError: number;
    /** How far the GL raster sits above the alpha-only fallback, at the ramp's dark end — the dark half's own signature. */
    swatchLift: number[];
    sheetLift: number[];
  }>;
  /** Pixels that differ by more than 8 levels between the GL rasters at t = 0 and t = 1. */
  glChangedBetweenTimes: number;
  /** The same count for the canvas2d fallback, which draws alpha only. */
  fallbackChangedBetweenTimes: number;
}

export interface AlphaAdditiveProbeResult {
  /** A base, a layer at alpha 0.6, re-weighted to 0.85, and an additive layer, against the probe's own `openTracks` driven by the same calls at the same step boundaries. */
  checkpoints: number;
  boneMismatches: string[];
  frameMismatches: number;
  /** The weighted layer's pose lies between the base alone and the layer at full weight; the additive one differs from the replacing one. */
  alphaBetween: boolean;
  additiveDiffers: boolean;
  /** `entry(1)` reports the weight and the flag. */
  entryAfterSet: unknown;
  entryAfterSetAlpha: unknown;
  entryAdditive: unknown;
  /** A layer at alpha 0 still fires its event, with its track. */
  hitTracksAtAlphaZero: number[];
  /** rig-c's refusals, in its words. */
  alphaOutOfRangeError: string;
  setAlphaEmptyError: string;
  /** setAlpha on a single-track player composes: the player moves onto the tracks. */
  setAlphaComposes: boolean;
}

/**
 * `alpha` and `additive` (#93, second part), rig-c 2.39.0's entry weight and
 * additive blending through the player: held to the probe's own `openTracks`
 * driven by the same calls at the same step boundaries — rig-c holds those to
 * the Spine runtime at tolerance 0 (CO52); this holds the player to rig-c.
 */
export async function alphaAdditiveProbe(): Promise<AlphaAdditiveProbeResult> {
  const assets = await loadRig('figure');
  const read = assets.document as ReadDocument;
  const view = underNoSkin(read.doc);
  const source = frameSource(view, read.parsed);
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const dt = 1 / 60;
  const geometry = (frame: PosedFrame) => JSON.stringify(frame.order.map((s) => [s.slot, s.kind === 'region' ? s.corners : s.vertices]));
  const hipX = (frame: PosedFrame) => {
    const slot = frame.order.find((s) => s.slot === 'badge');
    return slot && slot.kind === 'region' ? slot.corners[0] : NaN;
  };

  const player = new RigPlayer(root, assets, { tracks: true });
  const own = openTracks(view, { reset: 'animation' });
  let ownPose: RawPose;
  const boneMismatches: string[] = [];
  let frameMismatches = 0;
  let checkpoints = 0;
  const check = (label: string) => {
    checkpoints++;
    for (const bone of ownPose.bones) {
      const r = player.bone(bone.name);
      for (const [f, got, want] of [['x', r.x, bone.worldX], ['y', r.y, bone.worldY], ['a', r.a, bone.a], ['b', r.b, bone.b], ['c', r.c, bone.c], ['d', r.d, bone.d]] as Array<[string, number, number]>) {
        if (!Object.is(got, want)) boneMismatches.push(`${label} ${bone.name}.${f}`);
      }
    }
    if (geometry(player.posedFrame()) !== geometry(frameOf(source, ownPose, player.color))) frameMismatches++;
  };
  const stepBoth = (n: number) => {
    for (let i = 0; i < n; i++) {
      player.advance(dt);
      ownPose = own.step(dt);
    }
  };

  player.play('walk');
  own.setAnimation(0, 'walk', { loop: true, mixDuration: 0 });
  ownPose = own.start();
  stepBoth(12);
  check('base');

  // A replacing layer at full weight, then the same at 0.6, to bracket.
  const full = openTracks(view, { reset: 'animation' });
  full.setAnimation(0, 'walk', { loop: true, mixDuration: 0 });
  full.start();
  for (let i = 0; i < 12; i++) full.step(dt);
  full.setAnimation(1, 'nudge', { loop: true, mixDuration: 0 });
  for (let i = 0; i < 18; i++) full.step(dt);
  const fullPose = full.step(0);

  player.play('nudge', { track: 1, loop: true, alpha: 0.6 });
  own.setAnimation(1, 'nudge', { loop: true, mixDuration: 0, alpha: 0.6 });
  ownPose = own.step(0);
  check('alpha-0.6-set');
  const entryAfterSet = player.entry(1);
  stepBoth(18);
  check('alpha-0.6');
  const base = frameAt(assets, 'walk', player.time);
  const weighted = player.posedFrame();
  const fullFrame = frameOf(source, fullPose, player.color);
  const [b, w, f] = [hipX(base), hipX(weighted), hipX(fullFrame)];
  const alphaBetween = Number.isFinite(b) && Number.isFinite(w) && Number.isFinite(f) && b !== f && Math.min(b, f) <= w && w <= Math.max(b, f);

  player.setAlpha(1, 0.85);
  own.setAlpha(1, 0.85);
  ownPose = own.step(0);
  check('alpha-0.85-set');
  const entryAfterSetAlpha = player.entry(1);
  stepBoth(12);
  check('alpha-0.85');

  const replacingFrame = geometry(player.posedFrame());
  player.play('nudge', { track: 2, loop: true, additive: true });
  own.setAnimation(2, 'nudge', { loop: true, mixDuration: 0, additive: true });
  ownPose = own.step(0);
  check('additive-set');
  const entryAdditive = player.entry(2);
  stepBoth(12);
  check('additive');
  const additiveDiffers = geometry(player.posedFrame()) !== replacingFrame;

  let alphaOutOfRangeError = '';
  try {
    player.play('nudge', { track: 3, alpha: 1.5 });
  } catch (error) {
    alphaOutOfRangeError = error instanceof Error ? error.message : String(error);
  }
  player.dispose();

  // An event at alpha 0: nudge keys `hit` at 0.5 s.
  const z = new RigPlayer(root, assets, { tracks: true });
  const hitTracksAtAlphaZero: number[] = [];
  z.on('event', (e) => { if (e.name === 'hit' && e.track !== undefined) hitTracksAtAlphaZero.push(e.track); });
  z.play('walk');
  z.play('nudge', { track: 1, loop: false, alpha: 0 });
  for (let i = 0; i < 40; i++) z.advance(dt);
  let setAlphaEmptyError = '';
  try {
    z.setAlpha(5, 0.5);
  } catch (error) {
    setAlphaEmptyError = error instanceof Error ? error.message : String(error);
  }
  z.dispose();

  const s1 = new RigPlayer(root, assets);
  s1.play('walk');
  s1.advance(dt);
  s1.setAlpha(0, 0.5);
  const setAlphaComposes = s1.composed && (s1.entry(0)?.alpha ?? 0) === 0.5;
  s1.dispose();
  assets.dispose();

  return {
    checkpoints,
    boneMismatches,
    frameMismatches,
    alphaBetween,
    additiveDiffers,
    entryAfterSet,
    entryAfterSetAlpha,
    entryAdditive,
    hitTracksAtAlphaZero,
    alphaOutOfRangeError,
    setAlphaEmptyError,
    setAlphaComposes,
  };
}

/**
 * Two-colour (dark) tint in the canvas mode (#106). The `duo` test rig keys
 * only the dark half of each slot's tint, so its oracle is the formula and
 * the canvas mode's own alpha-only fallback: on an opaque grey ramp with a
 * white light half, the GL raster must read `c + (1 − c)·dark`, where `c` is
 * what the fallback draws at the same pixel. The fallback must not change
 * when only the dark colour does.
 */
export async function darkTintProbe(): Promise<DarkTintProbeResult> {
  const assets = await loadRig('duo');
  const root = makeGlRoot();
  const player = new RigPlayer(root, assets, { mode: 'canvas' });
  const renderer = player.renderer as CanvasRenderer;
  renderer.pixelRatio = 1;
  player.play('shift', { loop: false });
  const read = (backend: 'webgl' | 'canvas2d'): Uint8ClampedArray => {
    renderer.backend = backend;
    player.draw();
    const ctx = renderer.canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    return ctx.getImageData(0, 0, renderer.canvas.width, renderer.canvas.height).data;
  };
  const w = () => renderer.canvas.width;
  const h = () => renderer.canvas.height;
  const darkOf = (frame: PosedFrame, name: string): number[] | null => {
    const slot = frame.order.find((x) => x.slot === name);
    return slot?.dark ? [...slot.dark] : null;
  };

  const times: DarkTintProbeResult['times'] = [];
  const gl: Uint8ClampedArray[] = [];
  const fb: Uint8ClampedArray[] = [];
  for (const time of [0, 0.5, 1]) {
    player.seek(time);
    const frame = player.posedFrame();
    const g = read('webgl');
    const f = read('canvas2d');
    gl.push(g);
    fb.push(f);
    const width = w(), height = h();
    const darks: Record<string, number[] | null> = { swatch: darkOf(frame, 'swatch'), sheet: darkOf(frame, 'sheet') };
    const stats: Record<string, { pixels: number; maxError: number; lift: number[]; liftAt: number }> = {
      swatch: { pixels: 0, maxError: 0, lift: [0, 0, 0], liftAt: Infinity },
      sheet: { pixels: 0, maxError: 0, lift: [0, 0, 0], liftAt: Infinity },
    };
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        let inside = true;
        for (let dy = -2; dy <= 2 && inside; dy++) {
          for (let dx = -2; dx <= 2 && inside; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= width || yy >= height || f[(yy * width + xx) * 4 + 3] !== 255) inside = false;
          }
        }
        if (!inside) continue;
        const name = x < width / 2 ? 'swatch' : 'sheet';
        const dark = darks[name];
        if (!dark) continue;
        const st = stats[name];
        const i = (y * width + x) * 4;
        st.pixels++;
        for (let k = 0; k < 3; k++) {
          const c = f[i + k] / 255;
          const expected = (c + (1 - c) * dark[k]) * 255;
          st.maxError = Math.max(st.maxError, Math.abs(g[i + k] - expected));
        }
        // The darkest interior texel the slot shows: where the dark half is strongest.
        if (f[i] < st.liftAt) {
          st.liftAt = f[i];
          st.lift = [g[i] - f[i], g[i + 1] - f[i + 1], g[i + 2] - f[i + 2]];
        }
      }
    }
    times.push({
      time,
      swatchDark: darks.swatch,
      sheetDark: darks.sheet,
      swatchPixels: stats.swatch.pixels,
      sheetPixels: stats.sheet.pixels,
      swatchMaxError: stats.swatch.maxError,
      sheetMaxError: stats.sheet.maxError,
      swatchLift: stats.swatch.lift,
      sheetLift: stats.sheet.lift,
    });
  }
  const changed = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
    if (a.length !== b.length) return -1;
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3])) > 8) n++;
    }
    return n;
  };
  const webglAvailable = getMeshGlBlitter() !== null;
  const result: DarkTintProbeResult = {
    webglAvailable,
    times,
    glChangedBetweenTimes: changed(gl[0], gl[2]),
    fallbackChangedBetweenTimes: changed(fb[0], fb[2]),
  };
  player.dispose();
  root.remove();
  assets.dispose();
  return result;
}

let darkDomState: { player: RigPlayer; root: HTMLElement; assets: ModelAssets } | null = null;

/**
 * The DOM mode over the same rig, posed at `time` and left on the page for the
 * spec to capture: two poses that differ only in the dark colour must capture
 * the same, because the DOM mode does not draw it (docs/MIGRATION.md).
 */
export async function darkDomPose(time: number): Promise<number> {
  if (darkDomState) {
    darkDomState.player.dispose();
    darkDomState.root.remove();
    darkDomState.assets.dispose();
    darkDomState = null;
  }
  const assets = await loadRig('duo');
  const root = makeGlRoot();
  root.style.left = '220px';
  root.style.top = '220px';
  const player = new RigPlayer(root, assets, { mode: 'dom' });
  player.play('shift', { loop: false });
  player.seek(time);
  player.draw();
  await Promise.all(Array.from(root.querySelectorAll('img')).map((img) => img.decode().catch(() => undefined)));
  darkDomState = { player, root, assets };
  // Elements the DOM mode shows: the swatch's <img> and the sheet's canvas.
  return Array.from(root.children).filter((el) => (el as HTMLElement).style.display !== 'none').length;
}
