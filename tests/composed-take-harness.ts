import { mountComposedTake } from '../samples/composed-take.js';
import { CanvasRenderer, type CanvasViewport } from '../src/index.js';
import { renderFrameOf } from '../src/liveFrameSource.js';
import { alpha, compare, geometry, pixels, subset } from './composed-take/harness-pixels.js';
import { createReferenceHelpers, makeOrdinary, type OrdinaryReference } from './composed-take/harness-reference.js';
import type { Backend, MountOptions, Point, PointerKind, Take, TranslationDial } from './composed-take/harness-types.js';

export type { MountOptions, TranslationDial };

const root = document.querySelector<HTMLElement>('#stage')!;
const reading = document.querySelector<HTMLElement>('#reading')!;
const referencePanel = document.querySelector<HTMLElement>('#reference')!;

let now = 0;
let nextFrame = 0;
const frames = new Map<number, FrameRequestCallback>();
performance.now = () => now;
window.requestAnimationFrame = callback => {
  frames.set(++nextFrame, callback);
  return nextFrame;
};
window.cancelAnimationFrame = id => { frames.delete(id); };

function tick(ms: number): void {
  if (!frames.size) throw new Error('No animation callback was scheduled');
  now += ms;
  const pending = [...frames];
  for (const [id, callback] of pending) {
    if (frames.delete(id)) callback(now);
  }
}

let active: Take | undefined;
let ordinary: OrdinaryReference | undefined;

function take(): Take {
  if (!active) throw new Error('No composed take is mounted');
  return active;
}

async function mount(options: MountOptions): Promise<void> {
  dispose();
  active = await mountComposedTake(root, options);
}

function dispose(): void {
  ordinary?.dispose();
  ordinary = undefined;
  active?.dispose();
  active = undefined;
  reading.hidden = true;
  referencePanel.hidden = true;
}

function point(x: number, y: number, event: 'pointerenter' | 'pointermove' = 'pointermove', pointerType: PointerKind = 'mouse'): void {
  const canvas = take().canvas;
  const box = canvas.getBoundingClientRect();
  const target = event === 'pointerenter' ? root : canvas;
  target.dispatchEvent(new PointerEvent(event, {
    bubbles: event === 'pointermove', isPrimary: true, pointerType,
    clientX: box.left + (1 + x) * box.width / 2,
    clientY: box.top + (1 - y) * box.height / 2,
  }));
}

function reset(event: 'pointerleave' | 'pointercancel', pointerType: PointerKind = 'mouse'): void {
  take().canvas.dispatchEvent(new PointerEvent(event, { bubbles: true, isPrimary: true, pointerType }));
}

function camera(mode: NonNullable<MountOptions['camera']>): void {
  take().setCamera(mode);
}

function layout(width: number, height: number): void {
  root.style.width = `${width}px`;
  root.style.height = `${height}px`;
}

function state() {
  const { mode, offsets, cameraExcursion, cameraTarget, refusal, canvas, player } = take();
  const { width, height } = canvas.getBoundingClientRect();
  return { mode, offsets, cameraExcursion, cameraTarget, refusal: refusal?.code, refusalMessage: refusal?.message, width, height, trackTime: player.time, animationTime: player.entry(0)?.animationTime };
}

function poseBytes(player = take().player): string {
  return JSON.stringify(player.posedFrame().order, (_key, value) => Object.is(value, -0) ? { number: '-0' } : value);
}

function freeze(time: number): void {
  take().player.seek(time);
  take().player.pause();
  tick(0);
}

function sourceGeometry() {
  return geometry(take().player.posedFrame());
}

function renderedPixels(): string {
  const { data } = pixels(take().canvas);
  let bytes = '';
  for (let i = 0; i < data.length; i += 8192) bytes += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(bytes);
}

function rendered(ms = 0, isolate?: readonly string[]) {
  const canvas = take().canvas;
  const realRender = CanvasRenderer.prototype.render;
  const calls: { order: ReturnType<typeof geometry>; viewport: CanvasViewport | null; backend: Backend; clipCount: number }[] = [];
  CanvasRenderer.prototype.render = function (input) {
    if (this.canvas !== canvas) return realRender.call(this, input);
    const frame = renderFrameOf(input);
    realRender.call(this, isolate ? subset(frame, isolate) : input);
    calls.push({ order: geometry(frame), viewport: this.viewport && { ...this.viewport }, backend: this.backendActive, clipCount: this.clipCount });
  };
  try {
    tick(ms);
    if (calls.length !== 1) throw new Error(`Expected one draw on the output canvas, got ${calls.length}`);
    return { ...calls[0], pixels: pixels(canvas) };
  } finally {
    CanvasRenderer.prototype.render = realRender;
  }
}

