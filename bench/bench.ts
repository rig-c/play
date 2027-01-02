import { loadModel } from '../src/loadModel';
import { glContextCount } from '../src/MeshGlBlitter';
import { isSideEnabled, officialPair, readConfig, UNAVAILABLE } from './bench/config';
import { layoutFor } from './bench/layout';
import { createOfficialSide, decodeRegions, expectedPairHash } from './bench/official-side';
import { createPlayerSide } from './bench/player-side';
import type { BenchReading, Side, SideName, SideReading } from './bench/types';

export type { BenchReading, SideCounters, SideReading } from './bench/types';

/**
 * Development comparison page: DOM, canvas mode and official spine-webgl.
 * All use one layout/crop derivation and the same pose history. Grids share
 * one official context; only `many` creates independent contexts per player.
 * Concurrent display has one document rAF cadence, so it is not independent
 * performance evidence. The CLI loads one runtime per row for device readings.
 * `measurement=counters` runs no automatic animation clock and exposes no
 * timings: runCounters steps deterministic frames and reports counters only.
 * Assets are loaded/decoded by this package before official GL uploads.
 * Nothing in this page or its official adapter enters the published library.
 */

const config = readConfig(location.search);
const { sceneName, scene, modelUrl, runtime, backend, skin, dprOverride, countersOnly, preserveDrawingBuffer } = config;
const pixelRatio = (): number => dprOverride ?? window.devicePixelRatio ?? 1;

declare global {
  interface Window {
    rigPlayBench: {
      reading(): BenchReading;
      run(frames: number): Promise<BenchReading>;
      runCounters(frames: number, step?: number): BenchReading;
      dispose(): void;
    };
  }
}

