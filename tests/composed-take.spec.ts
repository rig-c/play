import { test } from '@playwright/test';
import { registerBackdrop } from './composed-take/backdrop.js';
import { registerCrop } from './composed-take/crop.js';
import { registerHandoff } from './composed-take/handoff.js';
import { open } from './composed-take/harness.js';
import { registerNamedPlanes } from './composed-take/named-planes.js';
import { registerFreshPan, registerPlayback } from './composed-take/playback.js';
import { registerRefusals } from './composed-take/refusals.js';
import { registerReviewEvidence } from './composed-take/review-evidence.js';

registerFreshPan();

for (const backend of ['canvas2d', 'webgl'] as const) {
  test.describe(backend, () => {
    test.beforeEach(async ({ page }) => open(page));

    registerPlayback(backend);
    registerBackdrop(backend);
    registerCrop(backend);
    registerRefusals(backend);
    registerNamedPlanes(backend);
    registerHandoff(backend);
  });
}

registerReviewEvidence();
