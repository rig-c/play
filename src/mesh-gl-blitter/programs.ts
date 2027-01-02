import type { BlendMode } from '../posedFrame.js';

/**
 * Premultiplied-source blend factors per mode — the RGB pair; alpha always
 * takes ONE against the same destination factor, so a mode drawn over
 * transparency still leaves coverage behind for the blit to composite.
 */
export const BLEND_FACTORS: Record<BlendMode, readonly [src: number, dst: number]> = {
  Normal: [1 /* ONE */, 0x0303 /* ONE_MINUS_SRC_ALPHA */],
  Additive: [1 /* ONE */, 1 /* ONE */],
  Multiply: [0x0306 /* DST_COLOR */, 0x0303 /* ONE_MINUS_SRC_ALPHA */],
  Screen: [1 /* ONE */, 0x0301 /* ONE_MINUS_SRC_COLOR */],
};

export const FRAME_VERTEX_SHADER = `
attribute vec2 aPos;
attribute vec2 aUV;
attribute vec4 aColor;
attribute vec3 aDark;
uniform vec2 uScale;
uniform vec2 uOrigin;
varying vec2 vUV;
varying vec4 vColor;
varying vec3 vDark;
void main() {
  vec2 clip = (aPos - uOrigin) * uScale - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUV = aUV;
  vColor = aColor;
  vDark = aDark;
}`;

/*
 * Two-colour tint over a premultiplied texel t: in straight terms the texel's
 * colour c is mapped to c·light + (1 − c)·dark, with alpha t.a·light.a.
 * Premultiplying that by the output alpha gives
 * t.rgb·(light·a) + (t.a − t.rgb)·(dark·a) — which is why both vertex colours
 * arrive premultiplied. With no dark colour the dark attribute is a constant 0
 * and this is a plain premultiplied vertex-colour multiply.
 */
export const FRAME_FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D uTex;
varying vec2 vUV;
varying vec4 vColor;
varying vec3 vDark;
void main() {
  vec4 t = texture2D(uTex, vUV);
  gl_FragColor = vec4(t.rgb * vColor.rgb + (t.a - t.rgb) * vDark, t.a * vColor.a);
}`;

export const VERTEX_SHADER = `
attribute vec2 aPos;
attribute vec2 aUV;
uniform vec2 uScale;
uniform vec2 uOrigin;
varying vec2 vUV;
void main() {
  // aPos is in the job's own device px, top-left origin (matching the
  // top-left-origin drawImage read of the same rect); uOrigin is the top-left
  // of the viewport window within the job, 0 unless the job passes maxSize.
  vec2 clip = (aPos - uOrigin) * uScale - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUV = aUV;
}`;

export const FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D uTex;
varying vec2 vUV;
void main() {
  gl_FragColor = texture2D(uTex, vUV);
}`;

export function link(gl: WebGLRenderingContext, compile: (type: number, source: string) => WebGLShader,
  vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('createProgram failed');
  let vs: WebGLShader | null = null;
  let fs: WebGLShader | null = null;
  try {
    vs = compile(gl.VERTEX_SHADER, vertex);
    fs = compile(gl.FRAGMENT_SHADER, fragment);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    if (vs) {
      gl.detachShader(program, vs);
      gl.deleteShader(vs);
    }
    if (fs) {
      gl.detachShader(program, fs);
      gl.deleteShader(fs);
    }
  }
}

export function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('createShader failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`shader compile failed: ${log}`);
  }
  return shader;
}
