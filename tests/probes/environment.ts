import { loadRig } from '../rigFrames';
import type { ReadDocument } from '../../src/loadModel';
import { openTrack, physicsClockStep, type RawPose, underNoSkin } from '@rig-c/core/core';
import { makeGlRoot } from './stage';
import { type RigEnvironment, type RigEnvironmentSchedule, RigPlayer } from '../../src/index';

export interface EnvironmentProbeResult {
  /** No environment and no motion: the player against the core track given neither, every bone, per rig. */
  untouched: Array<{ rig: string; maxDiff: number }>;
  /** The cloth tip's world x at checkpoints (steps 60, 90, 120, 180, 240) for each schedule, in each mode. */
  tips: Record<string, { dom: number[]; canvas: number[] }>;
  /** The gust schedule through the player against the core track given the same calls, per step pattern. */
  throughCore: Array<{ name: string; maxDiff: number }>;
  /** `walk` (no physics) under every call against the same walk under none. */
  noPhysicsMaxDiff: number;
  /** What `environment()` returns: before play, after a half, after null. */
  beforePlay: number[];
  afterHalf: number[];
  afterNull: number[];
}

export interface PhysicsClockProbeResult {
  /** Per step pattern: the player's physics bone against the core's track with and without the render clock. */
  runs: Array<{
    name: string;
    frames: number;
    /** Largest difference of any reading between the player and the core track given `physicsClockStep`. */
    playerVsClock: number;
    /** The same against the core track on the frame clock (no `clock`). */
    playerVsFrameClock: number;
    /** Outlier frames (second difference > 8 × its ±12-frame median and > 1e-3) of each series. */
    playerOutliers: number[];
    frameClockOutliers: number[];
  }>;
}

/**
 * The player's physics clock (#103). The `look` gallery rig's whip is a
 * physics bone; stepped at a fixed 1/60 s its `tilt` animation ends frames on
 * a physics step's tie, which on the frame clock flips a spring between on
 * time and a step late (rig-c #1380). The player hands every track
 * `physicsClockStep`, so its whip must read the core track given that clock,
 * to the bit, and must not carry the frame clock's outlier frames.
 */
export async function physicsClockProbe(): Promise<PhysicsClockProbeResult> {
  const assets = await loadRig('look');
  const read = assets.document as ReadDocument;
  const view = underNoSkin(read.doc);
  const root = makeGlRoot();
  const whip = 'ahoge_whip';
  const reading = (b: { worldX?: number; worldY?: number; x?: number; y?: number; a: number; c: number }): number[] =>
    [b.worldX ?? b.x ?? NaN, b.worldY ?? b.y ?? NaN, b.a, b.c];
  const core = (dts: number[], clock: boolean): number[][] => {
    const track = openTrack(view, 'tilt', { loop: true, reset: 'animation', ...(clock ? { clock: physicsClockStep } : {}) });
    return dts.map((dt) => {
      const bone = track.step(dt).bones.find((b) => b.name === whip);
      if (!bone) throw new Error(`no bone ${whip}`);
      return reading(bone);
    });
  };
  const outliers = (r: number[][]): number[] => {
    const hit = new Set<number>();
    for (let k = 0; k < r[0].length; k++) {
      const d2: number[] = [];
      for (let i = 1; i + 1 < r.length; i++) d2.push(Math.abs(r[i + 1][k] - 2 * r[i][k] + r[i - 1][k]));
      for (let i = 0; i < d2.length; i++) {
        const w = d2.slice(Math.max(0, i - 12), i + 13).sort((x, y) => x - y);
        if (d2[i] > 1e-3 && d2[i] > 8 * w[w.length >> 1]) hit.add(i + 2);
      }
    }
    return [...hit].sort((x, y) => x - y);
  };
  const diff = (a: number[][], b: number[][]): number => {
    let m = 0;
    for (let i = 0; i < a.length; i++) for (let k = 0; k < a[i].length; k++) m = Math.max(m, Math.abs(a[i][k] - b[i][k]));
    return m;
  };
  // A 60 Hz rAF clock with timestamps rounded to 0.1 ms and ±0.2 ms of jitter, seeded.
  let seed = 12345;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const jittered: number[] = [];
  let last = 0;
  for (let i = 1; i <= 600; i++) {
    const t = Math.round((i * 1000 / 60 + (rnd() - 0.5) * 0.4) * 10) / 10;
    jittered.push((t - last) / 1000);
    last = t;
  }
  const patterns: Array<[string, number[]]> = [
    ['fixed 1/20', Array(200).fill(1 / 20)],
    ['fixed 1/60', Array(600).fill(1 / 60)],
    ['rAF 60 Hz, jittered', jittered],
  ];
  const runs: PhysicsClockProbeResult['runs'] = [];
  for (const [name, dts] of patterns) {
    const player = new RigPlayer(root, assets);
    player.play('tilt');
    const series = dts.map((dt) => {
      player.advance(dt);
      return reading(player.bone(whip) as unknown as { x: number; y: number; a: number; c: number });
    });
    player.dispose();
    const withClock = core(dts, true);
    const frameClock = core(dts, false);
    runs.push({
      name,
      frames: dts.length,
      playerVsClock: diff(series, withClock),
      playerVsFrameClock: diff(series, frameClock),
      playerOutliers: outliers(series),
      frameClockOutliers: outliers(frameClock),
    });
  }
  root.remove();
  assets.dispose();
  return { runs };
}

