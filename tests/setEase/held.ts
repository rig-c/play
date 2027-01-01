import { RigPlayer, type ModelAssets } from '../../src/index';
import { loadRig } from '../rigFrames';
import { makeRoot } from '../setPhysicsProbe';
import { STEP, WAVE_BONES, WAVE_SET, normDeg, setSets, worldAngle } from './player';

export interface HeldRun {
  mode: 'track' | 'tracks';
  /** Per covered bone: the base and drawn world angles and the eased path (activation then deactivation). */
  bones: Record<string, { base: number; drawn: number; activation: number[]; deactivation: number[] }>;
  /** B2: each path monotonic from its start to its end (1e-9) and inside [min, max] (1e-9). */
  monotonic: boolean;
  /** Whether the held run's covered bones really held: their world angle at base varies by at most this over 60 frames. */
  baseDrift: number;
}

/** `wind-wave` with every timeline of the covered bones and their ancestors taken out of the loaded document. */
export async function loadHeldWave(): Promise<ModelAssets> {
  return loadRig('wind-wave', {
    fetch: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const response = await fetch(input, init);
      if (!url.endsWith('/skeleton.model.json') || !response.ok) return response;
      const doc = (await response.json()) as {
        bones: Array<{ name: string; parent?: string }>;
        animations: Array<{ bones: Array<{ name: string }> }>;
      };
      const parent = new Map(doc.bones.map((b) => [b.name, b.parent]));
      const held = new Set<string>();
      for (const bone of WAVE_BONES) for (let b: string | undefined = bone; b !== undefined; b = parent.get(b)) held.add(b);
      for (const a of doc.animations) a.bones = a.bones.filter((t) => !held.has(t.name));
      return new Response(JSON.stringify(doc), { status: 200 });
    },
  });
}

export function runHeld(assets: ModelAssets, tracks: boolean, ease: number): HeldRun {
  const root = makeRoot();
  const p = new RigPlayer(root, assets, { mode: 'canvas', tracks });
  const on = new RigPlayer(root, assets, { mode: 'canvas', tracks });
  try {
    for (const x of [p, on]) x.play('idle');
    const base0 = WAVE_BONES.map((b) => worldAngle(p, b));
    let baseDrift = 0;
    for (let i = 0; i < 60; i++) {
      for (const x of [p, on]) x.advance(STEP);
      WAVE_BONES.forEach((b, j) => { baseDrift = Math.max(baseDrift, Math.abs(normDeg(worldAngle(p, b) - base0[j]))); });
    }
    setSets(on, [WAVE_SET], 'absent');
    const bones: HeldRun['bones'] = Object.fromEntries(
      WAVE_BONES.map((b) => [b, { base: worldAngle(p, b), drawn: worldAngle(on, b), activation: [] as number[], deactivation: [] as number[] }]),
    );
    const endFrame = Math.ceil(ease / STEP - 1e-9);
    const path = (key: 'activation' | 'deactivation'): void => {
      for (let k = 0; k <= endFrame + 1; k++) {
        if (k > 0) for (const x of [p, on]) x.advance(STEP);
        for (const b of WAVE_BONES) bones[b][key].push(worldAngle(p, b));
      }
    };
    setSets(p, [WAVE_SET], { ease });
    path('activation');
    for (let i = 0; i < 30; i++) for (const x of [p, on]) x.advance(STEP);
    setSets(p, [], { ease });
    path('deactivation');
    let monotonic = true;
    for (const b of WAVE_BONES) {
      const { base, drawn } = bones[b];
      for (const [values, from, to] of [[bones[b].activation, base, drawn], [bones[b].deactivation, drawn, base]] as const) {
        const sign = Math.sign(normDeg(to - from));
        const lo = Math.min(from, to) - 1e-9;
        const hi = Math.max(from, to) + 1e-9;
        for (let i = 0; i < values.length; i++) {
          if (values[i] < lo || values[i] > hi) monotonic = false;
          if (i > 0 && sign * normDeg(values[i] - values[i - 1]) < -1e-9) monotonic = false;
        }
        if (Math.abs(normDeg(values[values.length - 1] - to)) > 1e-9) monotonic = false;
      }
    }
    return { mode: tracks ? 'tracks' : 'track', bones, monotonic, baseDrift };
  } finally {
    p.dispose();
    on.dispose();
    root.remove();
  }
}
