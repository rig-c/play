import { getMeshGlBlitter } from '../../src/MeshGlBlitter';

/**
 * The mesh probes' rig and pose: the figure test rig built `--pack`, so its
 * two meshes draw from one page (one GL texture), posed mid-walk.
 */
export const MESH_RIG = 'figure-packed';

export const MESH_POSE = { animation: 'walk', time: 1.2 } as const;

/** Live GL page textures, or -1 if the shared context died mid-probe. */
export function liveGlTextures(): number {
  return getMeshGlBlitter()?.liveTextureCount ?? -1;
}

/** A root per renderer: several are alive at once here, unlike #root. */
export function makeGlRoot(): HTMLElement {
  const root = document.createElement('div');
  root.style.position = 'absolute';
  root.style.left = '0';
  root.style.top = '0';
  document.body.appendChild(root);
  return root;
}

/**
 * Non-transparent pixels across a root's mesh canvases. "The renderer still
 * draws" has no counter, so this is its oracle: a released-too-early page
 * texture would blank (or change) the raster.
 */
export function meshPixels(root: HTMLElement): number {
  let count = 0;
  for (const canvas of root.querySelectorAll('canvas')) {
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) count++;
  }
  return count;
}
