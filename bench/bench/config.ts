import type { MeshBackend } from '../../src/DomRenderer';
import type { BenchConfig, RuntimeMode, SceneName, SceneSpec, SideName } from './types';

export const SCENE_NAMES: SceneName[] = ['mesh', 'held', 'rigid', 'many'];

/**
 * The cap on `count`. 64 rigs is 8 columns of 8 on this page's grid. A denser grid
 * would measure still smaller thumbnails rather than another rendering regime. It is a page limit, not a
 * library one.
 */
export const MAX_COUNT = 64;

export const UNAVAILABLE = '측정 불가: 헤드리스';

function positiveFinite(raw: string | null, fallback: number): number {
  if (raw === null) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function readConfig(search: string): BenchConfig {
  const params = new URLSearchParams(search);
  const rawScene = params.get('scene');
  const sceneName: SceneName = SCENE_NAMES.includes(rawScene as SceneName) ? (rawScene as SceneName) : 'mesh';
  const defaultCount = sceneName === 'many' ? 8 : 1;
  const rawCount = params.get('count');
  const parsedCount = rawCount === null ? defaultCount : Number(rawCount);
  const count = Math.min(
    MAX_COUNT,
    Math.max(1, Math.floor(Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : defaultCount)),
  );
  const specs: Record<SceneName, SceneSpec> = {
    mesh: { rig: 'portrait-packed', animation: 'turn', timeScale: 1, count, scale: 0.5, clip: 'pane' },
    held: { rig: 'portrait-packed', animation: 'turn', timeScale: 0, count, scale: 0.5, clip: 'pane' },
    rigid: { rig: 'walk-packed', animation: 'walk', timeScale: 1, count, scale: 0.5, clip: 'pane' },
    many: { rig: 'walk-packed', animation: 'walk', timeScale: 1, count, scale: 0.5, clip: 'cell' },
  };
  const scene = { ...specs[sceneName] };
  // Another build, another animation; the scene still decides count, scale,
  // the clip and whether the pose is held.
  const rig = params.get('rig');
  if (rig) scene.rig = rig;
  const animation = params.get('anim');
  if (animation) scene.animation = animation;
  scene.scale = positiveFinite(params.get('scale'), scene.scale);
  // `?timescale=0` freezes any scene without inventing a scene.
  const timeScaleParam = params.get('timescale');
  if (timeScaleParam !== null) {
    const value = Number(timeScaleParam);
    scene.timeScale = Number.isFinite(value) && value >= 0 ? value : 0;
  }
  const modelUrl = params.get('model') ?? `/rigs/${scene.rig}/skeleton.model.json`;
  const rawRuntime = params.get('runtime');
  const runtime: RuntimeMode =
    rawRuntime === 'dom' || rawRuntime === 'canvas' || rawRuntime === 'official' || rawRuntime === 'both'
      ? rawRuntime
      : 'all';
  const backend: MeshBackend = params.get('backend') === 'canvas2d' ? 'canvas2d' : 'webgl';
  const skin = params.get('skin') ?? undefined;
  const dprOverride = params.get('dpr') !== null ? positiveFinite(params.get('dpr'), 1) : null;
  const countersOnly = params.get('measurement') === 'counters';
  const preserveDrawingBuffer = countersOnly || params.get('capture') === '1';
  return {
    params, sceneName, scene, modelUrl, runtime, backend, skin, dprOverride,
    countersOnly, preserveDrawingBuffer,
  };
}

export function isSideEnabled(runtime: RuntimeMode, name: SideName): boolean {
  return runtime === 'all' || runtime === name || (runtime === 'both' && name !== 'official');
}

export function initialTime(config: BenchConfig, index: number): number {
  const raw = config.params.get('time');
  if (raw !== null) {
    const time = Number(raw);
    if (!Number.isFinite(time) || time < 0) throw new Error(`time must be finite and at least 0, got ${raw}`);
    return time;
  }
  return config.scene.timeScale === 0 ? 1.2 : (index * 0.37) % 2;
}

export function officialPair(config: BenchConfig, baseHref: string): { jsonUrl: string; atlasUrl: string } {
  const model = new URL(config.modelUrl, baseHref);
  const named = model.pathname.endsWith('.model.json');
  const json = config.params.get('json');
  const atlas = config.params.get('atlas');
  if ((!json || !atlas) && !named) throw new Error(`official comparison needs ?json= and ?atlas= beside model ${config.modelUrl}`);
  const sibling = (suffix: string): string => {
    const url = new URL(model.href);
    url.pathname = url.pathname.replace(/\.model\.json$/, suffix);
    return url.href;
  };
  return {
    jsonUrl: json ? new URL(json, baseHref).href : sibling('.json'),
    atlasUrl: atlas ? new URL(atlas, baseHref).href : sibling('.atlas'),
  };
}
