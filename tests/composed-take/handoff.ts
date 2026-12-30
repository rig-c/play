import { expect, type Page, test } from '@playwright/test';
import type { ComposedHarnessWindow } from '../composed-take-harness.js';
import { check, closePoint, poseDigest } from './checks.js';
import { fourPlaneModel, NAMED_IDS, SLOTS, STILL_PLANES, TRANSLATION_DIALS } from './fixtures.js';
import { type Backend, draw, freeze, mountNamed, open, ordinary, point, reset, state, tick } from './harness.js';

type DrawnOrder = Awaited<ReturnType<typeof draw>>['order'];

function float32Geometry(order: DrawnOrder) {
  return order.map(slot => ({ ...slot, coords: slot.coords.map(Math.fround) }));
}

function figureGeometry(order: DrawnOrder) {
  return float32Geometry(order.filter(row => (SLOTS.figure as readonly string[]).includes(row.slot)));
}

function bakedDials(time: number) {
  return TRANSLATION_DIALS.map(dial => 'baked' in dial ? dial.setup + time / 2 * dial.baked : dial.setup);
}

async function expectDials(page: Page, frame: DrawnOrder, time: number, expected: readonly number[], label: string) {
  const reading = await page.evaluate(({ time, dials }) => {
    const rig = (window as ComposedHarnessWindow).composedTest;
    return { locals: rig.dialLocals(dials), stock: rig.dialReference(time, dials) };
  }, { time, dials: TRANSLATION_DIALS.map(({ bone, channel }, index) => ({ bone, channel, value: expected[index] })) });
  expect(reading.locals.map(Math.fround), `${label} stored locals`).toEqual(expected.map(Math.fround));
  expect(figureGeometry(frame), `${label} rendered figure against ordinary player`).toEqual(figureGeometry(reading.stock));
}

function turnReadouts(page: Page) {
  return page.evaluate(() => (window as ComposedHarnessWindow).composedTest.turnReadouts());
}

