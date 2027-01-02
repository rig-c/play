import type { AtlasRegion } from '../DomTexture.js';
import type { MeshBlitJob } from '../MeshGlBlitter.js';
import type { BlendMode, PosedSlot } from '../posedFrame.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Unique tint-filter ids across renderer instances (ids are document-global). */
let tintFilterSeq = 0;

export type SlotKind = 'image' | 'canvas' | 'region-canvas';

export interface SlotView {
  kind: SlotKind;
  el: HTMLImageElement | HTMLCanvasElement;
  /** Region name currently shown (image kind), to skip src rewrites. */
  regionName: string;
  regionSource: AtlasRegion | string | null;
  regionW: number;
  regionH: number;
  /** Native (1) or the minification band last drawn for an atlas region. */
  regionRatio: number;
  /** Decoded backing of an atlas cut or mesh. A new decode can keep the same image. */
  rasterUrl: string | null;
  rasterWidth: number;
  rasterHeight: number;
  visible: boolean;
  zIndex: number;
  opacity: number;
  blendMode: BlendMode;
  /** Last transform string written, to skip no-op style writes. */
  transform: string;
  /** CSS transform components. Mesh translation can move independently of its last raster. */
  a: number; b: number; c: number; d: number; e: number; f: number;
  /** Last clip-path string written ('' = none), to skip no-op style writes. */
  clipPath: string;
  clipRevision: number;
  clipW: number;
  clipH: number;
  /** Current RGB tint; (1,1,1) means untinted (no filter applied). */
  tintR: number;
  tintG: number;
  tintB: number;
  /** Last feColorMatrix values written, to skip reformatting on white->same-tint toggles. */
  tintValues: string;
  /** Lazily created SVG reference filter for non-white tints. */
  tintId: string;
  tintMatrix: SVGFEColorMatrixElement | null;
  /** Canvas kind: allocated backing-store size (grow-only, quantized). */
  canvasW: number;
  canvasH: number;
  /** Canvas kind: cached CSS logical backing size (`canvasW / ratio`, `canvasH / ratio`). */
  cssW: number;
  cssH: number;
  /** Canvas kind: pixelRatio the backing/CSS sizing was computed with. */
  meshRatio: number;
  /**
   * Canvas kind: shape signature of the last raster, for dirty-skipping. The
   * UV and triangle arrays are compared by identity: the frame hands the same
   * objects for the same region and attachment (see PosedMesh), so a new array
   * is a new texture mapping and an old one is not.
   */
  meshUvs: ArrayLike<number> | null;
  meshTriangles: ArrayLike<number> | null;
  meshPage: HTMLImageElement | null;
  meshPma: boolean;
  /** Available only while the view has no job in flight. */
  meshJob: MeshBlitJob | null;
  meshSequenceIndex: number;
  meshExpand: number;
  meshSourceRect: 'triangle' | 'page' | '';
  meshVertexCount: number;
  /** Backend that produced the last raster — a backend switch re-dirties. */
  meshBackendDrawn: 'canvas2d' | 'webgl' | '';
  /**
   * Canvas-space (bbox-relative) vertices of the last raster. Float64: the
   * compared values are f64 (f32 world vertex minus integer bbox origin);
   * storing them as f32 would round some of them and leave those meshes
   * permanently "dirty".
   */
  meshVertices: Float64Array;
  /** Integer bbox origin of that same last raster, never the last reused frame. */
  meshOriginX: number;
  meshOriginY: number;
  /** The render() call that last drew this view — a view not drawn by the current one is hidden. */
  drawnIn: number;
}

/** @internal Refreshes the decoded backing signature without allocating on a steady frame. */
export function pagePixelsChanged(view: SlotView, url: string, width: number, height: number): boolean {
  if (view.rasterUrl === url && view.rasterWidth === width && view.rasterHeight === height) return false;
  view.rasterUrl = url;
  view.rasterWidth = width;
  view.rasterHeight = height;
  return true;
}

const BLEND_CSS: Record<BlendMode, string> = {
  Normal: '',
  Additive: 'plus-lighter',
  Multiply: 'multiply',
  Screen: 'screen',
};

