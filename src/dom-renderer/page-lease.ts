import { getMeshGlBlitter } from '../MeshGlBlitter.js';

export function retainPage(pages: Set<HTMLImageElement>, page: HTMLImageElement): void {
  if (pages.has(page)) return;
  // Null only if the context died between the backend pick and here; the
  // flush then fails too and the batch falls back to canvas2d.
  const blitter = getMeshGlBlitter();
  if (!blitter) return;
  pages.add(page);
  blitter.retain(page);
}

export function releasePages(pages: Set<HTMLImageElement> | null): void {
  if (!pages || !pages.size) return;
  const blitter = getMeshGlBlitter();
  if (blitter) for (const page of pages) blitter.release(page);
}
