import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { type SceneHoldWindow } from '../scene-camera-harness.js';
import {
  origin, prefix, fixtureRoot, eased, opts, enter, maxDelta, readReport, plantReport, trace, reference,
  close, phase, refusalReason, unshifted, checkPose,
} from './harness.js';

export function registerOwnership() {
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
}
