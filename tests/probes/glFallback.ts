import { type ModelAssets, RigPlayer, type WebGLFallbackReason } from '../../src/index';
import { makeGlRoot, meshPixels } from './stage';
import { DomRenderer } from '../../src/DomRenderer';
import { loadRig } from '../rigFrames';
import { getMeshGlBlitter } from '../../src/MeshGlBlitter';

type GlProbeMode = 'dom' | 'canvas';

export interface GlFallbackSample {
  active: 'webgl' | 'canvas2d';
  reason: WebGLFallbackReason | null;
  draws: number;
  pixels: number;
}

function glFallbackPlayer(mode: GlProbeMode, assets: ModelAssets) {
  const root = makeGlRoot();
  const player = new RigPlayer(root, assets, { mode });
  const renderer = player.renderer;
  renderer.pixelRatio = 0.5;
  player.play('burn');
  player.seek(0.2);
  const active = () => renderer instanceof DomRenderer ? renderer.meshBackendActive : renderer.backendActive;
  const reason = () => renderer instanceof DomRenderer ? renderer.meshBackendFallbackReason : renderer.backendFallbackReason;
  return {
    player,
    requested: renderer instanceof DomRenderer ? renderer.meshBackend : renderer.backend,
    active,
    reason,
    backend(value: 'webgl' | 'canvas2d') {
      if (renderer instanceof DomRenderer) renderer.meshBackend = value;
      else renderer.backend = value;
    },
    draw(delta = 0, clear = false): GlFallbackSample {
      // Clear the previous picture when a checkpoint must prove a new raster.
      // Keep the backing and the renderer's dirty signature intact.
      if (clear) {
        for (const canvas of root.querySelectorAll('canvas')) {
          canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
        }
      }
      player.frame(delta);
      const draws = renderer instanceof DomRenderer
        ? renderer.meshCount
        : active() === 'webgl' ? renderer.blits : renderer.drawCalls;
      return { active: active(), reason: reason(), draws, pixels: meshPixels(root) };
    },
    dispose() {
      player.dispose();
      root.remove();
    },
  };
}

export async function glCreationFallbackProbe(mode: GlProbeMode) {
  const assets = await loadRig('glow');
  const players: ReturnType<typeof glFallbackPlayer>[] = [];
  const original = HTMLCanvasElement.prototype.getContext;
  let attempts = 0;
  let blockWebgl = true;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      attempts++;
      if (blockWebgl) return null;
    }
    return (original as (...args: unknown[]) => unknown).call(this, type, ...rest);
  } as typeof original;
  try {
    const subject = glFallbackPlayer(mode, assets);
    players.push(subject);
    const initialReason = subject.reason();
    subject.backend('canvas2d');
    const explicit = subject.draw();
    const explicitAttempts = attempts;
    subject.backend('webgl');
    const blocked = subject.draw(0.1, true);
    const blockedAttempts = attempts;
    blockWebgl = false;

    // The browser is reachable again, but both callers share the cached refusal.
    const cached = subject.draw(0.1, true);
    const fresh = glFallbackPlayer(mode, assets);
    players.push(fresh);
    const freshCached = fresh.draw();
    return {
      requested: subject.requested, initialReason, explicit, explicitAttempts,
      blocked, blockedAttempts, cached, freshCached, attempts,
    };
  } finally {
    HTMLCanvasElement.prototype.getContext = original;
    for (const player of players) player.dispose();
    assets.dispose();
  }
}

/** Restore an instance override without shadowing an inherited WebGL member. */
function restoreGlProperty(gl: WebGLRenderingContext, key: string, own: PropertyDescriptor | undefined): void {
  if (own) Object.defineProperty(gl, key, own);
  else Reflect.deleteProperty(gl, key);
}

export async function glLossFallbackProbe(mode: GlProbeMode) {
  const assets = await loadRig('glow');
  const subject = glFallbackPlayer(mode, assets);
  try {
    const healthy = subject.draw();
    const blitter = getMeshGlBlitter() as unknown as { gl: WebGLRenderingContext; canvas: HTMLCanvasElement } | null;
    if (!blitter) return null;
    const { gl, canvas } = blitter;
    const extension = gl.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('WEBGL_lose_context is unavailable');

    let lossEventSeen = false;
    const lossEvent = new Promise<Event>((resolve) => {
      canvas.addEventListener('webglcontextlost', (event) => {
        lossEventSeen = true;
        resolve(event);
      }, { once: true });
    });
    const own = Object.getOwnPropertyDescriptor(gl, 'drawArrays');
    const drawArrays = gl.drawArrays;
    let requestedLoss = false;
    let lostDuringDraw = false;
    Object.defineProperty(gl, 'drawArrays', {
      configurable: true,
      value(drawMode: GLenum, first: GLint, count: GLsizei) {
        drawArrays.call(gl, drawMode, first, count);
        if (requestedLoss) return;
        requestedLoss = true;
        extension.loseContext();
        lostDuringDraw = gl.isContextLost();
      },
    });
    let immediate: GlFallbackSample;
    try {
      immediate = subject.draw(0.1, true);
    } finally {
      restoreGlProperty(gl, 'drawArrays', own);
    }
    if (!requestedLoss) throw new Error('The changed glow pose issued no WebGL draw');
    const beforeLossEvent = !lossEventSeen;
    const lossDefaultPrevented = (await lossEvent).defaultPrevented;
    const afterLoss = subject.draw(0.1, true);
    // A restore event does not revive the retired shared blitter (#193).
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    const retired = getMeshGlBlitter() === null;
    const afterRestore = subject.draw(0.1, true);
    return { healthy, immediate, lostDuringDraw, beforeLossEvent, lossDefaultPrevented, afterLoss, retired, afterRestore };
  } finally {
    subject.dispose();
    assets.dispose();
  }
}

export async function glGrantFallbackProbe(mode: GlProbeMode) {
  const assets = await loadRig('glow');
  const subject = glFallbackPlayer(mode, assets);
  try {
    const healthy = subject.draw();
    const blitter = getMeshGlBlitter();
    if (!blitter) return { healthy, grant: null };
    let steadyWebgl = true;
    let steadyNoReason = true;
    for (let i = 0; i < 120; i++) {
      subject.player.frame(1 / 60);
      steadyWebgl = steadyWebgl && subject.active() === 'webgl';
      steadyNoReason = steadyNoReason && subject.reason() === null;
    }

    blitter.limitForTesting({ width: 128, height: 64 });
    let tiled: GlFallbackSample;
    let tiledJobs: number;
    try {
      tiled = subject.draw(0.1, true);
      tiledJobs = blitter.stats.tiledJobs;
    } finally {
      blitter.limitForTesting(null);
    }

    const { gl } = blitter as unknown as { gl: WebGLRenderingContext };
    const key = 'drawingBufferWidth';
    const own = Object.getOwnPropertyDescriptor(gl, key);
    // The real reserve/acquire path rejects even the currently held buffer.
    Object.defineProperty(gl, key, { configurable: true, get: () => 0 });
    let denied: GlFallbackSample;
    try {
      denied = subject.draw(0.1, true);
    } finally {
      restoreGlProperty(gl, key, own);
    }
    // The backend change must invalidate the fallback raster at the same pose.
    const recovered = subject.draw(0, true);
    return { healthy, grant: { steadyWebgl, steadyNoReason, tiled, tiledJobs, denied, recovered } };
  } finally {
    subject.dispose();
    assets.dispose();
  }
}
