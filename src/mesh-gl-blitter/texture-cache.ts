import { type PageTexture, uploadPage } from './textures.js';

/**
 * Weakly-keyed, reference-counted cache of atlas page GL textures shared by
 * every renderer using the singleton `MeshGlBlitter`.
 *
 * Keyed weakly by `HTMLImageElement` so a forgotten `dispose()` never pins the
 * caller's image. Context loss resets the map and live count wholesale.
 */
export class PageTextureCache {
  liveCount = 0;
  private textures = new WeakMap<HTMLImageElement, PageTexture>();

  retain(page: HTMLImageElement, isLost: () => boolean): void {
    if (isLost()) return;
    const entry = this.textures.get(page);
    if (entry) entry.users++;
    else this.textures.set(page, { texture: null, users: 1, pma: false });
  }

  release(page: HTMLImageElement, gl: WebGLRenderingContext, isLost: () => boolean): void {
    const entry = this.textures.get(page);
    if (!entry || isLost()) return;
    if (--entry.users > 0) return;
    this.textures.delete(page);
    if (!entry.texture) return;
    gl.deleteTexture(entry.texture);
    this.liveCount--;
  }

  get(gl: WebGLRenderingContext, page: HTMLImageElement, pma: boolean, isLost: () => boolean): WebGLTexture | null {
    if (isLost()) return null;
    let entry = this.textures.get(page);
    const source = page.currentSrc || page.src;
    const width = page.naturalWidth;
    const height = page.naturalHeight;
    if (entry?.texture) {
      if (entry.pma === pma && entry.source === source
        && entry.width === width && entry.height === height) return entry.texture;
      gl.deleteTexture(entry.texture);
      entry.texture = null;
      this.liveCount--;
    }
    const texture = uploadPage(gl, page, pma);
    if (!texture) return null;
    if (!entry) {
      // Nobody retained this page — cache it anyway so the batch does not
      // re-upload per flush; with no users only context loss or GC clears it.
      entry = { texture: null, users: 0, pma };
      this.textures.set(page, entry);
    }
    entry.pma = pma;
    entry.source = source;
    entry.width = width;
    entry.height = height;
    entry.texture = texture;
    this.liveCount++;
    return texture;
  }

  reset(): void {
    this.textures = new WeakMap();
    this.liveCount = 0;
  }
}