export function registerHandoff(backend: Backend): void {
  test(check(10, 'centers on enter and returns to the live baked phase'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'live-physics');
    await mountNamed(page, backend, modelUrl, { transitionMs: 125 });
    await ordinary(page, backend, modelUrl);
    const bones = ['actor:body_ctl', 'actor:body_yaw_dial', 'actor:body'];
    const reference = async (frames: number) => {
      const check = await page.evaluate(({ frames, bones }) => {
        const rig = (window as ComposedHarnessWindow).composedTest;
        for (let i = 0; i < frames; i++) rig.tick(31.25);
        return { current: rig.livePose(bones), stock: rig.liveReference(frames, 31.25, bones) };
      }, { frames, bones });
      expect(check.current.trackTime, 'live source clock').toBe(check.stock.trackTime);
      expect(check.current.animationTime, 'live wrapped source clock').toBe(check.stock.animationTime);
      expect(poseDigest(check.current.bytes), 'live stock pose bytes through camera handoff').toBe(poseDigest(check.stock.bytes));
      expect(check.current.bones).toEqual(check.stock.bones);
      return check.current;
    };
    const source = () => page.evaluate(() => (window as ComposedHarnessWindow).composedTest.sourceGeometry());
    const setupAtStart = (await draw(page)).order;
    const start = await reference(0);
    const automatic = await reference(16);
    expect(automatic.trackTime).toBe(0.5);
    expect(automatic.bones[0].y).not.toBe(start.bones[0].y);
    expect(automatic.bones[1].rotationX).not.toBe(start.bones[1].rotationX);
    expect(Math.abs(automatic.bones[2].x - automatic.bones[0].x), 'physics moves the body off the controller origin').toBeGreaterThan(0.01);
    expect((await draw(page)).order, 'automatic preserves authored plate and figure geometry').toEqual(await source());

    await point(page, 2, -2, 'pointerenter');
    await point(page, 2, -2);
    await reference(2);
    const acquiring = await state(page);
    closePoint(acquiring.offsets.backdrop, { x: 0.5625 * 24 / 2, y: 0 }, 'enter blends the live backdrop toward center');
    closePoint(acquiring.offsets.tables, { x: 0.5625 * 28 / 2, y: 0 }, 'enter blends the live tables toward center');
    await reference(2);
    const centered = await draw(page);
    const centeredSource = await source();
    for (const index of [0, 1]) {
      expect(centered.order[index], 'center rendered before applying the pointer').toEqual(setupAtStart[index]);
      expect(centeredSource[index], 'baked source keeps running behind the center').not.toEqual(setupAtStart[index]);
    }
    expect(centered.order.slice(2), 'live figure and foreground remain in the composed frame').toEqual(centeredSource.slice(2));

    await reference(8);
    const tracking = await state(page);
    expect(tracking.trackTime).toBe(0.875);
    expect(tracking.cameraExcursion).toEqual({ x: 64, y: 0 });
    closePoint(tracking.cameraTarget, { x: 64, y: 0 }, 'positive horizontal pointer cap');
    const cameraX = 64 * (1 - Math.exp(-0.25 / 0.12));
    closePoint(tracking.offsets.backdrop, { x: 0.55 * cameraX, y: 0 }, 'pointer-only backdrop');
    closePoint(tracking.offsets.tables, { x: 0.55 * cameraX * 28 / 24, y: 0 }, 'pointer-only tables');
    closePoint(tracking.offsets.figure, { x: 0, y: 0 }, 'focal figure');

    await point(page, -2, 2);
    closePoint((await state(page)).cameraTarget, { x: -64, y: 0 }, 'negative horizontal pointer cap');

    await reset(page, 'pointerleave');
    await reference(2);
    const releasing = await state(page);
    closePoint(releasing.offsets.backdrop, { x: (tracking.offsets.backdrop.x + 0.9375 * 24) / 2, y: 0 }, 'leave blends toward the advancing backdrop');
    closePoint(releasing.offsets.tables, { x: (tracking.offsets.tables.x + 0.9375 * 28) / 2, y: 0 }, 'leave blends toward the advancing tables');
    const released = await reference(2);
    expect(released.trackTime).toBe(1);
    expect((await draw(page)).order, 'leave reaches the current baked phase').toEqual(await source());
    await reference(8);
    expect((await draw(page)).order, 'automatic keeps following the live baked phase').toEqual(await source());
  });

  test('#282 no-dial opt-in preserves the #278 handoff and pixels', async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'no-dials');
    const run = async (pointerTurn?: false) => {
      await mountNamed(page, backend, modelUrl, { pointerTurn, maxDisplacement: undefined, transitionMs: 125 });
      return page.evaluate(() => {
        const rig = (window as ComposedHarnessWindow).composedTest;
        const sample = (ms = 0) => ({ draw: rig.draw(ms), state: rig.state(), rgba: rig.renderedPixels() });
        for (let i = 0; i < 8; i++) rig.tick(62.5);
        const outside = sample();
        rig.point(1, 1, 'pointerenter');
        const entering = sample(62.5);
        const centered = sample(62.5);
        const hover = sample(62.5);
        rig.reset('pointerleave');
        const leaving = sample(62.5);
        const released = sample(62.5);
        return { outside, entering, centered, hover, leaving, released, reads: rig.turnReadouts() };
      });
    };
    const stock = await run(false);
    const actual = await run();
    expect(actual.reads).toEqual([]);
    for (const phase of ['outside', 'entering', 'centered', 'hover', 'leaving', 'released'] as const) {
      expect(actual[phase].state, phase).toEqual(stock[phase].state);
      expect(actual[phase].draw.backend, phase).toBe(backend);
      expect(float32Geometry(actual[phase].draw.order), phase).toEqual(float32Geometry(stock[phase].draw.order));
      expect(actual[phase].rgba === stock[phase].rgba, `${phase} exact RGBA`).toBe(true);
    }
    closePoint(stock.outside.state.offsets.backdrop, { x: 12, y: 0 }, '#278 baked plate');
    closePoint(stock.entering.state.offsets.backdrop, { x: 6.75, y: 0 }, '#278 acquisition midpoint');
    closePoint(stock.centered.state.offsets.backdrop, { x: 0, y: 0 }, '#278 acquisition endpoint');
    expect(stock.hover.state.cameraExcursion).toEqual({ x: 12.8, y: 12.8 });
    const hoverX = 0.55 * 12.8 * (1 - Math.exp(-0.0625 / 0.12));
    closePoint(stock.hover.state.offsets.backdrop, { x: hoverX, y: -hoverX }, '#278 tracking');
    closePoint(stock.leaving.state.offsets.backdrop, { x: (hoverX + 24 * 0.75) / 2, y: -hoverX / 2 }, '#278 release midpoint');
    closePoint(stock.released.state.offsets.backdrop, { x: 24 * 0.8125, y: 0 }, '#278 live release');
  });

  test('#282 reaches both ends of yaw, body and pitch without vertical camera motion', async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'turn-dials');
    await mountNamed(page, backend, modelUrl, { pointerTurn: undefined, transitionMs: 125, maxDisplacement: { x: 64, y: 8 } });
    await ordinary(page, backend, modelUrl);
    await freeze(page, 0.5);
    await point(page, 0, 0, 'pointerenter');
    const centered = await draw(page, 125);
    await expectDials(page, centered.order, 0.5, [0, 0, 0], 'stage center');

    for (const sign of [-1, 1]) {
      await point(page, sign, 0);
      const horizontal = await draw(page, 6000);
      await expectDials(page, horizontal.order, 0.5, [sign * 8, 0, sign * 32], 'horizontal edge');
      expect(await turnReadouts(page)).toHaveLength(3);
      expect(figureGeometry(horizontal.order)).not.toEqual(figureGeometry(centered.order));
      const camera = (await state(page)).offsets;
      closePoint(camera.backdrop, { x: sign * 0.55 * 64, y: 0 }, 'horizontal camera at edge');

      await point(page, sign, sign);
      const diagonal = await draw(page, 6000);
      await expectDials(page, diagonal.order, 0.5, [sign * 8, sign * 16, sign * 32], 'vertical edge at fixed X');
      expect(figureGeometry(diagonal.order)).not.toEqual(figureGeometry(horizontal.order));
      expect((await state(page)).offsets, 'vertical pointer leaves all camera offsets unchanged').toEqual(camera);
      const plates = (order: DrawnOrder) => float32Geometry(order.filter(row => !(SLOTS.figure as readonly string[]).includes(row.slot)));
      expect(plates(diagonal.order), 'vertical pointer leaves the drawn plates unchanged').toEqual(plates(horizontal.order));
    }
  });

  test('#282 clamps a dial mapping that exceeds its compiled range inside the stage', async ({ page }) => {
    await open(page, true);
    const modelUrl = await fourPlaneModel(page, 'turn-dials');
    await mountNamed(page, backend, modelUrl, { pointerTurn: undefined, transitionMs: 125 });
    await ordinary(page, backend, modelUrl);
    await freeze(page, 0.5);
    await point(page, 0, 0, 'pointerenter');
    await tick(page, 125);
    for (const [input, factor, clamped] of [[0.25, 0.5, false], [0.75, 1, true], [-0.75, -1, true]] as const) {
      await point(page, input, input);
      const expected = TRANSLATION_DIALS.map(dial => dial.range * factor);
      await expectDials(page, (await draw(page, 6000)).order, 0.5, expected, `mapping at ${input}`);
      const readouts = await turnReadouts(page);
      expect(readouts.map(row => row.clamped)).toEqual([clamped, clamped, clamped]);
      expect(readouts.map(row => Math.fround(row.pointer))).toEqual(expected.map(Math.fround));
    }
  });

  test('#282 blends the unkeyed setup local and returns to the advancing baked pose', async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'turn-dials');
    await mountNamed(page, backend, modelUrl, { pointerTurn: true, transitionMs: 125 });
    await ordinary(page, backend, modelUrl);
    for (let i = 0; i < 8; i++) await tick(page, 62.5);
    await expectDials(page, (await draw(page)).order, 0.5, bakedDials(0.5), 'automatic before enter');

    await point(page, 1, -1, 'pointerenter');
    const entering = await draw(page, 62.5);
    await expectDials(page, entering.order, 0.5625, bakedDials(0.5625).map(value => value / 2), 'halfway into hover');
    const enteringReadouts = await turnReadouts(page);
    expect(Math.fround(enteringReadouts.find(row => row.axis === 'pitch')!.baked), 'unkeyed baked pitch uses setup')
      .toBe(Math.fround(TRANSLATION_DIALS[1].setup));
    const centered = await draw(page, 62.5);
    await expectDials(page, centered.order, 0.625, [0, 0, 0], 'centered before tracking');
    const tracking = await draw(page, 62.5);
    const response = 1 - Math.exp(-0.0625 / 0.12);
    const target = [8 * response, -16 * response, 32 * response];
    await expectDials(page, tracking.order, 0.6875, target, 'tracking');

    await reset(page, 'pointerleave');
    const leaving = await draw(page, 62.5);
    await expectDials(page, leaving.order, 0.75, bakedDials(0.75).map((value, i) => (value + target[i]) / 2), 'halfway out of hover');
    const released = await draw(page, 62.5);
    expect((await state(page)).trackTime).toBe(0.8125);
    expect((await state(page)).refusal).toBeUndefined();
    await expectDials(page, released.order, 0.8125, bakedDials(0.8125), 'live release endpoint');
    await expectDials(page, (await draw(page, 62.5)).order, 0.875, bakedDials(0.875), 'automatic after release');
  });

  test(check(11, 'runs the 12-second horizontal still sweep even with touch input'), async ({ page }) => {
    const modelUrl = await fourPlaneModel(page, 'still');
    const run = async (touch: boolean) => {
      await mountNamed(page, backend, modelUrl, {
        planes: STILL_PLANES, autoSweep: { periodSeconds: 12, maxDisplacement: { x: 24, y: 0 } },
      });
      return page.evaluate(touch => {
        const rig = (window as ComposedHarnessWindow).composedTest;
        const ms = touch ? 31.25 : 62.5;
        const steps = 3000 / ms;
        const rows = [rig.state()];
        for (let i = 0; i < 4; i++) {
          if (touch) {
            rig.point(2, 2, 'pointerenter', 'touch');
            rig.point(-2, 2, 'pointermove', 'touch');
          }
          for (let step = 0; step < steps; step++) {
            if (touch && step === steps / 2) rig.reset(i % 2 ? 'pointercancel' : 'pointerleave', 'touch');
            rig.tick(ms);
          }
          rows.push(rig.state());
        }
        return rows;
      }, touch);
    };
    const plain = await run(false);
    const touch = await run(true);
    for (const [i, cameraX] of [0, 24, 0, -24, 0].entries()) {
      expect(plain[i].trackTime, 'still plates leave the figure clock running').toBe(i * 3);
      expect(touch[i].trackTime).toBe(i * 3);
      const shifts = { backdrop: 0.55 * cameraX, tables: 0.55 * cameraX * 28 / 24, figure: 0, foreground: -0.55 * cameraX };
      for (const id of NAMED_IDS) {
        closePoint(plain[i].offsets[id], { x: shifts[id], y: 0 }, `automatic sweep ${id} at ${i * 3}s`);
        closePoint(touch[i].offsets[id], plain[i].offsets[id], `touch stays automatic for ${id} at ${i * 3}s`);
      }
    }
  });
}
