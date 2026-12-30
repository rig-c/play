import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  type Options, type Frame, origin, prefix, fixtureRoot, opts, dt, transitionFrames, frames, enter, leave,
  maxDelta, readReport, plantReport, trace, reference, close, phase, refusalReason, unshifted, checkPose,
  easedRate, checkRates,
} from './harness.js';

export function registerModes() {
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
}
