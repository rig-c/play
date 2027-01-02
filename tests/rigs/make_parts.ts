/**
 * Paints every part PNG the test rigs under `tests/rigs/` need.
 *
 *     bun tests/rigs/make_parts.ts
 *
 * Nothing here is random: every value is a closed-form function of the pixel
 * position, so a re-run writes the same bytes. Helpers live in `./parts/`.
 */
import { paintBatchContextParts, paintCoreFixtures } from './parts/fixtures-core.js';
import { paintDrawParts, paintMotionFixtures, paintTopologyParts } from './parts/fixtures-motion.js';

if (process.argv.includes('--draw-only')) {
  paintDrawParts();
  process.exit(0);
}

if (process.argv.includes('--topology-only')) {
  paintTopologyParts();
  process.exit(0);
}

if (process.argv.includes('--batch-context-only')) {
  paintBatchContextParts();
  process.exit(0);
}

paintCoreFixtures();
paintMotionFixtures();
