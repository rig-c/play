import { CanvasRenderer } from '../CanvasRenderer.js';
import { DomRenderer, type MeshBackend } from '../DomRenderer.js';
import type { ModelAssets } from '../loadModel.js';

export function createRenderer(
  mode: 'canvas' | 'dom', root: HTMLElement, assets: ModelAssets, meshBackend?: MeshBackend,
): CanvasRenderer | DomRenderer {
  if (mode === 'canvas') {
    const renderer = new CanvasRenderer(root, assets.pageImages);
    // The rig's own framing, so the canvas starts at the size the setup pose
    // needs rather than growing into it frame by frame.
    if (assets.stage) renderer.reserve(assets.stage);
    return renderer;
  }
  if (mode !== 'dom') throw new Error(`mode must be 'dom' or 'canvas', got ${String(mode)}`);
  if (assets.regions === 'none') {
    throw new Error(
      "these assets were loaded with regions: 'none' (no region bitmaps, for the canvas mode only); the DOM mode needs a load with regions 'atlas', 'blob' or 'data'",
    );
  }
  const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages, assets.atlasRegions);
  if (meshBackend) renderer.meshBackend = meshBackend;
  return renderer;
}

// Build the replacement before releasing the active renderer. A refused
// switch (for example, missing DOM region images) leaves the old one usable.
export function replaceRenderer(
  mode: 'canvas' | 'dom', current: 'canvas' | 'dom', old: CanvasRenderer | DomRenderer,
  create: (mode: 'canvas' | 'dom') => CanvasRenderer | DomRenderer,
) {
  if (mode !== 'dom' && mode !== 'canvas') throw new Error(`mode must be 'dom' or 'canvas', got ${String(mode)}`);
  if (mode === current) return;
  const next = create(mode);
  next.pixelRatio = old.pixelRatio;
  next.clipping = old.clipping;
  old.dispose();
  return next;
}
