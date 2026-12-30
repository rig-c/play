import { cutRulePageImage, rigidPageSource } from '../cutRule';
import { withPma } from '../../atlasLayout';
import { type PageLayout, type RegionImage, unpackRegions } from '../../../src/index';
import { pmaTwinPage, withPmaSlots } from '../pmaFixture';
import { frameAt, rigidOnly } from '../../rigFrames';
import { DomRenderer } from '../../../src/DomRenderer';

/**
 * A capturable stage for the same pose drawn from a straight page and from its
 * premultiplied twin.
 *
 * Same geometry, same skeleton, same backend: the only variable is which alpha
 * convention the page's texels are in and whether the atlas says so. Correctly
 * handled, the two captures are the same picture — every difference left is the
 * 8-bit un-premultiply at low alpha (see pmaFixtureProbe for its ceiling).
 *
 * `skeleton: 'ess'` draws the rig's rigid slots only, so it exercises the rigid
 * tier (cuts in <img>); `'pro'` is the whole frame, meshes included, on
 * whichever backend is asked for. The specs screenshot `#pma-stage` between
 * calls, so each call opens by tearing down what the previous one left.
 */
export interface PmaStageOptions {
  /** Which page: the one that ships, or its premultiplied twin + `pma: true`. */
  page: 'straight' | 'pma';
  /** 'ess' = the rigid slots only, 'pro' = the whole frame, mesh tier included. */
  skeleton: 'ess' | 'pro';
  backend: 'canvas2d' | 'webgl';
  animation: string;
  time: number;
  /** Page image resolution, as a multiple of the declared size. 1 = as shipped. */
  pageScale: number;
}

export interface PmaStageResult {
  /** What the page layout declares — the flag has to have arrived. */
  pagePma: boolean;
  pageSize: { width: number; height: number };
  /** Rigid slots and mesh canvases in the root. */
  imageCount: number;
  canvasCount: number;
  /** The backend that actually rasterized, and how many meshes it drew. */
  backendActive: string;
  meshesDrawn: number;
  /** Union of the slot boxes, in stage coordinates — the stage must contain it. */
  contentBox: { x: number; y: number; width: number; height: number };
}

export const PMA_STAGE = {
  width: 400,
  height: 440,
  originX: 180,
  originY: 420,
  scale: 0.5,
  background: '#14161a',
};

let pmaStageEl: HTMLDivElement | null = null;

let pmaLive: DomRenderer | null = null;

/** Page layout, page image and region bitmaps for one page variant. */
interface PmaScene {
  layout: PageLayout[];
  image: HTMLImageElement;
  pageImages: Map<string, HTMLImageElement>;
  regionImages: Map<string, RegionImage>;
}

/**
 * Scenes by page variant, scale and skeleton, built once per document.
 *
 * Above all the bitmaps: unpacking per call would hand every capture a blob the
 * compositor has never rastered, and chromium raises the raster quality of a
 * scaled image a frame or two after its first paint (the cut-rule stage
 * measures that at 23,612 pixels). Cold-against-warm is then a difference
 * between *captures*, not between pages. Kept for the document's lifetime on
 * purpose: the bitmaps are the cache.
 */
const pmaScenes = new Map<string, Promise<PmaScene>>();

export function pmaScene(options: PmaStageOptions): Promise<PmaScene> {
  const key = `${options.page}@${options.pageScale}`;
  const cached = pmaScenes.get(key);
  if (cached) return cached;
  const built = (async (): Promise<PmaScene> => {
    const source = await rigidPageSource();
    const image =
      options.page === 'pma'
        ? (await pmaTwinPage(options.pageScale)).image
        : await cutRulePageImage(options.pageScale);
    const layout = options.page === 'pma' ? withPma(source.layout) : source.layout;
    const pageImages = new Map([[source.pageName, image]]);
    const regionImages = await unpackRegions(layout, pageImages);
    return { layout, image, pageImages, regionImages };
  })();
  pmaScenes.set(key, built);
  return built;
}

function pmaStageElement(): HTMLDivElement {
  if (pmaStageEl) return pmaStageEl;
  const stage = document.createElement('div');
  stage.id = 'pma-stage';
  stage.style.cssText =
    `position: absolute; left: 0; top: 0; overflow: hidden;` +
    `width: ${PMA_STAGE.width}px; height: ${PMA_STAGE.height}px;` +
    `background: ${PMA_STAGE.background};`;
  document.body.append(stage);
  pmaStageEl = stage;
  return stage;
}

export async function pmaStage(options: PmaStageOptions): Promise<PmaStageResult> {
  if (pmaLive) {
    pmaLive.dispose();
    pmaLive = null;
  }

  const source = await rigidPageSource();
  const { layout, image, pageImages, regionImages } = await pmaScene(options);
  const posed = frameAt(source.assets, options.animation, options.time);
  const whole = options.page === 'pma' ? withPmaSlots(posed) : posed;
  const frame = options.skeleton === 'ess' ? rigidOnly(whole) : whole;

  const stage = pmaStageElement();
  stage.replaceChildren();
  const root = document.createElement('div');
  root.style.cssText =
    `position: absolute; left: ${PMA_STAGE.originX}px; top: ${PMA_STAGE.originY}px;` +
    `transform-origin: 0 0; transform: scale(${PMA_STAGE.scale});`;
  stage.append(root);

  const renderer = new DomRenderer(root, regionImages, pageImages);
  renderer.meshBackend = options.backend;
  // The stage is drawn at half scale, so raster at the resolution it shows at.
  renderer.pixelRatio = (window.devicePixelRatio || 1) * PMA_STAGE.scale;
  renderer.render(frame);
  pmaLive = renderer;

  const images = [...root.querySelectorAll('img')];
  await Promise.all(images.map((img) => img.decode().catch(() => {})));
  // Same settling as the cut-rule stage: a freshly decoded bitmap is not yet a
  // settled raster, and a capture mid-escalation reads as a difference.
  for (let frame = 0; frame < 8; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }

  const stageBox = stage.getBoundingClientRect();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of root.children) {
    const box = el.getBoundingClientRect();
    minX = Math.min(minX, box.left - stageBox.left);
    minY = Math.min(minY, box.top - stageBox.top);
    maxX = Math.max(maxX, box.right - stageBox.left);
    maxY = Math.max(maxY, box.bottom - stageBox.top);
  }
  const round = (value: number): number => Math.round(value * 100) / 100;

  return {
    pagePma: layout[0]?.pma ?? false,
    pageSize: { width: image.naturalWidth, height: image.naturalHeight },
    imageCount: images.length,
    canvasCount: root.querySelectorAll('canvas').length,
    backendActive: renderer.meshBackendActive,
    meshesDrawn: renderer.meshCount,
    contentBox: {
      x: round(minX),
      y: round(minY),
      width: round(maxX - minX),
      height: round(maxY - minY),
    },
  };
}