async function main(): Promise<void> {
  const names: SideName[] = ['dom', 'canvas', 'official'];
  const stages = Object.fromEntries(names.map((name) => {
    const el = document.getElementById(`${name}-stage`);
    if (!el) throw new Error(`missing #${name}-stage element`);
    return [name, el as HTMLDivElement];
  })) as Record<SideName, HTMLDivElement>;
  const statsEls = Object.fromEntries(names.map((name) => {
    const el = document.getElementById(`${name}-stats`);
    if (!el) throw new Error(`missing #${name}-stats element`);
    return [name, el as HTMLDivElement];
  })) as Record<SideName, HTMLDivElement>;
  const enabled = (name: SideName): boolean => isSideEnabled(runtime, name);
  const pair = enabled('official') ? officialPair(config, location.href) : null;
  const pairedHash = enabled('official') ? await expectedPairHash(modelUrl) : null;
  const assets = await loadModel({ modelUrl });
  // Serialize own PNG extraction+decode before official GL texture upload.
  // Concurrent extraction/upload was measured blank on WebKit (#39).
  const sides: Record<SideName, Side | null> = { dom: null, canvas: null, official: null };
  let totalFrames = 0;
  let animationFrame = 0;
  let disposed = false;
  let resizeObserver: ResizeObserver | undefined;
  const waiters: Array<{ until: number; resolve: (reading: BenchReading) => void; reject: (error: Error) => void }> = [];
  let relayout = (): void => {};
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(animationFrame);
    resizeObserver?.disconnect();
    window.removeEventListener('resize', relayout);
    window.removeEventListener('pagehide', dispose);
    for (const waiter of waiters.splice(0)) waiter.reject(new Error('benchmark page was disposed'));
    for (const side of Object.values(sides)) side?.dispose();
    assets.dispose();
  };
  try {
    await decodeRegions(assets);
    if (enabled('dom')) sides.dom = createPlayerSide(stages.dom, assets, 'dom', config, pixelRatio);
    if (enabled('canvas')) sides.canvas = createPlayerSide(stages.canvas, assets, 'canvas', config, pixelRatio);
    if (enabled('official')) sides.official = await createOfficialSide(stages.official, assets, pairedHash as string, pair!, config, pixelRatio);
    const grid = layoutFor(stages.dom.clientWidth, stages.dom.clientHeight, assets.stage, scene);
    const note = countersOnly ? UNAVAILABLE : runtime === 'both' || runtime === 'all'
      ? 'simultaneous display: one PAGE rAF cadence; these are not independent runtime fps'
      : `only ${runtime} is animating`;
    const sceneEl = document.getElementById('scene');
    if (sceneEl) sceneEl.textContent =
      `scene=${sceneName} model=${modelUrl} anim=${scene.animation} count=${scene.count} ` +
      `(${grid.columns}×${grid.rows}, scale ${grid.scale.toFixed(3)}, clipped to ${grid.clipTarget}) ` +
      `backend=${backend} runtime=${runtime} dpr=${pixelRatio()} · ${note}`;
    for (const name of names) {
      if (!sides[name]) {
        const title = document.getElementById(`${name}-title`);
        if (title) title.append(' — idle');
      }
      statsEls[name].title = 'click to copy';
      statsEls[name].addEventListener('click', () => { void navigator.clipboard?.writeText(statsEls[name].textContent ?? ''); });
    }
    const elapsed: Record<SideName, { pose: number; render: number; fps: number | null; frames: number }> = {
      dom: { pose: 0, render: 0, fps: null, frames: 0 },
      canvas: { pose: 0, render: 0, fps: null, frames: 0 },
      official: { pose: 0, render: 0, fps: null, frames: 0 },
    };
    const readings: Record<SideName, SideReading | null> = { dom: null, canvas: null, official: null };
    const publish = (): void => {
      for (const name of names) {
        const side = sides[name];
        if (!side) continue;
        const e = elapsed[name];
        const fps = countersOnly ? null : e.fps;
        const poseMs = countersOnly || e.frames === 0 ? null : e.pose / e.frames;
        const renderMs = countersOnly || e.frames === 0 ? null : e.render / e.frames;
        const stats = side.stats(fps, countersOnly ? null : e.pose, countersOnly ? null : e.render, Math.max(1, e.frames));
        readings[name] = { fps, poseMs, renderMs, stats, originDeltaPx: side.originDelta(), counters: side.counters() };
        statsEls[name].textContent = stats;
      }
    };
    const tick = (delta: number): void => {
      for (const name of names) {
        const side = sides[name];
        if (!side) continue;
        const before = countersOnly ? 0 : performance.now();
        const pose = side.frame(delta);
        if (!countersOnly) { elapsed[name].pose += pose; elapsed[name].render += performance.now() - before - pose; elapsed[name].frames++; }
      }
      totalFrames++;
    };
    const reading = (): BenchReading => {
      const current = layoutFor(stages.dom.clientWidth, stages.dom.clientHeight, assets.stage, scene);
      return {
        scene: sceneName, runtime, model: modelUrl, pair,
        pairedJsonSha256: pairedHash, animation: scene.animation, skin: skin ?? null, count: scene.count, backend, devicePixelRatio: pixelRatio(),
        clipTarget: current.clipTarget, columns: current.columns, rows: current.rows, cellScale: current.scale,
        measurement: countersOnly ? 'counters' : 'device', unavailableReason: countersOnly ? UNAVAILABLE : null,
        preserveDrawingBuffer, pmaAdditiveBatching: false, frames: totalFrames,
        sides: { ...readings }, domOriginDeltaPx: readings.dom?.originDeltaPx ?? null,
        canvasOriginDeltaPx: readings.canvas?.originDeltaPx ?? null,
        domStats: readings.dom?.stats ?? 'idle', canvasStats: readings.canvas?.stats ?? 'idle',
        domFps: readings.dom?.fps ?? null, canvasFps: readings.canvas?.fps ?? null, glContexts: glContextCount(),
      };
    };
    window.addEventListener('pagehide', dispose, { once: true });
    // Header text/stats can change the available stage after initialization.
    // Observe its actual dimensions, and do nothing when dimensions agree so
    // layout/readback/draw does not create a ResizeObserver feedback loop.
    let dimensions = '';
    relayout = (): void => {
      if (disposed) return;
      const current = names.map((name) => {
        const rect = stages[name].getBoundingClientRect();
        return `${rect.width},${rect.height}`;
      }).join(';') + `;${pixelRatio()}`;
      if (current === dimensions) return;
      dimensions = current;
      for (const side of Object.values(sides)) side?.layout();
      for (const side of Object.values(sides)) side?.frame(0);
      publish();
    };
    // Fixed header geometry plus observation keeps all three panes matched.
    publish();
    relayout();
    resizeObserver = new ResizeObserver(relayout);
    for (const stage of Object.values(stages)) resizeObserver.observe(stage);
    window.addEventListener('resize', relayout);
    const runCounters = (count: number, step = 1 / 60): BenchReading => {
      if (!countersOnly) throw new Error('runCounters requires measurement=counters');
      if (disposed) throw new Error('benchmark page was disposed');
      if (!Number.isInteger(count) || count < 1 || !Number.isFinite(step) || step < 0) {
        throw new Error('counter frames must be a positive integer and step finite at or above 0');
      }
      for (let i = 0; i < count; i++) tick(step);
      publish();
      return reading();
    };
    window.rigPlayBench = {
      reading, runCounters, dispose,
      run: (count) => {
        if (disposed) return Promise.reject(new Error('benchmark page was disposed'));
        if (countersOnly) return Promise.resolve(runCounters(count));
        if (!Number.isInteger(count) || count < 1) return Promise.reject(new Error('frames must be a positive integer'));
        return new Promise((resolve, reject) => {
          waiters.push({ until: totalFrames + count, resolve, reject });
        });
      },
    };
    if (!countersOnly) {
      let last = performance.now();
      let statsAt = last;
      let windowFrames = 0;
      const frame = (now: number): void => {
        if (disposed) return;
        const delta = Math.min((now - last) / 1000, 1 / 15);
        last = now;
        tick(delta);
        windowFrames++;
        if (now - statsAt >= 500) {
          for (const name of names) if (sides[name]) elapsed[name].fps = windowFrames * 1000 / (now - statsAt);
          publish();
          for (const name of names) { elapsed[name].pose = elapsed[name].render = elapsed[name].frames = 0; }
          statsAt = now;
          windowFrames = 0;
        }
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (totalFrames >= waiters[i].until) { waiters[i].resolve(reading()); waiters.splice(i, 1); }
        }
        animationFrame = requestAnimationFrame(frame);
      };
      animationFrame = requestAnimationFrame(frame);
    }
  } catch (error) {
    dispose();
    throw error;
  }
}

main().catch((error: unknown) => {
  const sceneEl = document.getElementById('scene');
  if (sceneEl) {
    sceneEl.textContent = `failed: ${String(error)} — did you run bun run fetch-assets?`;
  }
  console.error(error);
});
