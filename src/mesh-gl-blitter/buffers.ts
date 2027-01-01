import { MAX_VERTEX_BUFFER_BYTES, MAX_VERTEX_BUFFER_SLACK_BYTES } from './vertices.js';

/** Drawing-buffer growth quantum (device px). */
const GROW_STEP = 256;

export function reserveBuffer(
  canvas: HTMLCanvasElement, gl: WebGLRenderingContext, width: number, height: number,
  limitW: number, limitH: number, refusedArea: number, testArea: number, refuse: (area: number) => void,
): boolean {
  if (width > limitW || height > limitH) return false;
  if (width > canvas.width || height > canvas.height) {
    const w = Math.min(limitW, Math.ceil(Math.max(width, canvas.width) / GROW_STEP) * GROW_STEP);
    const h = Math.min(limitH, Math.ceil(Math.max(height, canvas.height) / GROW_STEP) * GROW_STEP);
    if (w * h >= refusedArea) return false;
    if (w * h > testArea) {
      // The test cap stands for a browser that grants less than the requested area.
      refuse(w * h);
      return false;
    }
    const previousW = canvas.width;
    const previousH = canvas.height;
    canvas.width = w;
    canvas.height = h;
    if (gl.drawingBufferWidth < w || gl.drawingBufferHeight < h) {
      refuse(Math.min(refusedArea, w * h));
      canvas.width = previousW;
      canvas.height = previousH;
      return false;
    }
  }
  // Held on every flush, not only after a resize: a canvas whose buffer is
  // smaller than itself is exactly the state that draws the wrong texels.
  return gl.drawingBufferWidth === canvas.width && gl.drawingBufferHeight === canvas.height;
}

export function acquireBuffer(
  canvas: HTMLCanvasElement, width: number, height: number, limitW: number, limitH: number,
  refusedArea: () => number, reserve: (width: number, height: number) => boolean,
): boolean {
  let w = Math.max(canvas.width, Math.min(limitW, Math.ceil(width / GROW_STEP) * GROW_STEP));
  let h = Math.max(canvas.height, Math.min(limitH, Math.ceil(height / GROW_STEP) * GROW_STEP));
  for (;;) {
    const held = w <= canvas.width && h <= canvas.height;
    if (held || w * h < refusedArea()) {
      if (reserve(w, h)) return true;
      if (held) return false;
    }
    if (w >= h && w - GROW_STEP >= canvas.width) w -= GROW_STEP;
    else if (h - GROW_STEP >= canvas.height) h -= GROW_STEP;
    else if (w - GROW_STEP >= canvas.width) w -= GROW_STEP;
    else {
      w = canvas.width;
      h = canvas.height;
    }
  }
}

export function uploadVertices(
  gl: WebGLRenderingContext, data: Float32Array, floats: number, vertexCapacityBytes: number,
  allocateVertexBuffer: (bytes: number) => boolean, prefix?: { view?: Float32Array },
): boolean {
  if (floats === 0) return true;
  const bytes = floats * Float32Array.BYTES_PER_ELEMENT;
  if (floats > data.length || bytes > MAX_VERTEX_BUFFER_BYTES) return false;
  if (bytes > vertexCapacityBytes) {
    const slack = Math.min(Math.floor(floats / 4) * Float32Array.BYTES_PER_ELEMENT, MAX_VERTEX_BUFFER_SLACK_BYTES);
    const capacity = Math.min(bytes + slack, MAX_VERTEX_BUFFER_BYTES);
    if (!allocateVertexBuffer(capacity)) {
      // A driver may fit the payload even when it declines the extra room.
      if (capacity === bytes || gl.isContextLost() || !allocateVertexBuffer(bytes)) return false;
    }
  }
  // Cache a view only for owned scratch. A caller's frame may be borrowed.
  // Always upload the live bytes, even if the same view was used last time.
  let payload = data;
  if (floats !== data.length) {
    if (prefix?.view?.length === floats && prefix.view.buffer === data.buffer) {
      payload = prefix.view;
    } else {
      payload = data.subarray(0, floats);
      if (prefix) prefix.view = payload;
    }
  }
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, payload);
  return true;
}

export function frameAttributes(
  gl: WebGLRenderingContext, stride: 8 | 11, framePos: number, frameUV: number, frameColor: number, frameDark: number,
): void {
  const bytes = stride * 4;
  gl.enableVertexAttribArray(framePos);
  gl.enableVertexAttribArray(frameUV);
  gl.enableVertexAttribArray(frameColor);
  gl.vertexAttribPointer(framePos, 2, gl.FLOAT, false, bytes, 0);
  gl.vertexAttribPointer(frameUV, 2, gl.FLOAT, false, bytes, 8);
  gl.vertexAttribPointer(frameColor, 4, gl.FLOAT, false, bytes, 16);
  if (stride === 11) {
    gl.enableVertexAttribArray(frameDark);
    gl.vertexAttribPointer(frameDark, 3, gl.FLOAT, false, bytes, 32);
  } else {
    // No slot carries a dark colour: a constant zero, which reduces the
    // two-colour form to the plain colour multiply.
    gl.vertexAttrib3f(frameDark, 0, 0, 0);
  }
}
