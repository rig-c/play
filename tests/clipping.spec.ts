import { expect, test } from '@playwright/test';
import { captureFloor, capturesOf, report } from './clipping/capture';
import { maskMetrics } from './clipping/mask';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
});

test("part mask: the rig's own clip covers exactly the slots in its range", async ({ page }) => {
  const result = await page.evaluate(() => window.rigPlayHarness.clipPartMaskProbe());

  // The scene is the one the invariant and parity suites already use: the
  // figure test rig's `mask` animation, its clip authored in rigc's format.
  expect(result.startSlot).toBe('clip');
  expect(result.endSlot).toBe('head');
  expect(result.inRangeSlots.length).toBeGreaterThan(5);
  expect(result.outOfRangeSlots.length).toBeGreaterThan(5);
  expect(result.counters.clipCount).toBe(1);
  expect(result.counters.clipSkipCount).toBe(0);
  // A part mask is not the whole-skeleton case: the root is untouched.
  expect(result.rootClipPath).toBe('');

  // Range discipline, read off the DOM of the full render: every drawn element
  // the clip covers carries a clip-path, and no element outside it does.
  const drawn = result.elements.filter((e) => e.visible);
  const insideClipped = drawn.filter((e) => e.inRange && e.clipPath !== '');
  const insideBare = drawn.filter((e) => e.inRange && e.clipPath === '');
  const outsideClipped = drawn.filter((e) => !e.inRange && e.clipPath !== '');
  expect(insideClipped.length).toBeGreaterThan(5);
  expect(insideBare.map((e) => e.slot)).toEqual([]);
  expect(outsideClipped.map((e) => e.slot)).toEqual([]);
  expect(drawn.some((e) => !e.inRange)).toBe(true);

  const [clipped, unclipped] = await capturesOf(page, result.clipped, result.unclipped);
  const m = await maskMetrics(page, clipped, unclipped, result.clipped, result.polygon, false);
  await report('part mask (figure mask)', m, clipped, unclipped);

  // Not vacuous: something is drawn, and the clip visibly removes part of it.
  //
  // Alone in this file, this cell's polygon is the rig's own part mask over a
  // walking pose, so how much it removes is a property of the rig and the
  // pose, not of the renderer. The guard is therefore a proportion rather than
  // a pixel count: it says what it always meant — the clip takes a substantial
  // bite out of what was drawn. Every cell around it clips the setup pose and
  // keeps its absolute numbers.
  expect(m.content).toBeGreaterThan(5000);
  expect(m.cutPixels).toBeGreaterThan(m.content / 4);
  // The residue is the rim, and only the rim.
  // The two absolute claims: the clip removed everything outside it, and kept
  // everything inside it. Neither is a comparison of two rasterizations.
  expect(m.contentOutsideClip).toBe(0);
  expect(m.contentMissingInsideClip).toBe(0);
});

test('rigid tier: a tilted clip over rotated <img> matrices', async ({ page }) => {
  const result = await page.evaluate(() => window.rigPlayHarness.clipRigidProbe());

  expect(result.counters.clipCount).toBe(1);
  expect(result.counters.clipSkipCount).toBe(0);
  // Rotated and scaled elements are what makes this the inverse-matrix test:
  // on an axis-aligned unit matrix a missing inverse would be invisible.
  expect(result.rotatedOrScaled).toBeGreaterThan(5);
  expect(result.clippedSlots.length).toBeGreaterThan(5);
  expect(result.unclippedSlots).toEqual([]);
  // The end slot lies ahead, so the clip is per element, not on the root.
  expect(result.rootClipPath).toBe('');

  const [clipped, unclipped] = await capturesOf(page, result.clipped, result.unclipped);

  // Measured first, because it is what the cell's tolerance is made of: the
  // control is clipped by a polygon that removes nothing, so it differs from
  // the unclipped capture only in that its elements CARRY a clip-path. That
  // difference is the rasterizer's, not the geometry's.
  const control = await page
    .locator(`#${result.control.id}`)
    .screenshot({ omitBackground: true });
  const floor = await captureFloor(page, unclipped, control);
  console.log(
    `[clipping] ${test.info().project.name} rigid tier control ` +
      `(clip-path present but clipping nothing, vs no clip-path): ` +
      `rawBad=${floor.rawBad}, shift-tolerant bad=${floor.bad}, maxDelta=${floor.maxDelta}`,
  );

  const m = await maskMetrics(page, clipped, unclipped, result.clipped, result.polygon, false);
  await report('rigid tier (tilted quad over the figure)', m, clipped, unclipped);

  expect(m.content).toBeGreaterThan(5000);
  expect(m.cutPixels).toBeGreaterThan(2000);
  // The two absolute claims: the clip removed everything outside it, and kept
  // everything inside it. Neither is a comparison of two rasterizations.
  expect(m.contentOutsideClip).toBe(0);
  expect(m.contentMissingInsideClip).toBe(0);
});

