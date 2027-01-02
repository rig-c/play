import type { CanvasViewport } from '../CanvasRenderer.js';
import type { CameraMode } from '../composed-camera.js';
import type { PosedSlot } from '../posedFrame.js';
import type { backdropAlphaAudit } from './backdrop-audit.js';
import { backdropBounds, sweptQuad } from './coverage.js';
import type { Layout } from './layout.js';
import type { LivePlate, NamedPlanes } from './motion.js';
import { transformFrame } from './transform.js';

type Point = { readonly x: number; readonly y: number };
const NEUTRAL = { x: 0, y: 0 };
const neutralShift = () => NEUTRAL;

export function backdropChecks<E extends Error>(ComposedTakeError: new (code: 'COMPOSED_BACKDROP_COVERAGE', detail: string) => E) {
  function backdropGuard(audit: ReturnType<typeof backdropAlphaAudit>, stage: CanvasViewport) {
    return (order: PosedSlot[], layout: Layout, mode: CameraMode): void => {
      if (mode === 'fixed') return;
      const { bounds, fail, outside, left, right, top, bottom, x, y } = backdropBounds(order, layout, mode, stage, ComposedTakeError);
      const uncovered = [
        outside(left, bounds.left, 1) && 'left', outside(right, bounds.right, -1) && 'right',
        outside(top, bounds.top, -1) && 'top', outside(bottom, bounds.bottom, 1) && 'bottom',
      ].filter(Boolean);
      if (uncovered.length) throw fail(`uncovered geometric edges ${uncovered.join(', ')}`);

      // The union of all stage locations in backdrop space is one rectangle.
      // Rasterize its entire area, including both edges of each axis and the
      // interior. Fit the raster to this rectangle without adding a guard pad.
      // The coverage probe cuts in the projected envelope's coordinates.
      const width = Math.ceil(layout.width + 2 * x * layout.width / stage.width);
      const height = Math.ceil(layout.height + 2 * y * layout.height / stage.height);
      const spanX = bounds.right - bounds.left;
      const spanY = bounds.top - bounds.bottom;
      const scaleX = width / spanX;
      const scaleY = height / spanY;
      if (!Number.isFinite(width) || width <= 0 || width > 0xffffffff
        || !Number.isFinite(height) || height <= 0 || height > 0xffffffff
        || !Number.isFinite(scaleX) || scaleX <= 0 || !Number.isFinite(scaleY) || scaleY <= 0) {
        throw fail('invalid backdrop envelope dimensions');
      }
      const envelope = transformFrame({ order }, neutralShift, {
        origin: { x: bounds.left, y: bounds.top },
        scale: { x: scaleX, y: scaleY },
      });
      let lastNonOpaque: number;
      try {
        lastNonOpaque = audit(envelope, { x: 0, y: -height, width, height });
      } catch (error) {
        throw fail(`backdrop alpha cannot be read (${String(error)})`);
      }
      if (lastNonOpaque) throw fail(`${lastNonOpaque} envelope pixels have alpha below 255`);
    };
  }

  function plateCoverageError(id: string, mode: CameraMode, detail: string): E {
    return new ComposedTakeError('COMPOSED_BACKDROP_COVERAGE', `plane ${JSON.stringify(id)} in ${mode}: ${detail}`);
  }

  function checkPlateEnvelopes(
    stage: CanvasViewport, layout: Layout, mode: CameraMode, excursion: Point,
    plates: LivePlate[], gains: NamedPlanes['gains'], sweep: Point,
  ): void {
    for (const plate of plates) {
      const { role } = plate.plate;
      const { left, right, top, bottom, distances, winding, edgeNames, tolerance, fail } =
        sweptQuad(stage, layout, mode, excursion, plate, gains, sweep, plateCoverageError);
      // An overlay only needs a valid drawable surface. Translations preserve
      // its edge lengths and winding, and it may be smaller than the stage.
      if (role === 'overlay') continue;

      const uncovered = edgeNames.filter((_edge, i) => [left, right].some(x => [top, bottom].some(y =>
        distances[i](x, y) * winding < -tolerance)));
      if (uncovered.length) throw fail(`uncovered geometric edges ${uncovered.join(', ')}`);
    }
  }

  return { backdropGuard, plateCoverageError, checkPlateEnvelopes };
}
