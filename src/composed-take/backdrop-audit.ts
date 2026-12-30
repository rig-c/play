import type { CanvasRenderer, CanvasViewport } from '../CanvasRenderer.js';
import type { PosedFrame } from '../posedFrame.js';

/** @internal */
export function backdropAlphaAudit(renderer: CanvasRenderer) {
  let lastNonOpaque: number | undefined;
  let renderFailure: { error: unknown } | undefined;
  return (frame: PosedFrame, viewport: CanvasViewport, pixelRatio = 1): number => {
    renderer.viewport = viewport;
    renderer.pixelRatio = pixelRatio;
    try {
      renderer.render(frame);
    } catch (error) {
      renderFailure = { error };
      lastNonOpaque = undefined;
      throw error;
    }
    if (renderer.framesReused && renderFailure) throw renderFailure.error;
    renderFailure = undefined;
    if (!renderer.framesReused || lastNonOpaque === undefined) {
      lastNonOpaque = undefined;
      const ctx = renderer.canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D readback is unavailable');
      const { data } = ctx.getImageData(0, 0, renderer.canvas.width, renderer.canvas.height);
      let count = 0;
      for (let i = 3; i < data.length; i += 4) count += Number(data[i] !== 255);
      lastNonOpaque = count;
    }
    return lastNonOpaque;
  };
}
