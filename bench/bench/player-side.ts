import { CanvasRenderer } from '../../src/CanvasRenderer';
import type { DomRenderer } from '../../src/DomRenderer';
import type { ModelAssets } from '../../src/loadModel';
import { glContextCount } from '../../src/MeshGlBlitter';
import { type RenderMode, RigPlayer } from '../../src/player';
import { initialTime, UNAVAILABLE } from './config';
import { layoutFor } from './layout';
import type { BenchConfig, Side, SideCounters } from './types';

export function createPlayerSide(
  stageEl: HTMLDivElement,
  assets: ModelAssets,
  mode: RenderMode,
  config: BenchConfig,
  pixelRatio: () => number,
): Side {
  const { scene, backend, skin, countersOnly } = config;
  const players: RigPlayer[] = [];
  const roots: HTMLDivElement[] = [];
  /**
   * The clip boxes — one over the pane for a grid scene, one per cell for
   * `many`. The box *is* the embedding: a page puts a player in a box.
   */
  const clipBoxes: HTMLDivElement[] = [];
  const boxOfPlayer: number[] = [];
  try {
    for (let i = 0; i < scene.count; i++) {
      const boxIndex = scene.clip === 'pane' ? 0 : i;
      if (!clipBoxes[boxIndex]) {
        const box = document.createElement('div');
        box.className = 'cell-clip';
        stageEl.append(box);
        clipBoxes[boxIndex] = box;
      }
      const root = document.createElement('div');
      root.className = 'skeleton-root';
      clipBoxes[boxIndex].append(root);
      const player = new RigPlayer(root, assets, { mode, meshBackend: backend, skin });
      players.push(player);
      roots.push(root);
      boxOfPlayer.push(boxIndex);
      player.play(scene.animation, { loop: true });
      // Desync so N players are not one stamped sprite — except a held pose,
      // which wants every instance on the same frozen frame.
      player.seek(initialTime(config, i));
      player.timeScale = scene.timeScale;
    }
  } catch (error) {
    for (const player of players) player.dispose();
    for (const box of clipBoxes) box.remove();
    throw error;
  }

  let originDelta = 0;
  const layout = (): void => {
    const box = stageEl.getBoundingClientRect();
    const grid = layoutFor(box.width, box.height, assets.stage, scene);
    for (let i = 0; i < roots.length; i++) {
      const cell = grid.cells[i];
      const clipRect = grid.clipOf(i);
      const clipBox = clipBoxes[boxOfPlayer[i]];
      clipBox.style.left = `${clipRect.left}px`;
      clipBox.style.top = `${clipRect.top}px`;
      clipBox.style.width = `${clipRect.width}px`;
      clipBox.style.height = `${clipRect.height}px`;
      roots[i].style.left = `${cell.originX - clipRect.left}px`;
      roots[i].style.top = `${cell.originY - clipRect.top}px`;
      roots[i].style.transform = `scale(${grid.scale})`;
      // Raster at the resolution the stage shows at — a plain devicePixelRatio
      // would oversample by 1/scale², which is its own (documented) trap.
      players[i].renderer.pixelRatio = pixelRatio() * grid.scale;
    }
    // Read back where the roots actually landed. A root is absolutely
    // positioned and zero-sized, so its box sits exactly on its origin — and
    // `transform-origin: 0 0` leaves that point where it is under the scale.
    // One forced layout per resize, never per frame.
    originDelta = 0;
    for (let i = 0; i < roots.length; i++) {
      const rect = roots[i].getBoundingClientRect();
      const cell = grid.cells[i];
      originDelta = Math.max(
        originDelta,
        Math.hypot(rect.left - box.left - cell.originX, rect.top - box.top - cell.originY),
      );
    }
  };
  layout();

  return {
    frame(delta: number): number {
      const t0 = countersOnly ? 0 : performance.now();
      for (const player of players) player.advance(delta);
      const updateMs = countersOnly ? 0 : performance.now() - t0;
      for (const player of players) player.draw();
      return updateMs;
    },
    stats(fps, updateMs, renderMs, frames): string {
      const denom = Math.max(1, frames);
      const head = fps === null || updateMs === null || renderMs === null
        ? `${scene.count} requested players · mode ${mode} · ${UNAVAILABLE}`
        : `${scene.count} requested players × ${fps.toFixed(0)} fps · mode ${mode} · ` +
          `pose ${(updateMs / denom).toFixed(2)}ms · render ${(renderMs / denom).toFixed(2)}ms/frame`;
      if (mode === 'canvas') {
        let drawn = 0;
        let reused = 0;
        let drawCalls = 0;
        let blendFlushes = 0;
        let triangles = 0;
        let blits = 0;
        let reallocs = 0;
        for (const player of players) {
          const renderer = player.renderer as CanvasRenderer;
          reused += renderer.framesReused;
          drawn += 1 - renderer.framesReused;
          drawCalls += renderer.drawCalls;
          blendFlushes += renderer.blendFlushes;
          triangles += renderer.trianglesDrawn;
          blits += renderer.blits;
          reallocs += renderer.canvasReallocCount;
        }
        const first = players[0]?.renderer as CanvasRenderer | undefined;
        return (
          `${head} · frames ${drawn} drawn / ${reused} reused · ${drawCalls} draw calls · ` +
          `${blendFlushes} blend flushes · ${triangles} tris · ${blits} blits` +
          (reallocs ? ` / ${reallocs} realloc'd` : '') +
          ` · ${first?.backendActive === 'webgl' ? 'webgl' : 'canvas2d fallback'} · ` +
          `${glContextCount()} GL context(s) · clipped to ${scene.clip}`
        );
      }
      let meshes = 0;
      let reused = 0;
      let triangles = 0;
      let backing = 0;
      let reallocs = 0;
      for (const player of players) {
        const renderer = player.renderer as DomRenderer;
        meshes += renderer.meshCount;
        reused += renderer.meshReuseCount;
        triangles += renderer.triangleCount;
        backing += renderer.meshBackingPixels;
        reallocs += renderer.canvasReallocCount;
      }
      const meshNote =
        meshes + reused
          ? ` · mesh ${meshes} drawn (${triangles} tris) / ${reused} reused` +
            (reallocs ? ` / ${reallocs} realloc'd` : '') +
            ` · backing ${(backing / 1e6).toFixed(1)} Mpx`
          : '';
      const active = (players[0]?.renderer as DomRenderer | undefined)?.meshBackendActive ?? backend;
      return `${head}${meshNote} · ${active} · clipped to ${scene.clip}`;
    },
    layout,
    originDelta: () => originDelta,
    counters: (): SideCounters => {
      let drawn = 0, reused = 0, triangles = 0, calls = 0, blits = 0, reallocs = 0, backing = 0;
      for (const player of players) {
        const r = player.renderer;
        if (r instanceof CanvasRenderer) {
          drawn += 1 - r.framesReused; reused += r.framesReused;
          triangles += r.trianglesDrawn; calls += r.drawCalls; blits += r.blits;
          reallocs += r.canvasReallocCount; backing += r.canvas.width * r.canvas.height;
        } else {
          drawn += r.meshCount; reused += r.meshReuseCount; triangles += r.triangleCount;
          reallocs += r.canvasReallocCount; backing += r.meshBackingPixels;
        }
      }
      // The package exposes context creation and draw/reuse counters, but no
      // public shared-context survival query. Do not infer alive from backend
      // selection or equate requested players with visible survivors.
      return {
        players: players.length, drawnPlayers: null, meshesDrawn: mode === 'dom' ? drawn : null,
        reused, drawCalls: mode === 'canvas' ? calls : null, triangles, blits: mode === 'canvas' ? blits : null,
        reallocs, backingPixels: backing, contexts: glContextCount(), liveContexts: null,
      };
    },
    dispose: (): void => {
      for (const player of players) player.dispose();
      for (const box of clipBoxes) box.remove();
    },
  };
}
