import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import type { SceneHoldWindow } from './scene-camera-harness.js';

type Probe = SceneHoldWindow['sceneHoldTest'];
type Options = Parameters<Probe['trace']>[0];
type Action = Parameters<Probe['trace']>[1][number];
type Frame = Awaited<ReturnType<Probe['trace']>>[number];
type Reference = Awaited<ReturnType<Probe['reference']>>[number];
type Declaration = { view: boolean; timelines: string[] };
type Sample = { frame: number; authored_time: number; compiled_time: number; view: number[]; backdrop_quad: number[][] };
type Report = {
  spec: string;
  scene_driven?: Record<string, Declaration>;
  camera?: { model_sha256: string; tracks: Record<string, { compiled_duration: number; frames: Sample[] }> };
};

const origin = 'http://127.0.0.1:37143';
const prefix = '/scene-hold';
const fixtureRoot = 'tests/fixtures';
const source = (name: string) => ({ modelUrl: `${prefix}/${name}/skeleton.model.json`, sceneReportUrl: `${prefix}/${name}/report.json` });
const authored = source('owned');
const eased = source('eased');
const phaseOpts = { camera: 'fixed', pointerScenePhase: 'horizontal' } as const;
const opts = { ...authored, animation: 'idle', loop: true, camera: 'parallax', pointerTurn: false,
  maxDisplacement: { x: 8, y: 0 } } as const;
const dt = 1 / 60;
const transitionFrames = 12;
const frames = (count: number, step = dt): Action[] => Array.from({ length: count }, () => ({ advance: step }));
const enter = { pointerEvent: 'pointerenter' } as const;
const leave = { pointerEvent: 'pointerleave' } as const;
const maxDelta = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

let bundled: Promise<string> | undefined;
function compileHarness() {
  return bundled ??= build({
    configFile: false, logLevel: 'silent',
    build: { write: false, minify: false, lib: { entry: resolve('tests/scene-camera-harness.ts'), formats: ['es'] } },
  }).then(result => {
    const output = Array.isArray(result) ? result[0] : result;
    if (!('output' in output)) throw new Error('Expected the scene hold harness bundle');
    const entry = output.output.find(item => item.type === 'chunk' && item.isEntry);
    if (entry?.type !== 'chunk') throw new Error('Missing scene hold harness entry');
    return entry.code;
  });
}