test('whole-skeleton clip: one clip-path on the root, and the root style given back', async ({
  page,
}) => {
  const result = await page.evaluate(() => window.rigPlayHarness.clipRootProbe());

  expect(result.counters.clipCount).toBe(1);
  expect(result.counters.clipSkipCount).toBe(0);
  // The fast path is what ran: the root carries the polygon and no element
  // carries anything. Both halves matter — the two are never applied together.
  expect(result.rootClipPath).toMatch(/^polygon\(/);
  expect(result.elementsWithClipPath).toBe(0);
  expect(result.drawnElements).toBeGreaterThan(5);
  // One write for the root, none for the elements.
  expect(result.counters.clipWriteCount).toBe(1);

  // The root belongs to the caller: its inline clip-path is borrowed, not taken.
  const contract = result.styleContract;
  expect(contract.duringClip).toMatch(/^polygon\(/);
  expect(contract.afterClipEnds).toBe(contract.before);
  expect(contract.duringSecondClip).toMatch(/^polygon\(/);
  expect(contract.afterDispose).toBe(contract.before);

  const [clipped, unclipped] = await capturesOf(page, result.clipped, result.unclipped);
  const m = await maskMetrics(page, clipped, unclipped, result.clipped, result.polygon, false);
  await report('whole-skeleton clip (root fast path)', m, clipped, unclipped);

  expect(m.content).toBeGreaterThan(5000);
  expect(m.cutPixels).toBeGreaterThan(2000);
  // The two absolute claims: the clip removed everything outside it, and kept
  // everything inside it. Neither is a comparison of two rasterizations.
  expect(m.contentOutsideClip).toBe(0);
  expect(m.contentMissingInsideClip).toBe(0);
});

test('inverse clip: even-odd against the element box keeps what is outside', async ({ page }) => {
  const result = await page.evaluate(() => window.rigPlayHarness.clipInverseProbe());

  // The rig's attachment says `inverse: true`, and the frame's clip has to say
  // so too — the flag arrived through the build and the adapter, or the
  // assertions below would be about an ordinary clip.
  expect(result.inverse).toBe(true);
  expect(result.counters.clipCount).toBe(1);
  expect(result.counters.clipSkipCount).toBe(0);
  expect(result.elementsWithClipPath).toBeGreaterThan(5);
  // Two rings — the element's box and the polygon — which `polygon()` cannot
  // carry, so an inverse clip is a two-subpath `path()` with the even-odd
  // rule. Engines re-serialize an inline clip-path their own way, so match the
  // shape rather than the exact spacing the renderer wrote.
  expect(result.sampleClipPath).toMatch(/^path\(\s*evenodd[,\s]/);
  expect(result.sampleClipPath).toMatch(/M.*Z.*M.*Z/s);
  // An inverse clip is excluded from the root fast path: the outer ring has to
  // be the element's own box, and the root is a 0×0 origin element.
  expect(result.rootClipPath).toBe('');

  const [clipped, unclipped] = await capturesOf(page, result.clipped, result.unclipped);
  const m = await maskMetrics(page, clipped, unclipped, result.clipped, result.polygon, true);
  await report('inverse clip (even-odd)', m, clipped, unclipped);

  expect(m.content).toBeGreaterThan(5000);
  expect(m.cutPixels).toBeGreaterThan(2000);
  // The two absolute claims: the clip removed everything outside it, and kept
  // everything inside it. Neither is a comparison of two rasterizations.
  expect(m.contentOutsideClip).toBe(0);
  expect(m.contentMissingInsideClip).toBe(0);
});

test('clip-paths are written on change only', async ({ page }) => {
  const result = await page.evaluate(() => window.rigPlayHarness.clipCountersProbe());

  const covered = result.inRangeElements;
  expect(covered).toBeGreaterThan(5);

  // First frame pays for the sweep; a pose and a polygon that did not move pay
  // nothing at all. This is the headline claim of the write cache.
  expect(result.firstRender.clipWriteCount).toBeGreaterThanOrEqual(covered);
  expect(result.secondRender.clipWriteCount).toBe(0);
  expect(result.secondRender.changedSlots).toEqual([]);
  expect(result.secondRender.elementsWithClipPath).toBe(covered);

  // Move the polygon and every covered element's local polygon moves with it.
  expect(result.polygonMoved.clipWriteCount).toBe(covered);
  expect(result.polygonMoved.changedSlots.length).toBe(covered);

  // Nudge one bone and exactly one element's local polygon changes — the other
  // covered elements hold still and are not rewritten.
  expect(result.oneSlotMoved.clipWriteCount).toBe(1);
  expect(result.oneSlotMoved.changedSlots).toEqual([result.movedSlot]);
});

test('clipping = false counts the clip and leaves no clip-path behind', async ({ page }) => {
  const result = await page.evaluate(() => window.rigPlayHarness.clipCountersProbe());

  expect(result.disabled.clipCount).toBe(0);
  expect(result.disabled.clipSkipCount).toBe(1);
  expect(result.disabled.elementsWithClipPath).toBe(0);
  // Turning it off removes what was there rather than freezing it.
  expect(result.disabled.clipWriteCount).toBe(result.inRangeElements);

  // And turning it back on re-applies, with nothing else changed.
  expect(result.reEnabled.clipCount).toBe(1);
  expect(result.reEnabled.clipSkipCount).toBe(0);
  expect(result.reEnabled.elementsWithClipPath).toBe(result.inRangeElements);
});

test('a second clip met while one is active is ignored, as in the runtime', async ({ page }) => {
  const result = await page.evaluate(() => window.rigPlayHarness.clipCountersProbe());

  // The runtime's SkeletonClipping.clipStart opens with
  // `if (this.clipAttachment) return` — the second clip does not nest and does
  // not replace, it is dropped. Which slots a clip covers is decided where the
  // frame is read (the package's adapter, `clipCover`), so the renderer sees
  // one clip and applies it; the figure rig's `nested` case shows both clips
  // in the pose and the frame carries one.
  expect(result.nested.clipsIgnored).toBe(1);
  expect(result.nested.clipCount).toBe(1);
  expect(result.nested.clipSkipCount).toBe(0);
});
