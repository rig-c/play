import { expect, test, type Page } from '@playwright/test';

async function measureReuse(page: Page) {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
  return page.evaluate(() => window.rigPlayHarness.liveFrameReuseProbe());
}

test('live frame reuse walks once across advance and repeated borrows', async ({ page }) => {
  const { walkVisits, buffersReused } = await measureReuse(page);
  expect(walkVisits).toEqual([1, 1, 1]);
  expect(buffersReused).toBe(true);
});

test('live frame reuse refreshes every color component and expires checked leases', async ({ page }) => {
  const { color } = await measureReuse(page);
  expect(color.unchanged).toEqual([1, 1, 1, 1]);
  expect(color.leaseStillValid).toBe(true);
  expect(color.replaced).toEqual([0.75, 0.5, 0.25, 0.875]);
  expect(color.oldLeaseError).toContain('LIVE_FRAME_STALE');
  expect(color.edited).toEqual([
    [0.125, 0.5, 0.25, 0.875],
    [0.125, 0.25, 0.25, 0.875],
    [0.125, 0.25, 0.5, 0.875],
    [0.125, 0.25, 0.5, 0.625],
  ]);
  expect(color.sameGeneration).toBe(true);
});

test('live frame reuse follows allow-list and predicate setter swaps', async ({ page }) => {
  const { filterReads } = await measureReuse(page);
  expect(filterReads).toEqual([
    { slots: ['s'], generationDelta: 1 },
    { slots: ['r'], generationDelta: 2 },
    { slots: ['s'], generationDelta: 3 },
    { slots: ['r'], generationDelta: 4 },
    { slots: ['s', 'r'], generationDelta: 5 },
  ]);
});

test('live frame reuse reevaluates the same predicate on every borrow', async ({ page }) => {
  const { predicateReads } = await measureReuse(page);
  expect(predicateReads).toEqual([
    { slots: ['s'], calls: 2, sameGeneration: true, samePredicate: true },
    { slots: ['r'], calls: 4, sameGeneration: true, samePredicate: true },
    { slots: ['r'], calls: 6, sameGeneration: true, samePredicate: true },
  ]);
});

test('live frame reuse refreshes after an interrupted predicate with a nested borrow', async ({ page }) => {
  const { recovery } = await measureReuse(page);
  expect(recovery.nestedSlots).toEqual(['r']);
  expect(recovery.interrupted).toContain('PREDICATE_INTERRUPTED');
  expect(recovery.slots).toEqual(['r']);
});

test('runtime dark, order and shared clips preserve snapshots, filters and nested leases', async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
  const rows = await page.evaluate(() => window.rigPlayHarness.runtimeMetadataProbe());
  expect(rows).toHaveLength(4);
  for (const row of rows) {
    expect(row.poser).toBe('runtime');
    expect(row.difference, row.rig).toBeNull();
    expect(row.filterDifference, row.rig).toBeNull();
    expect(row.afterFilterDifference, row.rig).toBeNull();
    expect(row.snapshotKept, row.rig).toBe(true);
    expect(row.nestedStale, row.rig).toBe(true);
    expect(row.readonly, row.rig).toBe(true);
  }
  expect(rows.find(row => row.rig === 'figure')!.shared).toBe(true);
});

test('runtime live attachment metadata keeps V8 fast properties', async ({ browserName, playwright, baseURL }) => {
  test.skip(browserName !== 'chromium', 'WebKit has no V8 %HasFastProperties intrinsic');
  const browser = await playwright.chromium.launch({ args: ['--js-flags=--allow-natives-syntax'] });
  try {
    const page = await browser.newPage({ baseURL });
    await page.goto('/tests/harness.html');
    await page.waitForFunction(() => Boolean(window.rigPlayHarness));

    const figure = await page.evaluate(() => window.rigPlayHarness.liveAttachmentPropertiesProbe('figure', 'tilted_moved'));
    const turned = await page.evaluate(() => window.rigPlayHarness.liveAttachmentPropertiesProbe('turned', 'hold'));
    expect(figure.attachments).toHaveLength(27);
    expect(figure.clipped).toBeGreaterThan(0);
    expect(figure.drawn).toBeLessThan(figure.attachments.length);
    expect(turned.attachments).toHaveLength(2);
    expect(turned.drawn).toBe(2);
    expect(turned.clipped).toBe(0);
    for (const [rig, result] of [['figure', figure], ['turned', turned]] as const) {
      expect(result.poser, rig).toBe('runtime');
      const slow = result.attachments.filter(attachment => !attachment.fast);
      expect(slow, `${rig}: dictionary properties in the live attachment table`).toEqual([]);
    }
  } finally {
    await browser.close();
  }
});