/**
 * The environment the page sets (#121): `environment({ wind, gravity })` and
 * `moved({ x, y, rotation })`, forwarded to the core's live tracks
 * (rig-c/core#1416). The `cloth` test rig is a three-link physics chain whose
 * links answer wind and gravity; `walk` has no physics.
 */
export async function environmentProbe(): Promise<EnvironmentProbeResult> {
  const root = makeGlRoot();
  const allBones = (pose: RawPose): number[] => pose.bones.flatMap((b) => [b.worldX, b.worldY, b.a, b.b, b.c, b.d]);
  const playerBones = (player: RigPlayer, names: string[]): number[] =>
    names.flatMap((n) => { const b = player.bone(n) as unknown as { x: number; y: number; a: number; b: number; c: number; d: number }; return [b.x, b.y, b.a, b.b, b.c, b.d]; });
  const diff = (a: number[], b: number[]): number =>
    a.length !== b.length ? Infinity : a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

  // 1. Untouched: byte-identical to the core track given nothing.
  const untouched: EnvironmentProbeResult['untouched'] = [];
  for (const [rig, anim] of [['cloth', 'hang'], ['look', 'tilt'], ['walk', 'walk']] as const) {
    const assets = await loadRig(rig);
    const view = underNoSkin((assets.document as ReadDocument).doc);
    const names = (assets.document as ReadDocument).doc.bones.map((b: { name: string }) => b.name);
    const player = new RigPlayer(root, assets);
    player.play(anim);
    const track = openTrack(view, anim, { loop: true, reset: 'animation', clock: physicsClockStep });
    let maxDiff = 0;
    for (let i = 0; i < 600; i++) {
      player.advance(1 / 60);
      maxDiff = Math.max(maxDiff, diff(playerBones(player, names), allBones(track.step(1 / 60))));
    }
    untouched.push({ rig, maxDiff });
    player.dispose();
    assets.dispose();
  }

  // 2–3. Schedules on the cloth, in both modes: what each step does before it is taken.
  const cloth = await loadRig('cloth');
  type Live = { setEnvironment(e: { wind?: readonly [number, number]; gravity?: readonly [number, number] }): void; physicsTranslate(x: number, y: number): void; physicsRotate(x: number, y: number, d: number): void };
  type Schedule = (i: number, env: (e: { wind?: [number, number]; gravity?: [number, number] }) => void, move: (m: { x?: number; y?: number; rotation?: number }) => void) => void;
  const calmFirst = (i: number, env: Parameters<Schedule>[1]): void => { if (i === 0) env({ wind: [0, 0] }); };
  const schedules: Record<string, Schedule> = {
    calm: (i, env) => calmFirst(i, env),
    gustRight: (i, env) => { calmFirst(i, env); if (i === 60) env({ wind: [1, 0] }); if (i === 120) env({ wind: [0, 0] }); },
    gustLeft: (i, env) => { calmFirst(i, env); if (i === 60) env({ wind: [-1, 0] }); if (i === 120) env({ wind: [0, 0] }); },
    gustHeavy: (i, env) => { if (i === 0) env({ wind: [0, 0], gravity: [0, 3] }); if (i === 60) env({ wind: [1, 0] }); if (i === 120) env({ wind: [0, 0] }); },
    dragRight: (i, env, move) => { calmFirst(i, env); if (i >= 60 && i < 90) move({ x: 5 }); },
    turn: (i, env, move) => { calmFirst(i, env); if (i >= 60 && i < 90) move({ rotation: 3 }); },
  };
  const checkpoints = [59, 89, 119, 179, 239];
  const tipX = (player: RigPlayer): number => (player.bone('tip') as unknown as { x: number }).x;
  const tips: EnvironmentProbeResult['tips'] = {};
  for (const [name, schedule] of Object.entries(schedules)) {
    const byMode = { dom: [] as number[], canvas: [] as number[] };
    for (const mode of ['dom', 'canvas'] as const) {
      const player = new RigPlayer(root, cloth, { mode });
      player.play('hang');
      for (let i = 0; i < 240; i++) {
        schedule(i, (e) => player.environment(e), (m) => player.moved(m));
        player.advance(1 / 60);
        if (checkpoints.includes(i)) byMode[mode].push(tipX(player));
      }
      if (mode === 'canvas') player.draw();
      player.dispose();
    }
    tips[name] = byMode;
  }

  // 6. Through the core: the gust and drag schedules, with the same calls on a core track.
  const clothView = underNoSkin((cloth.document as ReadDocument).doc);
  const clothNames = (cloth.document as ReadDocument).doc.bones.map((b: { name: string }) => b.name);
  let seed = 12345;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const jittered: number[] = [];
  let last = 0;
  for (let i = 1; i <= 240; i++) {
    const t = Math.round((i * 1000 / 60 + (rnd() - 0.5) * 0.4) * 10) / 10;
    jittered.push((t - last) / 1000);
    last = t;
  }
  const both: Schedule = (i, env, move) => { schedules.gustRight(i, env, move); schedules.dragRight(i, () => {}, move); };
  const throughCore: EnvironmentProbeResult['throughCore'] = [];
  for (const [name, dts] of [['fixed 1/20', Array(240).fill(1 / 20)], ['fixed 1/60', Array(240).fill(1 / 60)], ['rAF 60 Hz, jittered', jittered]] as Array<[string, number[]]>) {
    const player = new RigPlayer(root, cloth);
    player.play('hang');
    const track = openTrack(clothView, 'hang', { loop: true, reset: 'animation', clock: physicsClockStep }) as unknown as Live & { step(dt: number): RawPose };
    let maxDiff = 0;
    dts.forEach((dt, i) => {
      both(i, (e) => player.environment(e), (m) => player.moved(m));
      both(i, (e) => track.setEnvironment(e), (m) => { if (m.x || m.y) track.physicsTranslate(m.x ?? 0, m.y ?? 0); if (m.rotation) track.physicsRotate(0, 0, m.rotation); });
      player.advance(dt);
      maxDiff = Math.max(maxDiff, diff(playerBones(player, clothNames), allBones(track.step(dt))));
    });
    throughCore.push({ name, maxDiff });
    player.dispose();
  }

  // 4. No physics, no change.
  const walk = await loadRig('walk');
  const walkNames = (walk.document as ReadDocument).doc.bones.map((b: { name: string }) => b.name);
  const quiet = new RigPlayer(root, walk);
  const busy = new RigPlayer(root, walk);
  quiet.play('walk');
  busy.play('walk');
  let noPhysicsMaxDiff = 0;
  for (let i = 0; i < 240; i++) {
    busy.environment({ wind: [Math.sin(i), 2], gravity: [1, -1] });
    busy.moved({ x: 3, y: -2, rotation: 1 });
    quiet.advance(1 / 60);
    busy.advance(1 / 60);
    noPhysicsMaxDiff = Math.max(noPhysicsMaxDiff, diff(playerBones(quiet, walkNames), playerBones(busy, walkNames)));
  }
  quiet.dispose();
  busy.dispose();
  walk.dispose();

  // What environment() reports.
  const flat = (e: { wind: readonly number[]; gravity: readonly number[] }): number[] => [...e.wind, ...e.gravity];
  const fresh = new RigPlayer(root, cloth);
  const beforePlay = flat(fresh.environment({ wind: [0.5, 0] }));
  fresh.play('hang');
  const afterHalf = flat(fresh.environment({ gravity: [0, 2] }));
  const afterNull = flat(fresh.environment(null));
  fresh.dispose();

  cloth.dispose();
  root.remove();
  return { untouched, tips, throughCore, noPhysicsMaxDiff, beforePlay, afterHalf, afterNull };
}