export function applySlotStyle<Renderer>(
  view: SlotView, slot: PosedSlot, renderer: Renderer,
  tintMatrixFor: (this: Renderer, view: SlotView) => SVGFEColorMatrixElement,
): void {
  const zIndex = slot.z;
  const tint = slot.tint;
  if (view.zIndex !== zIndex) {
    view.el.style.zIndex = String(zIndex);
    view.zIndex = zIndex;
  }
  const alpha = tint[3];
  if (view.opacity !== alpha) {
    view.el.style.opacity = alpha === 1 ? '' : String(alpha);
    view.opacity = alpha;
  }
  // RGB tint (uniform per slot) rides an feColorMatrix reference filter:
  // scaling the channels is an exact multiply, applies to <img> and
  // <canvas> alike, and never touches the raster. Needs reference-filter
  // support (Safari 15+).
  const r = tint[0];
  const g = tint[1];
  const b = tint[2];
  if (view.tintR !== r || view.tintG !== g || view.tintB !== b) {
    if (r === 1 && g === 1 && b === 1) {
      view.el.style.filter = '';
    } else {
      const matrix = tintMatrixFor.call(renderer, view);
      if (view.tintValues === '' || view.tintR !== r || view.tintG !== g || view.tintB !== b) {
        const nextValues = `${r} 0 0 0 0 0 ${g} 0 0 0 0 0 ${b} 0 0 0 0 0 1 0`;
        if (view.tintValues !== nextValues) {
          matrix.setAttribute('values', nextValues);
          view.tintValues = nextValues;
        }
      }
      // The filter reference stays fixed while its matrix animates.
      if (view.tintR === 1 && view.tintG === 1 && view.tintB === 1) {
        view.el.style.filter = `url(#${view.tintId})`;
      }
    }
    view.tintR = r;
    view.tintG = g;
    view.tintB = b;
  }
  const blendMode = slot.blend;
  if (view.blendMode !== blendMode) {
    view.el.style.mixBlendMode = BLEND_CSS[blendMode];
    view.blendMode = blendMode;
  }
  if (!view.visible) {
    view.el.style.display = '';
    view.visible = true;
  }
}

export function appendTintDefs(root: HTMLElement): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';
  root.appendChild(svg);
  return svg;
}

export function appendTintMatrix(defs: SVGSVGElement, view: SlotView): SVGFEColorMatrixElement {
  const filter = document.createElementNS(SVG_NS, 'filter');
  view.tintId = `rig-play-tint-${tintFilterSeq++}`;
  filter.setAttribute('id', view.tintId);
  // Filter math must happen in sRGB to match Spine's color multiply
  // (SVG filters default to linearRGB).
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  const matrix = document.createElementNS(SVG_NS, 'feColorMatrix');
  matrix.setAttribute('in', 'SourceGraphic');
  matrix.setAttribute('type', 'matrix');
  filter.appendChild(matrix);
  defs.appendChild(filter);
  view.tintMatrix = matrix;
  return matrix;
}

export function releaseSlotElement(view: SlotView): void {
  view.el.remove();
  if (view.kind !== 'image') {
    const canvas = view.el as HTMLCanvasElement;
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function slotView(root: HTMLElement, views: Map<string, SlotView>, slot: string, kind: SlotKind): SlotView {
  let view = views.get(slot);
  if (view && view.kind !== kind) {
    releaseSlotElement(view);
    view.tintMatrix?.parentElement?.remove();
    view = undefined;
  }
  if (!view) {
    const el = kind === 'image' ? document.createElement('img') : document.createElement('canvas');
    if (el instanceof HTMLImageElement) el.draggable = false;
    el.style.position = 'absolute';
    el.style.left = '0';
    el.style.top = '0';
    el.style.transformOrigin = '0 0';
    el.style.pointerEvents = 'none';
    el.style.userSelect = 'none';
    el.style.display = 'none';
    view = {
      kind,
      el,
      regionName: '',
      regionSource: null,
      regionW: NaN,
      regionH: NaN,
      regionRatio: -1,
      rasterUrl: null,
      rasterWidth: 0,
      rasterHeight: 0,
      visible: false,
      zIndex: -1,
      opacity: 1,
      blendMode: 'Normal',
      transform: '',
      a: NaN, b: NaN, c: NaN, d: NaN, e: NaN, f: NaN,
      clipPath: '',
      clipRevision: -1,
      clipW: 0,
      clipH: 0,
      tintR: 1,
      tintG: 1,
      tintB: 1,
      tintValues: '',
      tintId: '',
      tintMatrix: null,
      canvasW: 0,
      canvasH: 0,
      cssW: 0,
      cssH: 0,
      meshRatio: -1,
      meshUvs: null,
      meshTriangles: null,
      meshPage: null,
      meshPma: false,
      meshJob: null,
      meshSequenceIndex: -1,
      meshExpand: -1,
      meshSourceRect: '',
      meshVertexCount: -1,
      meshBackendDrawn: '',
      meshVertices: new Float64Array(0),
      meshOriginX: 0,
      meshOriginY: 0,
      drawnIn: 0,
    };
    views.set(slot, view);
    root.appendChild(el);
  }
  return view;
}
