import { expect, type Page } from '@playwright/test';

export async function captureStage(
  page: Page,
  stage: string,
  query: string,
  backend: 'canvas2d' | 'webgl',
): Promise<Buffer> {
  await page.goto(`${stage}?${query}&backend=${backend}`);
  const stats = page.locator('#stats');
  // A frozen scene has settled when every mesh reuses its raster: the pose
  // (including any physics) has stopped moving, so the screenshot is
  // deterministic. Content-based wait — no arbitrary sleeps.
  await expect(stats).toContainText(/mesh canvases 0 drawn \(0 tris\) \/ \d+ reused/);
  if (backend === 'webgl') {
    // Guard the guard: if WebGL were unavailable this test would diff
    // canvas2d against itself and pass vacuously.
    await expect(stats).toContainText('· webgl');
    await expect(stats).not.toContainText('unavailable');
  }
  return page.locator('#stage').screenshot();
}

/** Waits for a frozen scene to settle in either mode, then captures the stage. */
export async function captureMode(page: Page, stage: string, query: string, mode: 'dom' | 'canvas'): Promise<Buffer> {
  if (mode === 'dom') return captureStage(page, stage, query, 'webgl');
  await page.goto(`${stage}?${query}&mode=canvas`);
  const stats = page.locator('#stats');
  // Settled when the record stopped changing: the frame is reused, not redrawn.
  await expect(stats).toContainText(/frames 0 drawn \/ \d+ reused/);
  // Guard the guard: a canvas cell that fell back to canvas2d would be
  // measuring the fallback, which is not the mode's path.
  await expect(stats).toContainText('· webgl');
  await expect(stats).not.toContainText('fallback');
  return page.locator('#stage').screenshot();
}