test('physics names its oracle policy and preserves nonloop timeScale, replay and movement', async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
  const rows = await page.evaluate(() => window.rigPlayHarness.runtimePhysicsPolicyProbe());
  for (const row of rows) {
    expect(row.poser).toMatch(/^oracle: physics constraint ".+" requires player clock, seek and movement integration$/);
    expect(row.difference, row.operation).toBeNull();
    expect(row.timeDifference, row.operation).toBeNull();
  }
});

test('runtime clip movement reuses mesh rasters, inverse uses path and disappearance restores the root', async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
  const rows = await page.evaluate(() => window.rigPlayHarness.runtimeClipRendererProbe());
  expect(rows.every(row => row.poser === 'runtime')).toBe(true);
  expect(rows[0].meshes).toBeGreaterThan(0);
  for (const row of rows.slice(1)) {
    expect(row.meshes).toBe(0);
    expect(row.reused).toBeGreaterThan(0);
  }
  expect(rows[1].clipWrites).toBe(0);
  expect(rows[2].rootClip).not.toBe(rows[1].rootClip);
  expect(rows[3].elementPaths.some(path => path.startsWith('path('))).toBe(true);
  expect(rows[3].rootClip).toBe('inset(0px)');
  expect(rows[4].rootClip).toBe('inset(0px)');
  expect(rows[4].elementPaths.every(path => path === '')).toBe(true);
  expect(rows[4].frameHasClip).toBe(false);
});

for (const rig of ['walk', 'flex', 'squash', 'portrait', 'nod', 'look', 'ride', 'figure', 'glow', 'turned', 'duo']) {
  test(`live frame exact values, snapshots and pixels: ${rig}`, async ({ page }) => {
    await page.goto('/tests/harness.html');
    await page.waitForFunction(() => Boolean(window.rigPlayHarness));
    const result = await page.evaluate(rig => window.rigPlayHarness.liveFrameProbe(rig), rig);
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) {
      expect(row.numeric, `${rig}/${row.animation}: ${row.poser}`).toEqual([]);
      if (row.pixelValues > 0 && row.contentPixels > 0) expect(row.pixelDifferences, `${rig}/${row.animation}: ${row.poser}`).toBe(0);
      else console.log('LIVE_FRAME_PIXEL_SKIP', `${rig}/${row.animation}: no drawable content at the sampled times`);
      expect(row.snapshotKept).toBe(true);
      expect(row.stale).toBe(true);
      expect(row.nestedStale).toBe(true);
      expect(row.rendererStale).toBe(true);
      expect(row.readonly).toBe(true);
      if (row.poser === 'runtime') expect(row.drawIdentity).toBe(true);
      else expect(row.drawIdentity).toBeNull();
    }
    console.log('LIVE_FRAME_CASE', JSON.stringify(result));
  });
}

test('runtime composition fallback keeps time and invalidates old views', async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
  const result = await page.evaluate(() => window.rigPlayHarness.liveFrameTransitions());
  expect(result.beforeCount).toBeGreaterThan(0);
  expect(result.composedReason).toContain('oracle: track composition');
  expect(result.composedTime).toBe(result.at);
  expect(result.oldStale).toBe(true);
  expect(result.disposed).toBe(true);
});

test('planted vertex, snapshot and unchecked-lease defects fail their gates', async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
  const corrupt = await page.evaluate(() => window.rigPlayHarness.liveFrameProbe('turned', 'vertices'));
  expect(corrupt.rows.some(row => row.poser === 'runtime' && row.numeric.length > 0)).toBe(true);
  expect(corrupt.rows.some(row => row.pixelDifferences > 0)).toBe(true);
  const unchecked = await page.evaluate(() => window.rigPlayHarness.liveFrameProbe('turned', 'lease'));
  expect(unchecked.rows.some(row => row.poser === 'runtime' && !row.stale && !row.nestedStale && !row.rendererStale && !row.readonly)).toBe(true);
  const shared = await page.evaluate(() => window.rigPlayHarness.liveFrameProbe('walk', 'snapshot'));
  expect(shared.rows.some(row => row.poser === 'runtime' && !row.snapshotKept)).toBe(true);
});


