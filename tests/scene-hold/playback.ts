import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  opts, dt, transitionFrames, frames, enter, leave, maxDelta, readReport, plantReport, trace, reference,
  close, phase, refusalReason, unshifted, checkPose, easedRate, checkRates,
} from './harness.js';

export function registerPlayback() {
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
}