test.use({ viewport: { width: 160, height: 160 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
test.beforeEach(async ({ page }) => {
  const script = await compileHarness();
  await page.route(`${origin}${prefix}/**`, route => {
    const path = new URL(route.request().url()).pathname.slice(prefix.length + 1);
    if (path === 'probe.html') return route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><div id="stage" style="position:relative;width:128px;height:128px"></div><script type="module" src="./probe.js"></script>' });
    if (path === 'probe.js') return route.fulfill({ contentType: 'application/javascript', body: script });
    const asset = /^(owned|eased)\/(report\.json|skeleton\.model\.json|skeleton\.png)$/.exec(path);
    if (!asset) return route.fulfill({ status: 404, body: path });
    const fixture = asset[1] === 'owned' ? 'scene-hold' : 'scene-camera/eased';
    return route.fulfill({ path: join(fixtureRoot, fixture, asset[2]) });
  });
  await page.goto(`${origin}${prefix}/probe.html`);
  await page.waitForFunction(() => Boolean((window as SceneHoldWindow).sceneHoldTest));
});

const readReport = async (fixture = 'scene-hold'): Promise<Report> =>
  JSON.parse(await readFile(join(fixtureRoot, fixture, 'report.json'), 'utf8'));

async function plantReport(page: Page, name: string, report: Report) {
  const sceneReportUrl = `${prefix}/plants/${name}.json`;
  await page.route(`${origin}${sceneReportUrl}`, route => route.fulfill({ json: report }));
  return { ...authored, sceneReportUrl };
}

function trace(page: Page, options: Options, actions: Action[]) {
  return page.evaluate(args => (window as SceneHoldWindow).sceneHoldTest.trace(args.options, args.actions), { options, actions });
}

function reference(page: Page, rows: Frame[], source = authored) {
  const clocks = rows.map(({ entry, handoff }) => {
    if (entry.animation === null) throw new Error('Expected an active animation on track 0');
    return { animation: entry.animation, loop: entry.loop, poseTime: entry.trackTime, sceneTime: handoff.phase ?? entry.animationTime };
  });
  return page.evaluate(args => (window as SceneHoldWindow).sceneHoldTest.reference(args.source, args.clocks), { source, clocks });
}

function close(actual: number[], expected: number[], label: string, tolerance = 0.001) {
  expect(actual, label).toHaveLength(expected.length);
  expect(maxDelta(actual, expected), label).toBeLessThanOrEqual(tolerance);
}

function phase(row: Frame) {
  expect(row.handoff.behavior).toBe('hold');
  if (row.handoff.phase === null || !Number.isFinite(row.handoff.phase)) throw new Error('Expected a finite scene phase');
  return row.handoff.phase;
}

function refusalReason({ handoff }: Frame) {
  if (handoff.behavior !== 'refused') throw new Error(`Expected a refusal, received ${handoff.behavior}`);
  return handoff.reason;
}

function unshifted(row: Frame, name: string) {
  const slot = row.draw.slots.find(slot => slot.name === name);
  if (!slot) throw new Error(`Missing drawn slot ${name}`);
  const shift = row.offsets[name.startsWith('actor:') ? 'figure' : name];
  return slot.points.map((value, i) => value - (i % 2 === 0 ? shift.x : shift.y));
}

function checkPose(row: Frame, expected: Pick<Reference, 'slots' | 'bones'>, label: string, tolerance = 0.001) {
  expect(row.draw.slots.map(slot => slot.name), label).toEqual(expected.slots.map(slot => slot.name));
  for (const slot of expected.slots) close(unshifted(row, slot.name), slot.points, `${label} drawn ${slot.name}`, tolerance);
  for (const [name, origin] of Object.entries(expected.bones)) close(row.bones[name], origin, `${label} world ${name}`, tolerance);
}

const easedRate = (u: number) => u * u * (3 - 2 * u);
function checkRates(rows: Frame[], rate: (u: number) => number, progress = transitionFrames) {
  for (let i = 1; i < rows.length; i++) {
    const previous = rows[i - 1], current = rows[i];
    const actual = (phase(current) - phase(previous)) / (current.entry.trackTime - previous.entry.trackTime);
    const a = rate((i - 1) / progress), b = rate(i / progress);
    // The interval average lies between its two endpoint rates, including
    // implementations that integrate the entire frame or sample one endpoint.
    expect(actual, `transition step ${i} rate`).toBeGreaterThanOrEqual(Math.min(a, b) - 1e-8);
    expect(actual, `transition step ${i} rate`).toBeLessThanOrEqual(Math.max(a, b) + 1e-8);
  }
}

test('legacy Parallax parity holds the drawn view and owned pose and releases without catching up', async ({ page }) => {
  const report = await readReport();
  expect(report.spec).toBe('spine-parts-scene-report/2');
  expect(report.scene_driven?.idle).toEqual({ view: true, timelines: [
    'bone actor:placement.translate', 'bone backdrop.translate', 'bone foreground.translate',
  ] });
  const outsideCount = 4;
  const holdCount = 30;
  const run = await trace(page, opts, [
    { seek: 1 / 12 }, ...frames(outsideCount - 1),
    enter, ...frames(transitionFrames), ...frames(holdCount),
    leave, ...frames(transitionFrames), ...frames(5),
  ]);
  if (process.env.SCENE_HOLD_TRACE_SHA256 === '1') {
    expect(run).toHaveLength(65);
    const hash = createHash('sha256').update(JSON.stringify(run)).digest('hex');
    console.log(`[scene-hold parity] ${run.length} frames sha256=${hash}`);
  }
  const stock = await reference(page, run);
  run.forEach((row, i) => {
    expect(row).toMatchObject({ mode: 'parallax', refusal: null, sameRigPlayer: true,
      draw: { width: 128, height: 128, backend: 'canvas2d' }, pixel: { opaque: 128 * 128 } });
    checkPose(row, stock[i], `frame ${i}`);
    if (i > 0 && i !== outsideCount && i !== outsideCount + 1 + transitionFrames + holdCount) {
      expect(row.entry.trackTime - run[i - 1].entry.trackTime).toBeCloseTo(dt, 10);
    }
  });
  for (const row of run.slice(0, outsideCount + 1)) {
    expect(phase(row)).toBeCloseTo(row.entry.trackTime, 10);
    expect(row.offsets.backdrop).toEqual({ x: 0, y: 0 });
  }
  const sample = report.camera!.tracks.idle.frames[1];
  const [left, top, right, bottom] = sample.view;
  close(unshifted(run[0], 'backdrop'), sample.backdrop_quad.flatMap(([x, y]) => [
    128 * (x - left) / (right - left), 128 * (y - top) / (bottom - top),
  ]), 'Parts-authored outside sample');
  expect(maxDelta(unshifted(run[0], 'backdrop'), unshifted(run[outsideCount - 1], 'backdrop'))).toBeGreaterThan(0.5);

  const holdStart = outsideCount + transitionFrames;
  checkRates(run.slice(outsideCount, holdStart + 1), u => 1 - easedRate(u));
  const held = run.slice(holdStart + 1, holdStart + 1 + holdCount);
  const first = run[holdStart], last = held.at(-1)!;
  const heldTime = phase(first);
  expect(Math.abs(heldTime * 12 - Math.round(heldTime * 12))).toBeGreaterThan(0.05);
  for (const [i, row] of held.entries()) {
    expect(phase(row), `held frame ${i} phase`).toBeCloseTo(heldTime, 10);
    for (const name of ['backdrop', 'foreground']) close(unshifted(row, name), unshifted(first, name), `held ${name} ${i}`);
    close(row.bones['actor:placement'], first.bones['actor:placement'], `held parent ${i}`);
    expect(maxDelta(row.bones['actor:body_ctl'], (i ? held[i - 1] : first).bones['actor:body_ctl'])).toBeGreaterThan(0.001);
  }
  expect(last.target).toEqual({ x: 4, y: 0 });
  expect(last.offsets.backdrop.x).toBeGreaterThan(3.9);
  expect(last.offsets.foreground.x).toBeLessThan(-2.1);
  expect(maxDelta(unshifted(first, 'actor:torso'), unshifted(last, 'actor:torso'))).toBeGreaterThan(0.2);

  const releaseStart = holdStart + 1 + holdCount;
  const release = run.slice(releaseStart);
  expect(phase(release[0])).toBeCloseTo(heldTime, 10);
  checkRates(release.slice(0, transitionFrames + 1), easedRate);
  // The reported clock is independently bounded above by the live delta, and
  // the draw follows the authored track at that clock with additive shifts removed.
  for (let i = 1; i < release.length; i++) {
    const step = phase(release[i]) - phase(release[i - 1]);
    expect(step).toBeGreaterThanOrEqual(0);
    expect(step).toBeLessThanOrEqual(dt + 1e-10);
    if (i > transitionFrames) expect(step).toBeCloseTo(dt, 10);
  }
  const resumed = release.at(-1)!;
  expect(resumed.entry.trackTime - phase(resumed)).toBeGreaterThan(0.5);
  expect(resumed.offsets.backdrop).toEqual({ x: 0, y: 0 });
});

test('ignores touch while automatic and weights the automatic sweep outside hover', async ({ page }) => {
  const options = { ...opts, autoSweep: { periodSeconds: 2, maxDisplacement: { x: 2, y: 0 } } };
  const run = await trace(page, options, [
    { seek: 0.2 },
    ...(['pointerenter', 'pointerdown', 'pointermove', 'pointercancel', 'pointerleave'] as const).map(pointerEvent => ({
      pointerEvent, pointerType: 'touch' as const, advance: 0.1,
    })),
  ]);
  const stock = await reference(page, run);
  for (const [i, row] of run.entries()) {
    expect(phase(row)).toBeCloseTo(row.entry.trackTime, 10);
    expect(row.target).toEqual({ x: 0, y: 0 });
    expect(row.offsets.backdrop.x).toBeCloseTo(2 * Math.sin(Math.PI * row.entry.trackTime), 8);
    checkPose(row, stock[i], `automatic touch frame ${i}`);
  }
});

test('quick re-entry starts at the current release rate and preserves the offset through the loop seam', async ({ page }) => {
  const duration = (await readReport()).camera!.tracks.idle.compiled_duration;
  const beforeRelease = transitionFrames + 3;
  const reentry = beforeRelease + 3;
  const start = duration - 0.29;
  const run = await trace(page, opts, [
    { seek: start }, enter, ...frames(transitionFrames + 1),
    leave, ...frames(3), enter, ...frames(transitionFrames),
    leave, ...frames(transitionFrames + 18),
  ]);
  const afterReentry = reentry + 1;
  expect(phase(run[afterReentry])).toBeCloseTo(phase(run[reentry]), 10);
  checkRates(run.slice(beforeRelease, reentry + 1), easedRate);
  checkRates(run.slice(afterReentry, afterReentry + transitionFrames + 1), u => easedRate(3 / transitionFrames) * (1 - easedRate(u)));
  const firstSceneWrap = run.findIndex(row => phase(row) >= duration);
  const firstPlayerWrap = run.findIndex(row => row.entry.trackTime >= duration);
  expect(firstPlayerWrap).toBeGreaterThan(0);
  expect(firstSceneWrap).toBeGreaterThan(firstPlayerWrap);
  expect(phase(run[firstSceneWrap]) - phase(run[firstSceneWrap - 1])).toBeGreaterThan(0);
  expect(phase(run[firstSceneWrap]) - phase(run[firstSceneWrap - 1])).toBeLessThanOrEqual(dt + 1e-10);
  expect(run[firstPlayerWrap].entry.animationTime).toBeLessThan(dt);
  const stock = await reference(page, run);
  run.forEach((row, i) => checkPose(row, stock[i], `loop frame ${i}`));
  const before = stock[firstSceneWrap - 1].slots.find(slot => slot.name === 'backdrop')!.points;
  const after = stock[firstSceneWrap].slots.find(slot => slot.name === 'backdrop')!.points;
  expect(maxDelta(unshifted(run[firstSceneWrap], 'backdrop'), unshifted(run[firstSceneWrap - 1], 'backdrop')))
    .toBeLessThanOrEqual(maxDelta(before, after) + 0.002);
});

test('freezes while paused and reanchors on seek, replay, take and mode changes', async ({ page }) => {
  const idle = { animation: 'idle', loop: true };
  const run = await trace(page, opts, [
    { seek: 0.25 }, enter, ...frames(transitionFrames + 3), leave, ...frames(transitionFrames + 2),
    { timeScale: 0.5, advance: 0.1 }, { pause: true, advance: 0.4 },
    { pause: false, advance: 0.1 }, { timeScale: 1, seek: 0.72 },
    enter, { advance: 0.3 }, leave, { advance: 0.3 }, { play: idle },
    enter, { advance: 0.3 }, { camera: 'fixed' }, { camera: 'parallax' },
    { play: { animation: 'shot', loop: false }, ...leave, advance: 0.2 }, { play: idle, advance: 0.1 },
  ]);
  const [scaled, paused, resumed, sought, , lagForReplay, , , replayed, , lagForMode, fixed, parallax, shot, changedBack] = run.slice(-15);
  const beforeScale = run.at(-16)!;
  expect(phase(scaled) - phase(beforeScale)).toBeCloseTo(0.05, 10);
  expect(scaled.entry.trackTime - scaled.handoff.phase!).toBeGreaterThan(0.15);
  expect(phase(paused)).toBe(phase(scaled));
  expect(paused.entry.trackTime).toBe(scaled.entry.trackTime);
  expect(paused.pixel).toEqual(scaled.pixel);
  expect(phase(resumed) - phase(paused)).toBeCloseTo(0.05, 10);
  expect(phase(sought)).toBeCloseTo(0.72, 10);
  expect(lagForReplay.entry.trackTime - phase(lagForReplay)).toBeGreaterThan(0.1);
  expect(phase(replayed)).toBe(0);
  expect(lagForMode.entry.trackTime - phase(lagForMode)).toBeGreaterThan(0.1);
  expect(fixed).toMatchObject({ mode: 'fixed', handoff: { behavior: 'additive', phase: null } });
  expect(phase(parallax)).toBeCloseTo(parallax.entry.trackTime, 10);
  expect(shot).toMatchObject({ entry: { animation: 'shot', loop: false }, handoff: { behavior: 'refused', phase: null } });
  expect(refusalReason(shot)).toMatch(/loop/i);
  expect(changedBack.entry.animation).toBe('idle');
  expect(phase(changedBack)).toBeCloseTo(0.1, 10);
  const reset = [paused, sought, replayed, fixed, parallax, shot, changedBack];
  const stock = await reference(page, reset);
  reset.forEach((row, i) => checkPose(row, stock[i], `reset frame ${i}`));
});

test('clears hover on leave during a refused take with legacy slots', async ({ page }) => {
  const [, inside, refused, left, idle] = await trace(page, { ...opts, legacySlots: true }, [
    { seek: 0.2 }, enter, { play: { animation: 'shot', loop: false } }, leave,
    { play: { animation: 'idle', loop: true }, advance: 0.4 },
  ]);
  expect(inside.handoff.behavior).toBe('hold');
  expect(refused.handoff.behavior).toBe('refused');
  expect(left.handoff.behavior).toBe('refused');
  expect(phase(idle)).toBeCloseTo(idle.entry.trackTime, 10);
});

test('keeps a caller-cleared adjustment disabled without a scene declaration', async ({ page }) => {
  const report = await readReport();
  const { scene_driven: _owned, ...legacy } = report;
  const source = await plantReport(page, 'legacy-caller-adjust', legacy);
  const [initial, cleared, replayed] = await trace(page, { ...opts, ...source, pointerTurn: true }, [
    {}, { externalAdjust: false, ...enter, advance: 0.4 },
    { play: { animation: 'idle', loop: true }, advance: 0.1 },
  ]);
  expect(initial.hasAdjust).toBe(true);
  expect(cleared.hasAdjust).toBe(false);
  expect(replayed.hasAdjust).toBe(false);
  expect(replayed.poser).toBe('runtime');
});

test('holds immediately after a seek or replay while the pointer is inside', async ({ page }) => {
  const [, , sought, soughtAfter, replayed, replayedAfter] = await trace(page, opts, [
    { advance: 0.2 }, enter, { seek: 0.7 }, { advance: 0.3 },
    { play: { animation: 'idle', loop: true } }, { advance: 0.3 },
  ]);
  expect(phase(sought)).toBeCloseTo(0.7, 10);
  expect(phase(soughtAfter)).toBe(phase(sought));
  expect(phase(replayed)).toBe(0);
  expect(phase(replayedAfter)).toBe(0);
});

test('moves the view and backdrop together across a shared float32 step', async ({ page }) => {
  const report = await readReport();
  const model = JSON.parse(await readFile(join(fixtureRoot, 'scene-hold', 'skeleton.model.json'), 'utf8'));
  const idle = model.animations.find((row: { name: string }) => row.name === 'idle');
  const backdrop = idle.bones.find((row: { name: string }) => row.name === 'backdrop');
  const t = 0.32;
  backdrop.timelines[0].keys = [
    { time: 0, x: 0, y: 0, curve: 'stepped' }, { time: t, x: 3, y: 0, curve: 'stepped' }, { time: 4, x: 0, y: 0 },
  ];
  const body = JSON.stringify(model);
  const modelUrl = `${prefix}/owned/shared-step.model.json`;
  await page.route(`${origin}${modelUrl}`, route => route.fulfill({ body, contentType: 'application/json' }));
  const camera = report.camera!;
  const keyed = { ...report, camera: { ...camera, model_sha256: createHash('sha256').update(body).digest('hex'),
    tracks: { ...camera.tracks, idle: { ...camera.tracks.idle, keys: [
      { t: 0, pan: [0, 0], zoom: 1, curve: 'stepped' }, { t, pan: [5, 0], zoom: 1, curve: 'stepped' },
      { t: 4, pan: [0, 0], zoom: 1 },
    ] } } } };
  const source = await plantReport(page, 'shared-step', keyed);
  const stored = Math.fround(t);
  const gap = (t + stored) / 2;
  expect(stored).toBeLessThan(gap);
  expect(gap).toBeLessThan(t);
  const [before, between, after] = await trace(page, { ...opts, ...source, modelUrl, maxDisplacement: { x: 0, y: 0 } }, [
    { seek: stored - 1e-9 }, { seek: gap }, { seek: t + 1e-9 },
  ]);
  expect(phase(between)).toBeCloseTo(gap, 13);
  expect(between.bones.backdrop[0] - before.bones.backdrop[0]).toBeCloseTo(3, 5);
  expect(unshifted(between, 'backdrop')[0] - unshifted(before, 'backdrop')[0]).toBeCloseTo(-2, 5);
  close(unshifted(between, 'backdrop'), unshifted(after, 'backdrop'), 'shared step settled');
});

test('measures the stock row-13 hazard of mixing a held view and live backdrop', async ({ page }) => {
  const oldReport = await readReport('scene-camera/eased');
  expect(oldReport.scene_driven).toBeUndefined();
  const row = oldReport.camera!.tracks.idle.frames[13];
  expect(row.compiled_time).toBe(13 / 12);
  const { held, mixed } = await page.evaluate(args => (window as SceneHoldWindow).sceneHoldTest.measureRow13Hazard(args.source, args.at),
    { source: eased, at: row.compiled_time });
  expect(held.outsideBacking).toBe(0);
  expect(held.pixel.opaque).toBe(256 * 256);
  expect(mixed.outsideBacking).toBeCloseTo(0.673, 2);
  expect(mixed.pixel.opaque).toBeLessThan(held.pixel.opaque);
});

test('resolves a stepped camera key by its producer-mapped compiled boundary', async ({ page }) => {
  const original = await readReport('scene-camera/eased');
  const { camera } = original;
  expect(camera).toBeDefined();
  const shot = camera!.tracks.shot;
  const authoredKey = 0.32;
  const keyed = {
    ...original,
    camera: { ...camera, tracks: { shot: { ...shot, keys: [
      { t: 0, pan: [0, 0], zoom: 1, curve: 'stepped' },
      { t: authoredKey, pan: [15, 0], zoom: 1 },
      { t: 0.73, pan: [15, 0], zoom: 1 },
    ] } } },
  };
  const boundary = authoredKey / 0.73 * shot.compiled_duration;
  expect(boundary / shot.compiled_duration * 0.73).toBeLessThan(authoredKey);
  const [before, exact, after] = await page.evaluate(args =>
    (window as SceneHoldWindow).sceneHoldTest.sampleCompiledKey(args.source, args.report, 'shot', args.seconds),
  { source: eased, report: keyed, seconds: [boundary - Number.EPSILON, boundary, boundary + Number.EPSILON] });
  expect(before?.pan[0]).toBe(0);
  expect(exact).toMatchObject({ authoredSeconds: authoredKey, pan: [15, 0] });
  expect(after?.pan[0]).toBe(15);
});

test('restores stock posing after leaving Parallax and refuses an external adjustment during hold', async ({ page }) => {
  const [fixed, entered, refused, restored, replayed] = await trace(page, { ...opts, camera: 'fixed' }, [
    { seek: 0.2 }, { camera: 'parallax' }, { externalAdjust: true, advance: 0.2 },
    { externalAdjust: false }, { camera: 'fixed', play: { animation: 'idle', loop: true } },
  ]);
  expect(fixed.poser).toBe('runtime');
  expect(entered.handoff.behavior).toBe('hold');
  expect(refusalReason(refused)).toMatch(/external player local adjustment/);
  close(refused.bones.backdrop, [0.4 / 1.07 * 6 + 1, -0.4 / 1.07 * 4], 'external local adjustment');
  expect(restored.handoff.behavior).toBe('hold');
  const [, , playedAfterFixed] = await trace(page, opts, [
    { seek: 0.2 }, { camera: 'fixed' }, { play: { animation: 'idle', loop: true } },
  ]);
  expect(replayed.handoff.behavior).toBe('additive');
  expect(playedAfterFixed.poser).toBe('runtime');
});

test('names unsupported, malformed and unresolved addresses and keeps drawing additively', async ({ page }) => {
  const report = await readReport();
  const { scene_driven: _owned, ...old } = report;
  const legacy = await plantReport(page, 'no-ownership', old);
  const actions = [{ seek: 0.2 }, enter, { advance: 0.23 }, { advance: 0.23 }];
  const baseline = await trace(page, { ...opts, ...legacy }, actions);
  expect(baseline.at(-1)!.offsets.backdrop.x).toBeGreaterThan(2);
  expect(maxDelta(unshifted(baseline[0], 'backdrop'), unshifted(baseline.at(-1)!, 'backdrop'))).toBeGreaterThan(1);
  const addresses = [
    'bone backdrop.inherit', 'slot backdrop.rgb', 'ik arm', 'transform follow', 'path travel.position',
    'physics sway.mix', 'slider actor:body_turn.mix', 'deform default/actor:torso/actor:torso',
    'sequence default/actor:torso/actor:torso', 'drawOrder', 'bone back%2fdrop.translate',
    'bone absent.translate', 'bone backdrop.rotate',
  ];
  for (const [i, address] of addresses.entries()) {
    const changed = structuredClone(report);
    changed.scene_driven!.idle.timelines.push(address);
    changed.scene_driven!.idle.timelines.sort();
    const plant = await plantReport(page, `address-${i}`, changed);
    const actual = await trace(page, { ...opts, ...plant }, actions);
    actual.forEach((row, index) => {
      expect(row, address).toMatchObject({ mode: 'parallax', refusal: null, handoff: { behavior: 'refused', phase: null } });
      expect(refusalReason(row), address).toContain(address);
      expect(row.draw, address).toEqual(baseline[index].draw);
      expect(row.pixel, address).toEqual(baseline[index].pixel);
    });
  }
});

test('refuses a live backdrop dependency and both directions of a view declaration mismatch', async ({ page }) => {
  const report = await readReport();
  const undeclared = structuredClone(report);
  undeclared.scene_driven!.idle.timelines = undeclared.scene_driven!.idle.timelines.filter(address => address !== 'bone backdrop.translate');
  const absentView = structuredClone(report);
  absentView.scene_driven!.idle.view = false;
  const missingKeys = structuredClone(report);
  delete missingKeys.camera!.tracks.idle;
  for (const [name, plant, reason, bakedPlates] of [
    ['live-backdrop', undeclared, /backdrop.*live.*translate/i, false],
    ['unowned-view', absentView, /view.*keyed camera/i, false],
    ['missing-view', missingKeys, /view.*keyed camera/i, true],
  ] as const) {
    const source = await plantReport(page, name, plant);
    const [row] = (await trace(page, { ...opts, ...source, bakedPlates, maxDisplacement: { x: 2, y: 0 } }, [
      { seek: 0.2 }, enter, { advance: 0.3 }, { advance: 0.3 },
    ])).slice(-1);
    expect(row).toMatchObject({ mode: 'parallax', refusal: null, handoff: { behavior: 'refused', phase: null },
      pixel: { opaque: 128 * 128 } });
    expect(refusalReason(row)).toMatch(reason);
    expect(row.offsets.backdrop.x).toBeGreaterThan(0.5);
  }
});

test('retains Core precedence for scene-owned timelines on the same axis', async ({ page }) => {
  const path = join(fixtureRoot, 'scene-hold', 'skeleton.model.json');
  const model: { animations: { name: string; bones: { name: string; timelines: unknown[] }[] }[] } =
    JSON.parse(await readFile(path, 'utf8'));
  const parent = 'actor:placement';
  model.animations.find(row => row.name === 'idle')!.bones.find(row => row.name === parent)!.timelines.push({
    name: 'translatex', keys: [{ time: 0, value: 2 }, { time: 4, value: 6 }],
  });
  const body = JSON.stringify(model);
  const modelUrl = `${prefix}/owned/overlap.model.json`;
  await page.route(`${origin}${modelUrl}`, route => route.fulfill({ body, contentType: 'application/json' }));
  const input = await readReport();
  input.camera!.model_sha256 = createHash('sha256').update(body).digest('hex');
  const shared = await plantReport(page, 'mixed-axis', input);
  const [refused] = await trace(page, { ...opts, ...shared, modelUrl }, [{ seek: 0.2 }]);
  expect(refusalReason(refused)).toContain('translatex');
  input.scene_driven!.idle.timelines.push(`bone ${parent}.translatex`);
  const owned = await plantReport(page, 'owned-axis', input);
  const run = await trace(page, { ...opts, ...owned, modelUrl }, [
    { seek: 0.2 }, enter, { advance: 0.2 }, { advance: 0.2 },
  ]);
  const stock = await reference(page, run, { ...owned, modelUrl });
  run.forEach((row, i) => checkPose(row, stock[i], `overlapping scene axes ${i}`));
  expect(phase(run.at(-1)!)).toBeCloseTo(0.3, 10);
  close(run.at(-1)!.bones[parent], run.at(-2)!.bones[parent], 'held placement');
});

test('refuses Parallax at the same sampled margin with one backing pixel more excursion', async ({ page }) => {
  const report = await readReport();
  // This fixture has axis-aligned artwork apart from Core's near-zero cosine.
  // Measure the tightest horizontal edge from the actual Parts rows. The
  // centered take and camera report bytes are the same for both mounts.
  const margins = report.camera!.tracks.idle.frames.map(({ frame, view: [left, , right], backdrop_quad: q }) => ({
    frame, pixels: Math.min(left - Math.max(q[0][0], q[1][0]), Math.min(q[2][0], q[3][0]) - right) * 128 / (right - left),
  }));
  const limiting = margins.reduce((a, b) => a.pixels < b.pixels ? a : b);
  expect(limiting.frame).toBe(14);
  expect(limiting.pixels).toBeCloseTo(14.623, 2);
  const inside = { x: limiting.pixels - 1.001, y: 0 };
  const [admitted] = await trace(page, { ...opts, maxDisplacement: inside }, [{}]);
  const [refused] = await trace(page, { ...opts, maxDisplacement: { x: inside.x + 1, y: 0 } }, [{}]);
  expect(admitted).toMatchObject({ mode: 'parallax', refusal: null, handoff: { behavior: 'hold', phase: 0 } });
  expect(refused).toMatchObject({ mode: 'fixed', refusal: 'COMPOSED_BACKDROP_COVERAGE', pixel: admitted.pixel });
  expect(refused.refusalMessage).toContain(`sample ${limiting.frame}`);
  expect(refused.refusalMessage).toContain('edge guard');
});

async function tightBackdropReport(page: Page) {
  const report = await readReport();
  const sample = report.camera!.tracks.idle.frames[14];
  const [left, , right] = sample.view;
  // Tighten only the report's left edge witness. The model, artwork, digest,
  // camera keys, and all other coverage rows still come from the public fixture.
  const nearEdge = left - 0.001 * (right - left) / 128;
  for (const corner of sample.backdrop_quad.slice(0, 2)) corner[0] = nearEdge;
  return { source: await plantReport(page, 'near-zero-backdrop-margin', report), sample };
}

test('keeps the Parallax coverage refusal at a near-zero sampled backdrop margin with hover hold enabled', async ({ page }) => {
  const { source: tight, sample } = await tightBackdropReport(page);
  const options = { ...opts, hoverHold: true, maxDisplacement: { x: 0.125, y: 0 } };
  const [control] = await trace(page, options, [{}]);
  const [refused] = await trace(page, { ...options, ...tight }, [{}]);
  expect(control).toMatchObject({ mode: 'parallax', refusal: null, handoff: { behavior: 'hold', phase: 0 } });
  expect(refused).toMatchObject({ mode: 'fixed', refusal: 'COMPOSED_BACKDROP_COVERAGE', pixel: control.pixel });
  expect(refused.refusalMessage).toContain(`sample ${sample.frame}`);
  expect(refused.refusalMessage).toContain('left edge margin');
  expect(refused.refusalMessage).toContain('edge guard');
});

test('holds and resumes the authored scene in Fixed with zero pointer displacement', async ({ page }) => {
  const { source: tight } = await tightBackdropReport(page);
  const samples = (await readReport()).camera!.tracks.idle.frames;
  const outside = [{ seek: 1 }, ...frames(3)];
  const heldSteps = 18;
  const entered = outside.length;
  const braked = entered + transitionFrames;
  const held = braked + heldSteps;
  const left = held + 1;
  const resumed = left + transitionFrames + 3;
  const run = await trace(page, { ...opts, ...tight, camera: 'fixed', hoverHold: true, maxDisplacement: { x: 0.125, y: 0 } }, [
    ...outside, enter, ...frames(transitionFrames),
    { pointerEvent: 'pointermove', pointer: { x: 0.1, y: 0.2 }, advance: dt }, ...frames(heldSteps - 1),
    leave, ...frames(transitionFrames + 3),
  ]);

  // Report frames are 12 fps coverage samples. The scene clock is continuous,
  // so log the nearest report row separately from the 60 Hz trace index.
  const nearestFrame = (time: number) => samples.reduce((nearest, sample) =>
    Math.abs(sample.compiled_time - time) < Math.abs(nearest.compiled_time - time) ? sample : nearest).frame;
  const checkpoints = [entered - 1, entered, braked, held, left, resumed].map(traceFrame => {
    const row = run[traceFrame];
    const sceneTime = phase(row);
    return { traceFrame, sceneTime: Number(sceneTime.toFixed(6)), sceneSample: nearestFrame(sceneTime),
      liveTime: Number(row.entry.trackTime.toFixed(6)), liveSample: nearestFrame(row.entry.trackTime) };
  });
  console.log('[scene-hold fixed] ' + JSON.stringify(checkpoints));
  expect(checkpoints.map(row => row.sceneSample)).toEqual([13, 13, 14, 14, 14, 16]);
  expect(checkpoints.map(row => row.liveSample)).toEqual([13, 13, 15, 19, 19, 22]);

  const stock = await reference(page, run, tight);
  for (const [i, row] of run.entries()) {
    expect(row).toMatchObject({ mode: 'fixed', refusal: null, pixel: { opaque: 128 * 128 }, offsets: {
      backdrop: { x: 0, y: 0 }, figure: { x: 0, y: 0 }, foreground: { x: 0, y: 0 },
    } });
    checkPose(row, stock[i], `fixed frame ${i}`);
    if (i > 0 && i !== entered && i !== left) {
      expect(row.entry.trackTime - run[i - 1].entry.trackTime).toBeCloseTo(dt, 10);
    }
  }
  for (const row of run.slice(0, entered + 1)) expect(phase(row)).toBeCloseTo(row.entry.trackTime, 10);
  checkRates(run.slice(entered, braked + 1), u => 1 - easedRate(u));
  for (const row of run.slice(braked + 1, left + 1)) {
    expect(phase(row)).toBeCloseTo(phase(run[braked]), 10);
    close(unshifted(row, 'backdrop'), unshifted(run[braked], 'backdrop'), 'fixed held backdrop');
  }
  expect(maxDelta(run[braked].bones['actor:body_ctl'], run[held].bones['actor:body_ctl'])).toBeGreaterThan(0.001);
  checkRates(run.slice(left, left + transitionFrames + 1), easedRate);
  expect(phase(run[resumed]) - phase(run[resumed - 1])).toBeCloseTo(dt, 10);
  expect(maxDelta(unshifted(run[held], 'backdrop'), unshifted(run[resumed], 'backdrop'))).toBeGreaterThan(0.1);
});

test('throws when Pan explicitly requests hover hold', async ({ page }) => {
  await expect(trace(page, { ...opts, camera: 'pan', hoverHold: true }, [{}]))
    .rejects.toThrow('COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE');
});

test('names the missing scene ownership when Fixed explicitly requests hover hold', async ({ page }) => {
  const report = await readReport();
  const { scene_driven: _ownership, ...withoutOwnership } = report;
  const missing = await plantReport(page, 'fixed-no-scene-ownership', withoutOwnership);
  report.scene_driven!.idle.timelines = report.scene_driven!.idle.timelines.filter(address => address !== 'bone backdrop.translate');
  const incomplete = await plantReport(page, 'fixed-no-backdrop-ownership', report);
  const options = { ...opts, camera: 'fixed', hoverHold: true } as const;
  await expect(trace(page, { ...options, ...missing }, [{}]))
    .rejects.toThrow(/COMPOSED_HOVER_HOLD_UNAVAILABLE:.*scene_driven/i);
  await expect(trace(page, { ...options, ...incomplete }, [{}]))
    .rejects.toThrow(/COMPOSED_HOVER_HOLD_UNAVAILABLE:.*backdrop.*translate/i);
});

test('disables the scene clock in Parallax when hover hold is false', async ({ page }) => {
  const run = await trace(page, { ...opts, hoverHold: false }, [
    { seek: 0.2 }, enter, ...frames(transitionFrames + 6), leave, ...frames(transitionFrames + 3),
  ]);
  const stock = await reference(page, run);
  for (const [i, row] of run.entries()) {
    expect(row).toMatchObject({ mode: 'parallax', refusal: null, handoff: { behavior: 'additive', phase: null } });
    checkPose(row, stock[i], `parallax without hover hold frame ${i}`);
  }
  const braked = run[1 + transitionFrames];
  const inside = run[1 + transitionFrames + 6];
  expect(inside.entry.trackTime - braked.entry.trackTime).toBeCloseTo(6 * dt, 10);
  expect(maxDelta(unshifted(braked, 'backdrop'), unshifted(inside, 'backdrop'))).toBeGreaterThan(0.1);
  expect(inside.offsets.backdrop.x).toBeGreaterThan(2);
});

test('keeps /1 and /2 legacy behavior, Fixed and Pan against same-model controls', async ({ page }) => {
  const report = await readReport();
  const { scene_driven: _owned, camera: _camera, ...withoutCamera } = report;
  const oldV1 = { ...withoutCamera, spec: 'spine-parts-scene-report/1' };
  const old = await plantReport(page, 'legacy-v1', oldV1);
  const poseOnly = await plantReport(page, 'pose-only-v1', {
    ...oldV1, scene_driven: { idle: { view: false, timelines: report.scene_driven!.idle.timelines } },
  });
  const actions = [{ seek: 0.2 }, enter, { advance: 0.23 }, { advance: 0.23 }, leave, { advance: 0.3 }];
  const legacyOptions = { ...opts, bakedPlates: true, maxDisplacement: { x: 2, y: 0 } };
  const plain = await trace(page, { ...legacyOptions, sceneReportUrl: undefined }, actions);
  const oldTrace = await trace(page, { ...legacyOptions, ...old }, actions);
  expect(oldTrace).toEqual(plain);
  const declined = await trace(page, { ...legacyOptions, ...poseOnly }, actions);
  declined.forEach((row, i) => {
    const { handoff, ...render } = row;
    expect(handoff).toMatchObject({ behavior: 'refused', phase: null });
    expect(refusalReason(row)).toMatch(/report \/1|view/i);
    const { handoff: _additive, ...baseline } = plain[i];
    expect(render).toEqual(baseline);
  });

  const oldV2 = await plantReport(page, 'legacy-v2', { ...withoutCamera, camera: report.camera });
  const additive = await trace(page, { ...opts, ...oldV2 }, actions);
  const stock = await reference(page, additive);
  additive.forEach((row, i) => {
    expect(row.handoff).toEqual({ behavior: 'additive', phase: null });
    checkPose(row, stock[i], `legacy /2 frame ${i}`);
  });
  expect(additive[3].offsets.backdrop.x).toBeGreaterThan(2);
  for (const camera of ['fixed', 'pan'] as const) {
    const actual = await trace(page, { ...opts, camera }, actions);
    const baseline = await trace(page, { ...opts, ...oldV2, camera }, actions);
    expect(actual).toEqual(baseline);
    expect(actual[3].mode).toBe(camera);
    expect(Math.abs(actual[3].offsets.backdrop.x)).toBeGreaterThanOrEqual(camera === 'pan' ? 2 : 0);
    if (camera === 'fixed') expect(actual[3].offsets.backdrop.x).toBe(0);
  }
});

test('gives the pointer a bound dial while keeping its authored scene or life phase underneath', async ({ page }) => {
  const path = join(fixtureRoot, 'scene-hold', 'skeleton.model.json');
  const model: { animations: { name: string; bones: unknown[] }[] } = JSON.parse(await readFile(path, 'utf8'));
  const dial = 'actor:body_yaw_dial';
  model.animations.find(row => row.name === 'idle')!.bones.push({ name: dial, timelines: [{ name: 'rotate', keys: [
    { time: 0, value: -6 }, { time: 2, value: 6 }, { time: 4, value: -6 },
  ] }] });
  const body = JSON.stringify(model);
  const modelUrl = `${prefix}/owned/dial.model.json`;
  await page.route(`${origin}${modelUrl}`, route => route.fulfill({ body, contentType: 'application/json' }));
  const character = await readReport();
  character.camera!.model_sha256 = createHash('sha256').update(body).digest('hex');
  const scene = structuredClone(character);
  scene.scene_driven!.idle.timelines = [...scene.scene_driven!.idle.timelines, `bone ${dial}.rotate`].sort();
  const characterSource = await plantReport(page, 'character-dial', character);
  const sceneSource = await plantReport(page, 'scene-dial', scene);
  const actions = [{ seek: 0.4 }, enter, { advance: 0.2 }, { advance: 0.4 }, leave, { advance: 0.2 }];
  const run = (options: Options) => trace(page, { ...options, modelUrl }, actions);
  const sceneTrace = await run({ ...opts, ...sceneSource, pointerTurn: true });
  const characterTrace = await run({ ...opts, ...characterSource, pointerTurn: true });
  const noPointerTurn = await run({ ...opts, ...sceneSource });
  const authoredRotation = (time: number) => -6 + 6 * time;
  const dialUnderPointer = (row: Frame) => {
    const value = row.turns.find(turn => turn.axis === 'body');
    if (!value) throw new Error('Expected the fixture body-turn slider');
    return value;
  };
  const held = 3, released = 5;
  for (const [i, row] of sceneTrace.entries()) {
    expect(dialUnderPointer(row).baked).toBeCloseTo(authoredRotation(phase(row)), 5);
    expect(dialUnderPointer(characterTrace[i]).baked).toBeCloseTo(authoredRotation(characterTrace[i].entry.trackTime), 5);
    expect(noPointerTurn[i].dialRotation).toBeCloseTo(authoredRotation(phase(noPointerTurn[i])), 5);
  }
  for (const run of [sceneTrace, characterTrace]) {
    const { baked, value, pointer } = dialUnderPointer(run[held]);
    expect(value).toBeCloseTo(pointer, 8);
    expect(Math.abs(baked - value)).toBeGreaterThan(2);
    expect(dialUnderPointer(run[released]).value).toBe(dialUnderPointer(run[released]).baked);
  }
  expect(maxDelta(unshifted(sceneTrace[held], 'actor:torso'), unshifted(noPointerTurn[held], 'actor:torso'))).toBeGreaterThan(0.1);
});

const phaseZoom = 16 / 15;
const phaseHalfTravel = 20;
const swing = (time: number) => 1 - Math.abs(2 - time);
const repeatedCycles = 9;
const repeatedPeriod = 10 / 3;
const keysPerCycle = 16;
const segmentsPerArc = keysPerCycle / 2;
const repeatedDuration = repeatedCycles * repeatedPeriod;
const repeatedPan = { x: 12, y: 10 };
const repeatedForegroundX = 7;
// Accumulate each cycle's authored key times from its sequential cycle origin.
const repeatedTimes = (() => {
  const times: number[] = [];
  let cycleStart = 0;
  for (let cycle = 0; cycle < repeatedCycles; cycle++, cycleStart += repeatedPeriod) {
    let time = cycleStart;
    for (let key = 0; key < keysPerCycle; key++, time += repeatedPeriod / keysPerCycle) times.push(time);
  }
  return [...times, repeatedDuration];
})();
const repeatedReportTimes = repeatedTimes.map(time => Number(time.toFixed(6)));
// Compare six-decimal report times to the float32 at or below each authored
// model time. If mapping an otherwise shared key to compiled seconds splits
// it by double roundoff, store the preceding float32 to keep the knots distinct.
const repeatedModelTimes = (() => {
  const stored = new Float32Array(1);
  const bits = new Uint32Array(stored.buffer);
  return repeatedTimes.map((time, i) => {
    const reportTime = repeatedReportTimes[i];
    const mappedReportTime = reportTime / repeatedDuration * repeatedDuration;
    stored[0] = time;
    if (stored[0] > time || (stored[0] === reportTime && mappedReportTime !== reportTime)) bits[0]--;
    return stored[0];
  });
})();
const latePeak = (repeatedCycles - 2) * keysPerCycle + segmentsPerArc;
const bumpPeak = segmentsPerArc;
const channelFloor = 1e-5;
const repeatedTimeQuantum = 2 ** (Math.floor(Math.log2(repeatedDuration)) - 23) + 1e-6;
const twiceRepeatedTimeQuantum = 2 * repeatedTimeQuantum;
const bumpSpan = Math.min(
  repeatedModelTimes[bumpPeak] - repeatedModelTimes[bumpPeak - 1],
  repeatedModelTimes[bumpPeak + 1] - repeatedModelTimes[bumpPeak],
);
// With zero neighbours the steepest adjacent slope is bump / bumpSpan.
// Solve bump = 2 * (channelFloor + (bump / bumpSpan) * 2Q).
const foregroundBump = Math.fround(2 * channelFloor / (1 - 2 * twiceRepeatedTimeQuantum / bumpSpan));
type PhaseVariant = 'symmetric' | 'disagreeing-arcs' | 'off-grid-rotation' | 'curve-reversal'
  | 'repeated' | 'repeated-disagreeing-channel' | 'repeated-short-cycle';

function repeatedCameraKeys(shortCycle = false) {
  return repeatedReportTimes.map((time, i) => {
    const knot = i % keysPerCycle;
    const distance = Math.min(knot, keysPerCycle - knot);
    const value = distance === segmentsPerArc / 2 ? 0 : -Math.cos(Math.PI * distance / segmentsPerArc);
    return {
      time,
      value: shortCycle && i === latePeak ? 0.9 : value,
    };
  });
}

function linearSample(keys: readonly { time: number; value: number }[], time: number) {
  const next = keys.findIndex(key => key.time > time);
  if (next === 0) return keys[0].value;
  if (next === -1) return keys[keys.length - 1].value;
  const a = keys[next - 1], b = keys[next];
  return a.value + (b.value - a.value) * ((time - a.time) / (b.time - a.time));
}

// Derive test-only pairs from the public Parts/Core fixture. Reuse its image
// page and life tracks. Generate the camera keys and 12 Hz rows for the new
// swing, then bind its exact model bytes. The original Parts pair stays intact.
async function plantPhaseFixture(page: Page, variant: PhaseVariant = 'symmetric') {
  type BoneKeys = { name: string; timelines: { name: string; keys: unknown[] }[] };
  const model: { animations: { name: string; duration: number; bones: BoneKeys[] }[] } =
    JSON.parse(await readFile(join(fixtureRoot, 'scene-hold', 'skeleton.model.json'), 'utf8'));
  const idle = model.animations.find(row => row.name === 'idle')!;
  const bone = (name: string) => idle.bones.find(row => row.name === name)!;
  const repeated = variant.startsWith('repeated');
  const duration = repeated ? repeatedDuration : idle.duration;
  const cameraKeys = repeated ? repeatedCameraKeys(variant === 'repeated-short-cycle')
    : [0, 2, 4].map(time => ({ time, value: swing(time) }));
  const modelKeys = repeated ? cameraKeys.map(({ value }, i) => ({ time: repeatedModelTimes[i], value })) : cameraKeys;
  idle.duration = duration;
  const panTravel = repeated ? repeatedPan : { x: phaseHalfTravel, y: 19 };
  const backdropX = modelKeys.map(({ time, value }) => ({
    time: Math.fround(time), value: Math.fround(2 * value),
  }));
  for (const [name, x, y] of [
    ['backdrop', 2, 0], ['foreground', repeated ? repeatedForegroundX : 3, 0], ['actor:placement', 5, -4],
  ] as const) {
    bone(name).timelines = [{
      name: 'translate',
      keys: modelKeys.map(({ time, value }, i) => ({
        time, x: x * value,
        y: variant === 'repeated-disagreeing-channel' && name === 'foreground' && i === bumpPeak ? foregroundBump : y * value,
      })),
    }];
  }
  const report = await readReport();
  if (variant === 'disagreeing-arcs') {
    // The asymmetry exists only between two report rows on the return arc.
    bone('foreground').timelines[0].keys = [0, 2, 3, 3 + 1 / 32, 3 + 1 / 16, 4]
      .map(time => ({ time, x: 3 * swing(time), y: time === 3 + 1 / 32 ? 2 : 0 }));
  }
  if (variant === 'off-grid-rotation') {
    // Bump once on each arc at the same x, between the seam and its adjacent
    // rows. Every sampled backdrop quad still agrees with the symmetric case.
    bone('backdrop').timelines.push({
      name: 'rotate',
      keys: [0, 1 / 32, 1 / 16, 4 - 1 / 16, 4 - 1 / 32, 4]
        .map(time => ({ time, value: time === 1 / 32 || time === 4 - 1 / 32 ? 1 : 0 })),
    });
    report.scene_driven!.idle.timelines.push('bone backdrop.rotate');
    report.scene_driven!.idle.timelines.sort();
  }
  const body = JSON.stringify(model);
  const modelUrl = `${prefix}/owned/${variant}.model.json`;
  await page.route(`${origin}${modelUrl}`, route => route.fulfill({ body, contentType: 'application/json' }));
  const camera = report.camera!;
  const stockQuad = camera.tracks.idle.frames[0].backdrop_quad;
  const keys: { t: number; pan: number[]; zoom: number; curve?: number[] }[] =
    cameraKeys.map(({ time: t, value }) => ({ t, pan: [panTravel.x * value, panTravel.y * value], zoom: phaseZoom }));
  if (variant === 'curve-reversal') {
    // The rising key interval stays inside the global range but reverses
    // direction in its interior. A key-endpoint-only check would miss it.
    keys[0].curve = [0.5, 45, 1.5, -45, 0.5, 42.75, 1.5, -42.75, 0.5, 0.9375, 1.5, 0.9375];
  }
  const sampleTimes = repeated ? Array.from({ length: duration * 12 + 1 }, (_, frame) => {
    const authored_time = frame / 12;
    return { frame, authored_time, compiled_time: authored_time / duration * duration };
  }) : camera.tracks.idle.frames;
  const coverageRows = sampleTimes.map(({ frame, compiled_time, authored_time }) => {
    const progress = repeated ? linearSample(cameraKeys, authored_time) : swing(compiled_time);
    const pan = [panTravel.x * progress, panTravel.y * progress];
    const [x, y] = pan.map(value => 64 + value);
    const view = [x - 60, y - 60, x + 60, y + 60];
    const offset = repeated ? linearSample(backdropX, compiled_time) : 2 * progress;
    const backdrop_quad = stockQuad.map(([a, b]) => [a + offset, b]);
    return { frame, compiled_time, authored_time, pan, zoom: phaseZoom, view, backdrop_quad };
  });
  camera.model_sha256 = createHash('sha256').update(body).digest('hex');
  const generated = { ...report, idle_duration: duration, camera: { ...camera,
    tracks: { ...camera.tracks, idle: { ...camera.tracks.idle, duration, compiled_duration: duration, keys, frames: coverageRows } },
  } };
  if (variant === 'curve-reversal') {
    const samples = await page.evaluate(args => (window as SceneHoldWindow).sceneHoldTest.sampleCompiledKey(
      args.input, args.report, 'idle', args.seconds,
    ), { input: { ...authored, modelUrl }, report: generated, seconds: coverageRows.map(row => row.compiled_time) });
    coverageRows.forEach((row, i) => {
      const sample = samples[i];
      if (!sample) throw new Error(`Expected the curved camera at row ${i}`);
      const { viewWorld: { x, y, width, height }, pan, zoom } = sample;
      row.pan = [...pan];
      row.zoom = zoom;
      row.view = [64 + x, 128 - y - height, 64 + x + width, 128 - y];
    });
  }
  return { ...await plantReport(page, variant, generated), modelUrl };
}

function displayedView(row: Frame) {
  if (!row.view) throw new Error('Expected a projected view in the pointer phase trace');
  return row.view;
}

function backdropMargin(row: Frame) {
  const points = unshifted(row, 'backdrop');
  const { width, height } = row.draw;
  const corners = [[0, 0], [width, 0], [width, height], [0, height]];
  return Math.min(...corners.flatMap(([x, y]) => corners.map((_, edge) => {
    const i = 2 * edge, j = (i + 2) % points.length;
    const dx = points[j] - points[i], dy = points[j + 1] - points[i + 1];
    return (dx * (y - points[i + 1]) - dy * (x - points[i])) / Math.hypot(dx, dy);
  })));
}

function checkPhaseView(row: Frame, time: number, x: number, pan = { x: phaseHalfTravel, y: 19 }) {
  expect(phase(row)).toBeCloseTo(time, 7);
  const view = displayedView(row);
  expect(view.x).toBeCloseTo(x, 7);
  expect(view.y).toBeCloseTo(64 - pan.y * x / pan.x, 7);
  expect(view.zoom).toBeCloseTo(phaseZoom, 10);
}

test('pointer scene phase draws left, centre, right and off-grid poses at the exact minimum zoom', async ({ page }) => {
  const input = await plantPhaseFixture(page);
  const parallax = { ...opts, ...input, maxDisplacement: { x: 0.5, y: 0 } };
  const [refused] = await trace(page, parallax, [{}]);
  expect(refused).toMatchObject({ mode: 'fixed', refusal: 'COMPOSED_BACKDROP_COVERAGE' });
  expect(refused.refusalMessage).toMatch(/edge guard/);

  const pointer = (x: number, y: number) => ({ pointerEvent: 'pointermove', pointer: { x, y }, advance: 1.5 } as const);
  const run = await trace(page, { ...parallax, ...phaseOpts }, [
    { seek: 0.25 }, { ...pointer(0, 0.5), ...enter }, pointer(0.5, 0.1), pointer(0.5, 0.9),
    pointer(1, 0.5), pointer(39 / 128, 0.5),
  ]);
  const [, left, centre, sameX, right, offGrid] = run;
  checkPhaseView(left, 0, -20);
  checkPhaseView(centre, 1, 0);
  checkPhaseView(sameX, 1, 0);
  checkPhaseView(right, 2, 20);
  checkPhaseView(offGrid, 0.609375, -7.8125);
  expect(Math.abs(phase(offGrid) * 12 - Math.round(phase(offGrid) * 12))).toBeGreaterThan(0.3);
  // Both vertical extremes touch the quad. A lower zoom expands both axes
  // and exposes an edge, even with the pointer excursion set to zero.
  expect(backdropMargin(left)).toBeCloseTo(0, 7);
  expect(backdropMargin(right)).toBeCloseTo(0, 7);
  expect(backdropMargin(offGrid)).toBeGreaterThan(10);
  close(sameX.bones['actor:placement'], centre.bones['actor:placement'], 'pointer y ignored');
  expect(maxDelta(sameX.bones['actor:body_ctl'], centre.bones['actor:body_ctl'])).toBeGreaterThan(0.01);
  const stock = await reference(page, run, input);
  run.forEach((row, i) => {
    expect(row).toMatchObject({ mode: 'fixed', refusal: null, pixel: { opaque: 128 * 128 }, offsets: {
      backdrop: { x: 0, y: 0 }, figure: { x: 0, y: 0 }, foreground: { x: 0, y: 0 },
    } });
    expect(row.entry.trackTime).toBeCloseTo(0.25 + 1.5 * i, 10);
    checkPose(row, stock[i], `pointer scene pose ${i}`);
  });
  console.log('[pointer scene phase extrema] ' + JSON.stringify([left, centre, right, offGrid].map(row => ({
    phase: phase(row), ...displayedView(row), margin: backdropMargin(row),
  }))));
});

test('pointer scene phase enters with exponential view motion and releases without catching up', async ({ page }) => {
  const input = await plantPhaseFixture(page);
  const options = { ...opts, ...input, ...phaseOpts };
  // Simulated 60 Hz. All times below are input clock times.
  const approach = 90, release = 12;
  const run = await trace(page, options, [
    { seek: 0 }, { ...enter, pointer: { x: 1, y: 0.25 } }, ...frames(approach),
    leave, ...frames(release),
  ]);
  const start = run[0], entered = run[1], approached = run[approach + 1], left = run[approach + 2];
  expect(entered.draw.slots).toEqual(start.draw.slots);
  expect(entered.pixel).toEqual(start.pixel);
  expect(left.draw.slots).toEqual(approached.draw.slots);
  expect(left.pixel).toEqual(approached.pixel);
  expect(phase(left)).toBe(phase(approached));
  const normalizedSnap = 0.00001, timeConstant = 0.12;
  const crossing = run.slice(1, approach + 2);
  const firstAt95 = crossing.findIndex(row => displayedView(row).x >= 18);
  const firstAtEnd = crossing.findIndex(row => displayedView(row).x >= 20 - 1e-8);
  let entryMaxDelta = 0;
  crossing.forEach((row, i) => {
    const remaining = 2 * Math.exp(-i * dt / timeConstant);
    const x = remaining <= normalizedSnap ? 20 : 20 - 20 * remaining;
    expect(displayedView(row).x, `entry view x ${i}`).toBeCloseTo(x, 7);
    if (i > 0) entryMaxDelta = Math.max(entryMaxDelta, displayedView(row).x - displayedView(crossing[i - 1]).x);
  });
  expect(firstAt95).toBe(Math.ceil(-Math.log(0.05) * timeConstant / dt));
  expect(firstAtEnd).toBe(Math.ceil(Math.log(2 / normalizedSnap) * timeConstant / dt));
  expect(entryMaxDelta).toBeCloseTo(40 * (1 - Math.exp(-dt / timeConstant)), 7);

  const returning = run.slice(approach + 2);
  const rampFrames = timeConstant / dt;
  const rampEnd = Math.ceil(rampFrames);
  checkRates(returning.slice(0, rampEnd), easedRate, rampFrames);
  expect(phase(returning[rampEnd]) - phase(left)).toBeCloseTo(rampEnd * dt - timeConstant / 2, 10);
  const releaseDeltas = returning.slice(1).map((row, i) => displayedView(returning[i]).x - displayedView(row).x);
  const releaseMaxDelta = Math.max(...releaseDeltas);
  const authoredMaxDelta = phaseHalfTravel * dt;
  expect(releaseMaxDelta).toBeCloseTo(authoredMaxDelta, 7);
  for (const [i, row] of run.entries()) {
    expect(row.pixel.opaque, `raster coverage frame ${i}`).toBe(128 * 128);
    expect(backdropMargin(row), `projected quad frame ${i}`).toBeGreaterThanOrEqual(-1e-7);
    if (i > 0 && i !== 1 && i !== approach + 2) {
      expect(row.entry.trackTime - run[i - 1].entry.trackTime, `life clock frame ${i}`).toBeCloseTo(dt, 10);
    }
  }
  const resumed = returning.at(-1)!;
  expect(phase(resumed)).toBeCloseTo(2 + release * dt - timeConstant / 2, 10);
  expect(resumed.entry.trackTime).toBeCloseTo((approach + release) * dt, 10);
  console.log('[pointer scene phase motion] ' + JSON.stringify({
    firstAt95, firstAtEnd, secondsTo95: firstAt95 * dt, secondsToEnd: firstAtEnd * dt,
    entryMaxDelta, releaseMaxDelta, authoredMaxDelta,
  }));
});

test('pointer scene phase chooses the closer return arc and resumes forward across the seam', async ({ page }) => {
  const input = await plantPhaseFixture(page);
  const transitionMs = 200;
  const [, centre, left, released, resumed, partial, releasedEarly, resumedEarly] =
    await trace(page, { ...opts, ...input, ...phaseOpts, transitionMs }, [
      { seek: 2.8 }, { ...enter, pointer: { x: 0.5, y: 0.5 }, advance: 2.5 },
      { pointerEvent: 'pointermove', pointer: { x: 0, y: 0.5 }, advance: 2.5 },
      leave, { advance: 0.3 },
      { ...enter, pointer: { x: 1, y: 0.5 }, advance: 0.025 }, leave, { advance: 0.3 },
    ]);
  checkPhaseView(centre, 3, 0);
  checkPhaseView(left, 4, -20);
  checkPhaseView(released, 4, -20);
  checkPhaseView(resumed, 4.2, -16);
  expect(resumed.entry.trackTime).toBeCloseTo(8.1, 10);
  const partialX = 20 - 36 * Math.exp(-0.025 / (transitionMs / 1000));
  const partialPhase = 4 + (partialX + 20) / 20;
  checkPhaseView(partial, partialPhase, partialX);
  checkPhaseView(releasedEarly, partialPhase, partialX);
  checkPhaseView(resumedEarly, partialPhase + 0.2, partialX + 4);
});

test('nine quantized sine swings mount, draw the same-x poses and release within each cycle', async ({ page }) => {
  const input = await plantPhaseFixture(page, 'repeated');
  const transitionMs = 20;
  const options = { ...opts, ...input, ...phaseOpts, transitionMs };
  const pointer = (x: number) => ({ pointerEvent: 'pointermove', pointer: { x, y: 0.5 }, advance: 0.3 } as const);
  // Re-seek inside the first rising arc for each target. Parking at the left
  // seam makes the ending return arc a valid nearest branch for the next move.
  const targets = [0, 0.5, 1];
  const compare = targets.flatMap(x => [{ seek: 0.25 }, { ...pointer(x), ...enter }, leave]);

  const cameraKeys = repeatedCameraKeys();
  const maxKeyDrift = Math.max(...cameraKeys.map(({ time }, i) => Math.abs(time - repeatedModelTimes[i])));
  expect(maxKeyDrift).toBeGreaterThan(1.6e-6);
  expect(maxKeyDrift).toBeLessThan(2e-6);
  const cycles = Array.from({ length: repeatedCycles }, (_, i) => {
    const peak = i * keysPerCycle + segmentsPerArc;
    return {
      start: cameraKeys[peak].time + 0.4,
      centre: cameraKeys[peak + segmentsPerArc / 2].time,
      end: cameraKeys[peak + segmentsPerArc].time,
    };
  });
  const run = await trace(page, options, [
    ...compare,
    ...cycles.flatMap(({ start }) => [
      { seek: start }, { ...enter, pointer: { x: 0.5, y: 0.5 } }, pointer(0.5),
      leave, { advance: 0.2 }, { advance: 0.1 },
    ]),
  ]);
  const stock = await reference(page, run, input);
  for (const [i, row] of run.entries()) {
    expect(row).toMatchObject({ mode: 'fixed', refusal: null, sameRigPlayer: true, pixel: { opaque: 128 * 128 } });
    expect(backdropMargin(row)).toBeGreaterThan(8);
    checkPose(row, stock[i], `sine swing pose frame ${i}`);
  }
  for (const [i, target] of targets.entries()) {
    const row = run[i * 3 + 1];
    const progress = 2 * target - 1;
    const knot = i * segmentsPerArc / 2;
    checkPhaseView(row, cameraKeys[knot].time, repeatedPan.x * progress, repeatedPan);
    expect(row.entry.trackTime).toBeCloseTo(0.55, 10);
    close(row.bones['actor:placement'], [5 * progress, -4 * progress], `placement at pointer ${target}`, 2e-5);
    close(row.bones.foreground, [repeatedForegroundX * progress, 0], `foreground at pointer ${target}`, 2e-5);
  }

  const returnX = (time: number) => repeatedPan.x * linearSample(cameraKeys, time);
  for (const [i, { start, centre, end }] of cycles.entries()) {
    const offset = compare.length + i * 6;
    const [outside, entered, centred, released, resumed, forward] = run.slice(offset, offset + 6);
    checkPhaseView(outside, start, returnX(start), repeatedPan);
    checkPhaseView(entered, start, returnX(start), repeatedPan);
    expect(entered.draw.slots).toEqual(outside.draw.slots);
    expect(entered.pixel).toEqual(outside.pixel);
    checkPhaseView(centred, centre, 0, repeatedPan);
    checkPhaseView(released, centre, 0, repeatedPan);
    expect(released.draw.slots).toEqual(centred.draw.slots);
    expect(released.pixel).toEqual(centred.pixel);
    const resumedAt = centre + 0.2 - transitionMs / 2000;
    checkPhaseView(resumed, resumedAt, returnX(resumedAt), repeatedPan);
    checkPhaseView(forward, resumedAt + 0.1, returnX(resumedAt + 0.1), repeatedPan);
    expect(phase(resumed)).toBeGreaterThan(phase(released));
    expect(phase(forward)).toBeGreaterThan(phase(resumed));
    expect(phase(forward)).toBeLessThan(end);
    expect(displayedView(forward).x).toBeLessThan(displayedView(resumed).x);
  }
});

test('pointer scene phase names a channel that disagrees in just one swing', async ({ page }) => {
  const input = await plantPhaseFixture(page, 'repeated-disagreeing-channel');
  const error = await trace(page, { ...opts, ...input, ...phaseOpts }, [{}]).catch((error: unknown) => error);
  expect(error).toBeInstanceOf(Error);
  const { message } = error as Error;
  expect(message).toContain('COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE:');
  const number = /(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/.source;
  const diagnostic = message.match(new RegExp([
    /view-centre x /, /\. foreground\.y values /, / and /, /, difference /, /, allowed tolerance /,
  ].map(field => field.source + number).join('')));
  expect(diagnostic, message).not.toBeNull();
  const [x, first, second, diff, tolerance] = diagnostic!.slice(1).map(Number);
  const [zero, bumped] = [first, second].sort((a, b) => a - b);
  const localBound = channelFloor + foregroundBump / bumpSpan * twiceRepeatedTimeQuantum;
  expect(Math.abs(x - repeatedPan.x)).toBeLessThan(1e-4);
  expect(zero).toBe(0);
  // The first offending union knot can be just below the peak's x.
  expect(Math.abs(bumped - foregroundBump)).toBeLessThan(3e-10);
  expect(diff).toBeCloseTo(bumped - zero, 13);
  expect(tolerance).toBeCloseTo(localBound, 12);
  expect(diff / tolerance).toBeCloseTo(2, 4);
});

test('pointer scene phase names a swing that stops short of the common extremum', async ({ page }) => {
  const input = await plantPhaseFixture(page, 'repeated-short-cycle');
  await expect(trace(page, { ...opts, ...input, ...phaseOpts }, [{}]))
    .rejects.toThrow(/COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE:.*(?:extrem|range|reach|stops short)/i);
});

test('pointer scene phase refuses the original public stepped camera', async ({ page }) => {
  await expect(trace(page, { ...opts, ...phaseOpts }, [{}]))
    .rejects.toThrow(/COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE:.*step/i);
});

test('pointer scene phase refuses a reversal inside a camera Bézier interval', async ({ page }) => {
  const input = await plantPhaseFixture(page, 'curve-reversal');
  const report: Report = await page.evaluate(async url => (await fetch(url)).json(), input.sceneReportUrl);
  const samples = report.camera!.tracks.idle.frames.map(({ view: [left, , right] }) => (left + right) / 2 - 64);
  expect(samples[0]).toBe(-20);
  expect(samples[24]).toBe(20);
  expect(Math.min(...samples)).toBe(-20);
  expect(Math.max(...samples)).toBe(20);
  expect(samples[9]).toBeGreaterThan(samples[15]);
  await expect(trace(page, { ...opts, ...input, ...phaseOpts }, [{}]))
    .rejects.toThrow(/COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE:.*(?:monoton|revers|slope|arc)/i);
});

test('pointer scene phase refuses an owned channel that disagrees between the arcs at an off-grid knot', async ({ page }) => {
  const input = await plantPhaseFixture(page, 'disagreeing-arcs');
  await expect(trace(page, { ...opts, ...input, ...phaseOpts }, [{}]))
    .rejects.toThrow(/COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE:.*(?:disagree|differs?|same x)/i);
});

test('pointer scene phase refuses symmetric backdrop rotation hidden between report rows', async ({ page }) => {
  const input = await plantPhaseFixture(page, 'off-grid-rotation');
  await expect(trace(page, { ...opts, ...input, ...phaseOpts }, [{}]))
    .rejects.toThrow(/COMPOSED_POINTER_SCENE_PHASE_UNVERIFIED_COVERAGE:.*(?:rotate|rotation|translat)/i);
});

test('pointer scene phase names incompatible camera and hover-hold requests', async ({ page }) => {
  const input = await plantPhaseFixture(page);
  for (const camera of ['parallax', 'pan'] as const) {
    await expect(trace(page, { ...opts, ...input, ...phaseOpts, camera }, [{}]))
      .rejects.toThrow('COMPOSED_POINTER_SCENE_PHASE_UNSUPPORTED_MODE');
  }
  await expect(trace(page, { ...opts, ...input, ...phaseOpts, hoverHold: true }, [{}]))
    .rejects.toThrow('COMPOSED_POINTER_SCENE_PHASE_CONFLICT');
});
