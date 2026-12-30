import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import { type SceneHoldWindow } from '../scene-camera-harness.js';

type Probe = SceneHoldWindow['sceneHoldTest'];
export type Options = Parameters<Probe['trace']>[0];
type Action = Parameters<Probe['trace']>[1][number];
export type Frame = Awaited<ReturnType<Probe['trace']>>[number];
type Reference = Awaited<ReturnType<Probe['reference']>>[number];
type Declaration = { view: boolean; timelines: string[] };
type Sample = { frame: number; authored_time: number; compiled_time: number; view: number[]; backdrop_quad: number[][] };
export type Report = {
  spec: string;
  scene_driven?: Record<string, Declaration>;
  camera?: { model_sha256: string; tracks: Record<string, { compiled_duration: number; frames: Sample[] }> };
};

export const origin = 'http://127.0.0.1:37143';
export const prefix = '/scene-hold';
export const fixtureRoot = 'tests/fixtures';
const source = (name: string) => ({ modelUrl: `${prefix}/${name}/skeleton.model.json`, sceneReportUrl: `${prefix}/${name}/report.json` });
export const authored = source('owned');
export const eased = source('eased');
export const phaseOpts = { camera: 'fixed', pointerScenePhase: 'horizontal' } as const;
export const opts = { ...authored, animation: 'idle', loop: true, camera: 'parallax', pointerTurn: false,
  maxDisplacement: { x: 8, y: 0 } } as const;
export const dt = 1 / 60;
export const transitionFrames = 12;
export const frames = (count: number, step = dt): Action[] => Array.from({ length: count }, () => ({ advance: step }));
export const enter = { pointerEvent: 'pointerenter' } as const;
export const leave = { pointerEvent: 'pointerleave' } as const;
export const maxDelta = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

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

export function registerHarness() {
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
}

export const readReport = async (fixture = 'scene-hold'): Promise<Report> =>
  JSON.parse(await readFile(join(fixtureRoot, fixture, 'report.json'), 'utf8'));

export async function plantReport(page: Page, name: string, report: Report) {
  const sceneReportUrl = `${prefix}/plants/${name}.json`;
  await page.route(`${origin}${sceneReportUrl}`, route => route.fulfill({ json: report }));
  return { ...authored, sceneReportUrl };
}

export function trace(page: Page, options: Options, actions: Action[]) {
  return page.evaluate(args => (window as SceneHoldWindow).sceneHoldTest.trace(args.options, args.actions), { options, actions });
}

export function reference(page: Page, rows: Frame[], source = authored) {
  const clocks = rows.map(({ entry, handoff }) => {
    if (entry.animation === null) throw new Error('Expected an active animation on track 0');
    return { animation: entry.animation, loop: entry.loop, poseTime: entry.trackTime, sceneTime: handoff.phase ?? entry.animationTime };
  });
  return page.evaluate(args => (window as SceneHoldWindow).sceneHoldTest.reference(args.source, args.clocks), { source, clocks });
}

export function close(actual: number[], expected: number[], label: string, tolerance = 0.001) {
  expect(actual, label).toHaveLength(expected.length);
  expect(maxDelta(actual, expected), label).toBeLessThanOrEqual(tolerance);
}

export function phase(row: Frame) {
  expect(row.handoff.behavior).toBe('hold');
  if (row.handoff.phase === null || !Number.isFinite(row.handoff.phase)) throw new Error('Expected a finite scene phase');
  return row.handoff.phase;
}

export function refusalReason({ handoff }: Frame) {
  if (handoff.behavior !== 'refused') throw new Error(`Expected a refusal, received ${handoff.behavior}`);
  return handoff.reason;
}

export function unshifted(row: Frame, name: string) {
  const slot = row.draw.slots.find(slot => slot.name === name);
  if (!slot) throw new Error(`Missing drawn slot ${name}`);
  const shift = row.offsets[name.startsWith('actor:') ? 'figure' : name];
  return slot.points.map((value, i) => value - (i % 2 === 0 ? shift.x : shift.y));
}

export function checkPose(row: Frame, expected: Pick<Reference, 'slots' | 'bones'>, label: string, tolerance = 0.001) {
  expect(row.draw.slots.map(slot => slot.name), label).toEqual(expected.slots.map(slot => slot.name));
  for (const slot of expected.slots) close(unshifted(row, slot.name), slot.points, `${label} drawn ${slot.name}`, tolerance);
  for (const [name, origin] of Object.entries(expected.bones)) close(row.bones[name], origin, `${label} world ${name}`, tolerance);
}

export const easedRate = (u: number) => u * u * (3 - 2 * u);
export function checkRates(rows: Frame[], rate: (u: number) => number, progress = transitionFrames) {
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