function draw(ms = 0) {
  const { pixels: result, ...drawn } = rendered(ms);
  return { ...drawn, alpha: alpha(result) };
}

function backdrop(slots: readonly string[]) {
  const { pixels: result, backend, viewport } = rendered(0, slots);
  return { ...alpha(result), backend, viewport };
}

function layerPixels({ x, y }: Point, layers: readonly (readonly string[])[]) {
  const sample = (slots?: readonly string[]) => {
    const { pixels: image } = rendered(0, slots);
    const start = (y * image.width + x) * 4;
    return Array.from(image.data.subarray(start, start + 4));
  };
  try {
    return { full: sample(), layers: layers.map(slots => sample(slots)) };
  } finally {
    tick(0);
  }
}

function compareWithout(slot: string) {
  const full = rendered();
  try {
    return compare(full.pixels, rendered(0, full.order.filter(row => row.slot !== slot).map(row => row.slot)).pixels);
  } finally {
    tick(0);
  }
}

async function openReference(modelUrl: string, animation: string, backend: Backend) {
  ordinary?.dispose();
  ordinary = await makeOrdinary(modelUrl, animation, backend);
}

function dialLocals(dials: readonly TranslationDial[]) {
  return dials.map(({ bone, channel }) => take().player.bone(bone)[channel]);
}

function turnReadouts() {
  return take().turnReadouts;
}

let fixedFigure: ImageData | undefined;

function storeFigure(slots: readonly string[]): void {
  fixedFigure = rendered(0, slots).pixels;
}

function compareFigure(slots: readonly string[]) {
  if (!fixedFigure) throw new Error('Missing fixed figure comparison');
  const current = rendered(0, slots).pixels;
  return { ...compare(current, fixedFigure), ...alpha(current) };
}

function showCropReference(image: ImageData): void {
  const reference = referencePanel.querySelector('canvas') ?? referencePanel.appendChild(document.createElement('canvas'));
  reference.width = image.width;
  reference.height = image.height;
  reference.getContext('2d')!.putImageData(image, 0, 0);
}

function showReading(lines: string[], showReference = false): void {
  reading.hidden = false;
  reading.textContent = lines.join('\n');
  referencePanel.hidden = !showReference;
}

const {
  referenceGeometry, dialReference, fixedReference, stockClipReference,
  livePose, liveReference, planeReferences, cropReference,
} = createReferenceHelpers({ take, rendered, tick, showCropReference, poseBytes }, () => ordinary);

Object.assign(window, {
  composedTest: {
    mount, dispose, point, reset, tick, camera, layout, state, poseBytes, freeze,
    sourceGeometry, draw, backdrop, openReference, referenceGeometry, dialLocals, dialReference, turnReadouts,
    fixedReference, stockClipReference, livePose, liveReference, storeFigure, renderedPixels,
    compareFigure, cropReference, planeReferences, layerPixels, compareWithout, showReading,
  },
});

export type ComposedHarnessWindow = typeof window & {
  composedTest: {
    mount: typeof mount; dispose: typeof dispose; point: typeof point; reset: typeof reset;
    tick: typeof tick; camera: typeof camera; layout: typeof layout; state: typeof state;
    poseBytes: typeof poseBytes; freeze: typeof freeze; sourceGeometry: typeof sourceGeometry;
    draw: typeof draw; backdrop: typeof backdrop; openReference: typeof openReference;
    referenceGeometry: typeof referenceGeometry;
    dialLocals: typeof dialLocals; dialReference: typeof dialReference; turnReadouts: typeof turnReadouts;
    fixedReference: typeof fixedReference; stockClipReference: typeof stockClipReference;
    livePose: typeof livePose; liveReference: typeof liveReference;
    renderedPixels: typeof renderedPixels;
    storeFigure: typeof storeFigure; compareFigure: typeof compareFigure;
    cropReference: typeof cropReference; planeReferences: typeof planeReferences; layerPixels: typeof layerPixels;
    compareWithout: typeof compareWithout; showReading: typeof showReading;
  };
};