test('a null attachment key without a setup attachment has coherent runtime/oracle identity', async ({ page }) => {
  await page.route('**/rigs/turned/skeleton.model.json', async route => {
    const response = await route.fetch();
    const model: { slots: Array<{ name: string; setup: string | null }>; animations: Array<{ slots: Array<{ name: string; timelines: Array<{ name: string; keys: Array<{ time: number; name: string | null }> }> }> }> } = await response.json();
    const slot = model.slots.find(value => value.name === 's');
    const timeline = model.animations[0].slots.find(value => value.name === 's')?.timelines.find(value => value.name === 'attachment');
    if (!slot || !timeline) throw Error('NULL_IDENTITY_FIXTURE: turned needs slot s and its attachment timeline');
    slot.setup = null;
    timeline.keys = [{ time: 0.25, name: null }, { time: 1, name: null }];
    await route.fulfill({ response, json: model });
  });
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
  const clean = await page.evaluate(() => window.rigPlayHarness.liveFrameNullIdentity());
  expect(clean.every(row => row.poser === 'runtime' && row.difference === null)).toBe(true);
  expect(clean.map(row => row.actual)).toEqual(['no-attachment', 'no-attachment', 'timeline-null', 'timeline-null', 'timeline-null']);
  const planted = await page.evaluate(() => window.rigPlayHarness.liveFrameNullIdentity(true));
  expect(planted.some(row => row.expected === 'timeline-null' && row.actual === 'no-attachment' && row.difference !== null)).toBe(true);
  console.log('LIVE_FRAME_NULL_IDENTITY', JSON.stringify({ clean, planted }));
});

for (const [requested, selected] of [['auto', 'runtime'], ['oracle', 'oracle: explicitly selected']] as const) {
  test(`drawMetadata follows a hidden slot crossing (${requested})`, async ({ page }) => {
    await page.goto('/tests/harness.html');
    await page.waitForFunction(() => Boolean(window.rigPlayHarness));
    const { poser, frames } = await page.evaluate(requested => window.rigPlayHarness.liveDrawMetadataProbe(requested), requested);
    expect(poser).toBe(selected);
    // Authored full order: hidden/front/back, then front/hidden/back at 0.5,
    // back to setup at 1. The two visible attachments keep their compact indices.
    const expected = [[0, 1], [0.25, 1], [0.5, 0], [0.75, 0], [1, 1]];
    expect(frames).toHaveLength(expected.length);
    for (const [index, [time, frontZ]] of expected.entries()) {
      expect(frames[index], `drawMetadata ${poser} at ${time}`).toEqual({
        time,
        rows: [
          { slot: 'front', attachment: 'quad', z: frontZ, sequence: 0 },
          { slot: 'back', attachment: 'base', z: 2, sequence: undefined },
        ],
      });
    }
  });

  test(`drawMetadata checked lease refuses stale reads (${requested})`, async ({ page }) => {
    await page.goto('/tests/harness.html');
    await page.waitForFunction(() => Boolean(window.rigPlayHarness));
    const result = await page.evaluate(requested => window.rigPlayHarness.staleDrawMetadataProbe(requested), requested);
    expect(result.poser).toBe(selected);
    expect(result.before).toBe(1);
    const stale = `LIVE_FRAME_STALE: borrowed generation ${result.generation} was invalidated; call liveFrame() again`;
    expect(result.direct).toBe(stale);
    expect(result.heldRead).toBe(stale);
    expect(result.heldMetadata).toBe(stale);
    expect(result.fresh).toBe(0);
    console.log('LIVE_DRAW_METADATA_STALE', JSON.stringify(result));
  });

  test(`liveFrame preserves the ordered own keys (${requested})`, async ({ page }) => {
    await page.goto('/tests/harness.html');
    await page.waitForFunction(() => Boolean(window.rigPlayHarness));
    const leases = await page.evaluate(requested => window.rigPlayHarness.liveFrameOwnKeysProbe(requested), requested);
    // Both live-frame constructors in the packed main baseline use this order.
    const keys = ['generation', 'count', 'drawOrder', 'vertices', 'tint', 'attachments'];
    expect(leases).toEqual([
      { poser: selected, liveFrameChecks: false, keys },
      { poser: selected, liveFrameChecks: true, keys },
    ]);
  });
}
