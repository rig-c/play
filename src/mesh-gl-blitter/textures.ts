/** Cache entry for one atlas page: the upload, and how many renderers want it. */
export interface PageTexture {
  /** Uploaded lazily, on the first flush that binds this page. */
  texture: WebGLTexture | null;
  /** Live retain() calls outstanding — one per renderer drawing this page. */
  users: number;
  /** The alpha convention `texture` was uploaded under; meaningless without it. */
  pma: boolean;
  /** Decoded source at upload. An image can be reused for another page. */
  source?: string;
  width?: number;
  height?: number;
}

/** A lost context may return null before the asynchronous loss event. */
export function uploadPage(gl: WebGLRenderingContext, page: HTMLImageElement, pma: boolean): WebGLTexture | null {
  const texture = gl.createTexture();
  if (!texture) {
    if (gl.isContextLost()) return null;
    throw new Error('createTexture failed');
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Premultiply at upload so blending and the premultiplied canvas agree —
  // unless the page is already premultiplied (`pma: true`), where doing it
  // again is the second multiply that darkens every semi-transparent texel
  // (#37). The blend below is premultiplied source-over either way, so a pma
  // page is simply uploaded as it is: no conversion, nothing lost.
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, pma ? 0 : 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, page);
  // Linear, no mips, clamped — NPOT-safe in WebGL1.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}
