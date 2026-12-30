import { expect, test } from '@playwright/test';
import {
  type Report, phaseOpts, opts, dt, frames, enter, leave, maxDelta, trace, reference, close, phase,
  checkPose, easedRate, checkRates,
} from './harness.js';
import {
  phaseHalfTravel, repeatedCycles, keysPerCycle, segmentsPerArc, repeatedPan, repeatedForegroundX,
  repeatedModelTimes, channelFloor, twiceRepeatedTimeQuantum, bumpSpan, foregroundBump, repeatedCameraKeys,
  linearSample, plantPhaseFixture, displayedView, backdropMargin, checkPhaseView,
} from './phase-fixture.js';

export function registerPhase() {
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
}
