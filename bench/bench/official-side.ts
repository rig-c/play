import type { ModelAssets } from '../../src/loadModel';
import { OfficialOracle, type OfficialInstance, type OracleViewport } from '../../tests/officialOracle';
import { initialTime, UNAVAILABLE } from './config';
import { layoutFor } from './layout';
import type { BenchConfig, Side, SideCounters } from './types';

export async function expectedPairHash(modelUrl: string): Promise<string> {
  const response = await fetch(modelUrl);
  if (!response.ok) throw new Error(`official comparison model ${modelUrl}: HTTP ${response.status}`);
  const model = await response.json() as { spec?: string; spine?: { sha256?: string } };
  const hash = model.spine?.sha256;
  if (model.spec !== 'rigc-compiled/3' || !hash || !/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error(`official comparison model ${modelUrl} has no paired Spine SHA-256; rebuild with rigc build`);
  }
  return hash;
}

export async function decodeRegions(assets: ModelAssets): Promise<void> {
  await Promise.all([...assets.regionImages.values()].map(async (region) => {
    const image = new Image();
    image.src = region.url;
    await image.decode();
  }));
}

/** Official grids share one renderer; independent-player scenes own one per cell. */
export async function createOfficialSide(
  stageEl: HTMLDivElement,
  assets: ModelAssets,
  expectedHash: string,
  pair: { jsonUrl: string; atlasUrl: string },
  config: BenchConfig,
  pixelRatio: () => number,
): Promise<Side> {
  const { scene, modelUrl, skin, countersOnly, preserveDrawingBuffer } = config;
  const oracles: OfficialOracle[] = [];
  const instances: OfficialInstance[] = [];
  const canvases: HTMLCanvasElement[] = [];
  let grid = layoutFor(stageEl.clientWidth, stageEl.clientHeight, assets.stage, scene);
  let originDelta = 0;
  let calls = 0, triangles = 0, drawnPlayers = 0;
  const viewport = (index: number): OracleViewport => {
    const clip = grid.clipOf(index);
    const cell = grid.cells[index];
    return {
      width: clip.width, height: clip.height, scale: grid.scale, pixelRatio: pixelRatio(),
      originX: scene.clip === 'pane' ? 0 : cell.originX - clip.left,
      originY: scene.clip === 'pane' ? 0 : cell.originY - clip.top,
    };
  };
  try {
    for (let i = 0; i < (scene.clip === 'pane' ? 1 : scene.count); i++) {
      const canvas = document.createElement('canvas');
      const clip = grid.clipOf(i);
      canvas.style.left = `${clip.left}px`;
      canvas.style.top = `${clip.top}px`;
      stageEl.append(canvas);
      canvases.push(canvas);
      const oracle = new OfficialOracle(canvas, viewport(i), { preserveDrawingBuffer });
      oracles.push(oracle);
      // Own load/decode was completed before entering this function. These
      // images are independently decoded by the official atlas reader.
      const loaded = await oracle.load(pair);
      if (loaded.jsonSha256 !== expectedHash) throw new Error(
        `official comparison pair mismatch: ${pair.jsonUrl} SHA-256 ${loaded.jsonSha256}, model ${modelUrl} requires ${expectedHash}`);
      const count = scene.clip === 'pane' ? scene.count : 1;
      for (let j = 0; j < count; j++) {
        const index = instances.length;
        const instance = oracle.createInstance(loaded, { animation: scene.animation, loop: true, skin });
        const time = initialTime(config, index);
        const steps = Math.floor(time / (1 / 60));
        let played = 0;
        for (let k = 0; k < steps; k++) { instance.advance(1 / 60); played += 1 / 60; }
        const rest = time - played;
        if (rest > 0) instance.advance(rest);
        instances.push(instance);
      }
    }
  } catch (error) {
    for (const oracle of oracles) oracle.dispose();
    for (const canvas of canvases) canvas.remove();
    throw error;
  }
  const layout = (): void => {
    const box = stageEl.getBoundingClientRect();
    grid = layoutFor(box.width, box.height, assets.stage, scene);
    originDelta = 0;
    for (let i = 0; i < oracles.length; i++) {
      const clip = grid.clipOf(i);
      canvases[i].style.left = `${clip.left}px`;
      canvases[i].style.top = `${clip.top}px`;
      oracles[i].setViewport(viewport(i));
      const rect = canvases[i].getBoundingClientRect();
      originDelta = Math.max(originDelta, Math.hypot(rect.left - box.left - clip.left, rect.top - box.top - clip.top));
    }
  };
  layout();
  return {
    frame(delta: number): number {
      const t0 = countersOnly ? 0 : performance.now();
      const dt = Math.max(0, delta * scene.timeScale);
      if (dt > 0) for (const instance of instances) instance.advance(dt);
      const updateMs = countersOnly ? 0 : performance.now() - t0;
      calls = triangles = drawnPlayers = 0;
      for (let i = 0; i < oracles.length; i++) {
        const oracle = oracles[i];
        if (oracle.context.gl.isContextLost()) continue;
        const entries = scene.clip === 'pane'
          ? instances.map((instance, j) => ({ instance, offsetX: grid.cells[j].originX / grid.scale, offsetY: -grid.cells[j].originY / grid.scale }))
          : [{ instance: instances[i] }];
        const stats = oracle.draw(entries);
        calls += stats.drawCalls; triangles += stats.triangles;
        if (!oracle.context.gl.isContextLost()) drawnPlayers += entries.length;
      }
      return updateMs;
    },
    stats(fps, updateMs, renderMs, frames): string {
      const denom = Math.max(1, frames);
      const clock = fps === null || updateMs === null || renderMs === null ? UNAVAILABLE
        : `${fps.toFixed(0)} fps · pose ${(updateMs / denom).toFixed(2)}ms · render ${(renderMs / denom).toFixed(2)}ms/frame`;
      const live = oracles.filter((o) => !o.context.gl.isContextLost()).length;
      return `${drawnPlayers}/${scene.count} · official spine-webgl · ${clock} · ${calls} draw calls · ${triangles} tris · ${live}/${oracles.length} live GL contexts · clipped to ${scene.clip}`;
    },
    counters: (): SideCounters => ({
      players: scene.count, drawnPlayers, meshesDrawn: null, reused: 0,
      drawCalls: calls, triangles, blits: null, reallocs: 0,
      backingPixels: canvases.reduce((n, c) => n + c.width * c.height, 0), contexts: oracles.length,
      liveContexts: oracles.filter((o) => !o.context.gl.isContextLost()).length,
    }),
    layout, originDelta: () => originDelta,
    dispose: (): void => { for (const oracle of oracles) oracle.dispose(); for (const canvas of canvases) canvas.remove(); },
  };
}
