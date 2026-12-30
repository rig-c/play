import { expect, type Page } from '@playwright/test';

const POSE = { animation: 'walk', time: 1.2 } as const;

/**
 * Screenshots the stage until two captures in a row are byte-identical (the
 * cut-rule spec's rule: a freshly decoded bitmap is not yet a settled raster).
 */
async function stableShot(page: Page): Promise<Buffer> {
  const stage = page.locator('#pma-stage');
  let previous = await stage.screenshot();
  for (let attempt = 0; attempt < 12; attempt++) {
    const next = await stage.screenshot();
    if (next.equals(previous)) return next;
    previous = next;
  }
  throw new Error('the stage raster never settled');
}

export async function capture(
  page: Page,
  options: {
    page: 'straight' | 'pma';
    skeleton: 'ess' | 'pro';
    backend: 'canvas2d' | 'webgl';
    pageScale: number;
  },
): Promise<Buffer> {
  const info = await page.evaluate(
    (opts) => window.rigPlayHarness.pmaStage(opts),
    { ...POSE, ...options },
  );
  // A clipped or empty stage would compare two pictures of nothing, and a flag
  // that never arrived would compare the shipped page with itself.
  expect(info.pagePma).toBe(options.page === 'pma');
  expect(info.imageCount + info.canvasCount).toBeGreaterThan(10);
  expect(info.contentBox.x).toBeGreaterThan(0);
  expect(info.contentBox.y).toBeGreaterThan(0);
  if (options.skeleton === 'pro') {
    expect(info.meshesDrawn).toBeGreaterThan(0);
    // Guard the guard: a webgl cell that silently fell back to canvas2d would
    // pass by comparing the 2d path with itself.
    expect(info.backendActive).toBe(options.backend);
  }
  return stableShot(page);
}

export async function openHarness(page: Page): Promise<void> {
  await page.goto('/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigPlayHarness));
}