function seekGeometry(player: RigPlayer) {
  return {
    time: player.time,
    slots: player.posedFrame().order.map((slot) => ({
      name: slot.slot,
      kind: slot.kind,
      xy: (slot.kind === 'region' ? slot.corners : slot.vertices).slice(),
    })),
  };
}

/** #265: compare scheduled seeks with ordinary advances on the same fixture. */
export async function scheduledSeekProbe(rig: 'cloth' | 'held', tracks: boolean) {
  const assets = await loadRig(rig);
  const animation = rig === 'cloth' ? 'hang' : tracks ? 'glide' : 'sway';
  // The 3/4-step tail still spans at least one 60 Hz physics update.
  const step = 1 / 30;
  const earlyTime = (26 + 0.75) * step;
  const lateTime = (68 + 0.75) * step;
  const uncachedLegacyTime = lateTime + step / 5;
  const standing: RigEnvironment = { wind: [-0.35, 0.2], gravity: [0.1, 1.6] };
  const constant: RigEnvironment = { wind: [0.8, -0.25], gravity: [0.2, 2.1] };
  const weather = (time: number, strength: number): RigEnvironment => ({
    wind: [strength * (0.35 + 0.4 * time + (time > 0.5 && time < 1.5 ? 0.8 : 0)), 0.15 * time],
    gravity: [0.1 * time, time > 1 ? 1.8 : 1.2],
  });

  function withPlayer<T>(run: (player: RigPlayer) => T, environment = standing): T {
    const root = makeGlRoot();
    const player = new RigPlayer(root, assets, { tracks, seekStep: step });
    try {
      player.environment(environment);
      player.play(animation);
      return run(player);
    } finally {
      player.dispose();
      root.remove();
    }
  }

  function forward(time: number, environmentAt?: RigEnvironmentSchedule, oneStepAhead = false) {
    return withPlayer((player) => {
      const starts: number[] = [];
      const advance = (dt: number) => {
        const start = player.time;
        starts.push(start);
        if (environmentAt) player.environment(environmentAt(oneStepAhead ? start + dt : start));
        player.advance(dt);
      };
      const steps = Math.floor(time / step);
      for (let i = 0; i < steps; i++) advance(step);
      const rest = time - player.time;
      if (rest > 0) advance(rest);
      const pose = seekGeometry(player);
      player.environment(standing);
      player.advance(step);
      return { starts, pose, continued: seekGeometry(player) };
    });
  }

  try {
    const earlyForward = forward(earlyTime, (time) => weather(time, 1));
    const lateForward = forward(lateTime, (time) => weather(time, 1));
    const shiftedForward = forward(lateTime, (time) => weather(time, 1), true);
    const otherForward = forward(lateTime, (time) => weather(time, -1));
    const changedForward = forward(lateTime, (time) => weather(time, 0.15));
    const standingForward = forward(lateTime).pose;
    const uncachedLegacyForward = forward(uncachedLegacyTime).pose;
    const constantForward = forward(lateTime, () => constant).pose;
    const constantLegacy = withPlayer((player) => {
      player.seek(lateTime);
      return seekGeometry(player);
    }, constant);

    return withPlayer((player) => {
      const poser = player.poser;
      const setup = seekGeometry(player);
      const calls: number[] = [];
      const record = (schedule: RigEnvironmentSchedule): RigEnvironmentSchedule => (time) => {
        calls.push(time);
        return schedule(time);
      };
      let strength = -1;
      const gust = record((time) => weather(time, 1));
      const otherGust = record((time) => weather(time, strength));
      const seek = (time: number, environmentAt: RigEnvironmentSchedule) => {
        player.seek(time, environmentAt);
        return { calls: calls.splice(0), pose: seekGeometry(player) };
      };
      const legacy = (time: number) => {
        player.seek(time);
        return seekGeometry(player);
      };

      const legacyBefore = legacy(lateTime);
      const zero = seek(0, gust);
      const early = seek(earlyTime, gust);
      const late = seek(lateTime, gust);
      const restored = player.environment();
      player.advance(step);
      const continued = seekGeometry(player);
      const other = seek(lateTime, otherGust);
      strength = 0.15;
      const changed = seek(lateTime, otherGust);
      const legacyAfter = legacy(lateTime);
      const uncachedLegacy = legacy(uncachedLegacyTime);
      const rerun = seek(earlyTime, gust);
      const constantSeek = seek(lateTime, record(() => constant));

      return {
        poser, setup, zero, early, late, earlyForward, lateForward, shiftedForward: shiftedForward.pose,
        restored, standing, continued, other, otherForward: otherForward.pose, changed, changedForward: changedForward.pose, rerun,
        standingForward, legacyBefore, legacyAfter, uncachedLegacyForward, uncachedLegacy,
        constantSeek, constantLegacy, constantForward,
      };
    });
  } finally {
    assets.dispose();
  }
}

/** A schedule must neither run on a runtime pose nor force it onto the oracle. */
export async function runtimeScheduledSeekProbe() {
  const assets = await loadRig('walk');
  const root = makeGlRoot();
  const player = new RigPlayer(root, assets);
  try {
    player.play('walk');
    const target = 0.9375;
    player.seek(target);
    const legacy = seekGeometry(player);
    player.seek(0.3125);
    const before = seekGeometry(player);
    const calls: number[] = [];
    player.seek(target, (time) => {
      calls.push(time);
      return { wind: [-2, 1], gravity: [1, 3] };
    });
    return { poser: player.poser, legacy, before, scheduled: seekGeometry(player), calls };
  } finally {
    player.dispose();
    root.remove();
    assets.dispose();
  }
}
