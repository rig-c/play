import { alive, loadImage, trackObjectUrls } from './images';
import { loadModel, RigPlayer } from '../../src/index';
import { CanvasRenderer } from '../../src/CanvasRenderer';

export interface LoaderProbeResult {
  spec: string;
  animations: string[];
  pageCount: number;
  regionCount: number;
  /** Region URLs the loader minted, and what its dispose() revoked. */
  createdUrls: string[];
  revokedUrls: string[];
  /** Elements the renderer put in the root for one rendered frame. */
  imageCount: number;
  canvasCount: number;
  /** Root children left after player.dispose(). */
  rootChildrenAfterDispose: number;
  aliveAfter: Record<string, boolean>;
}

export interface LoaderFailure {
  message: string;
  createdUrls: string[];
  revokedUrls: string[];
  /** Every URL the load asked its fetch for, in order. */
  fetched: string[];
}

export interface LoaderFailureProbeResult {
  spineJson: LoaderFailure;
  spineSkel: LoaderFailure;
  foreignSpec: LoaderFailure;
  http: LoaderFailure;
  missingPage: LoaderFailure;
}

export interface SharedAssetsProbeResult {
  /** Object URLs minted while the one load ran. */
  createdUrls: string[];
  /** Object URLs minted while two players were built and drawn from it: players own no bitmaps. */
  playerCreatedUrls: string[];
  regionCount: number;
  /** <img>/<canvas> each player put in its own root for one frame. */
  firstElementCount: number;
  secondElementCount: number;
  secondCanvasCount: number;
  /** Sampled after the first player was disposed: the assets are the caller's. */
  aliveAfterFirstDispose: Record<string, boolean>;
  /** The survivor's elements after the first player went. */
  secondElementsAfterFirstDispose: number;
  /** Object URLs revoked by assets.dispose(), which is called twice. */
  revokedUrls: string[];
  aliveAfter: Record<string, boolean>;
}

export interface RegionLoadingProbeResult {
  /** `regions: 'none'`: no cut, no blob, the canvas mode draws, the DOM mode is refused by name. */
  none: {
    regionCount: number;
    createdUrls: number;
    pageCount: number;
    domRefusal: string;
    canvasElements: number;
    canvasDrew: boolean;
    switchRefusal: string;
    modeAfterSwitch: string;
    revokedOnDispose: number;
  };
  /** `regions: 'data'`: every cut is a `data:image/png` URL, nothing minted, nothing freed, the same pixels as the blob cut. */
  data: {
    regionCount: number;
    dataUrls: number;
    passThroughUrls: number;
    createdUrls: number;
    imageCount: number;
    pixelMismatches: number;
    comparedRegions: number;
    revokedOnDispose: number;
  };
}

/**
 * End-to-end: the loader against a real `rigc build` output — the packed
 * build, so every region is cut from a shared page and mints a blob URL.
 */
const LOADER_RIG = '/rigs/flex-packed/skeleton.model.json';

export async function loaderProbe(): Promise<LoaderProbeResult> {
  const load = await trackObjectUrls(() => loadModel({ modelUrl: LOADER_RIG }));
  const assets = load.result;

  // One rendered frame proves the pieces are wired to each other, not just
  // present: page images on the mesh tier and region bitmaps on the rigid one.
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const player = new RigPlayer(root, assets);
  player.play(assets.animations[0].name);
  player.seek(1.2);
  player.draw();
  const imageCount = root.querySelectorAll('img').length;
  const canvasCount = root.querySelectorAll('canvas').length;
  player.dispose();

  // Twice: dispose() is documented as idempotent.
  const release = await trackObjectUrls(async () => {
    assets.dispose();
    assets.dispose();
  });

  return {
    spec: assets.spec,
    animations: assets.animations.map((animation) => animation.name),
    pageCount: assets.pageImages.size,
    regionCount: assets.regionImages.size,
    createdUrls: load.created,
    revokedUrls: release.revoked,
    imageCount,
    canvasCount,
    rootChildrenAfterDispose: root.childElementCount,
    aliveAfter: await alive(load.created),
  };
}

/** Runs a load that must fail, and reports what it left behind and what it fetched. */
async function failedLoad(
  options: Parameters<typeof loadModel>[0],
): Promise<LoaderFailure> {
  const fetched: string[] = [];
  const inner = options.fetch ?? fetch;
  const counting: typeof globalThis.fetch = (input, init) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return inner(input, init);
  };
  const attempt = await trackObjectUrls(async () => {
    try {
      await loadModel({ ...options, fetch: counting });
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  return {
    message: attempt.result,
    createdUrls: attempt.created,
    revokedUrls: attempt.revoked,
    fetched,
  };
}

/**
 * The ways a load is refused, and what each leaves behind: a Spine export
 * (refused by name before anything is fetched), a document of a spec the core
 * does not read, a document that never arrives, and a page image that never
 * arrives — the last after the document was read and before anything was cut.
 */
export async function loaderFailureProbe(): Promise<LoaderFailureProbeResult> {
  const answer = (body: string, status = 200): typeof globalThis.fetch => () =>
    Promise.resolve(new Response(body, { status }));
  const spineJson = await failedLoad({ modelUrl: '/rigs/flex/skeleton.json' });
  // Refused by its name before any fetch, so no such file has to exist.
  const spineSkel = await failedLoad({ modelUrl: '/rigs/flex/skeleton.skel' });
  const foreignSpec = await failedLoad({
    modelUrl: '/rigs/flex/skeleton.model.json',
    fetch: answer(JSON.stringify({ spec: 'rigc-compiled/9' })),
  });
  const http = await failedLoad({
    modelUrl: '/rigs/flex/skeleton.model.json',
    fetch: answer('', 404),
  });
  const missingPage = await failedLoad({
    modelUrl: LOADER_RIG,
    resolvePage: (name, modelUrl) =>
      new URL(`missing-${name}`, new URL(modelUrl, document.baseURI)).href,
  });
  return { spineJson, spineSkel, foreignSpec, http, missingPage };
}

/**
 * One load, two players: the regions are cut once, both players draw from the
 * one map, and disposing a player disposes nothing of the assets — the shape
 * a page showing one rig several times has.
 */
export async function sharedAssetsProbe(): Promise<SharedAssetsProbeResult> {
  const load = await trackObjectUrls(() => loadModel({ modelUrl: LOADER_RIG }));
  const assets = load.result;

  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  // The second root belongs to this probe; every other probe must still see
  // the page it knows.
  const secondRoot = document.createElement('div');
  secondRoot.style.cssText = 'position: absolute; left: 0; top: 0';
  document.body.append(secondRoot);

  const built = await trackObjectUrls(async () => {
    const first = new RigPlayer(root, assets);
    const second = new RigPlayer(secondRoot, assets, { skin: assets.skins[0] });
    for (const player of [first, second]) {
      player.play(assets.animations[0].name);
      player.seek(0.5);
      player.draw();
    }
    return { first, second };
  });
  const { first, second } = built.result;
  const firstElementCount = root.querySelectorAll('img, canvas').length;
  const secondElementCount = secondRoot.querySelectorAll('img, canvas').length;
  const secondCanvasCount = secondRoot.querySelectorAll('canvas').length;

  first.dispose();
  const aliveAfterFirstDispose = await alive(load.created);
  second.frame(1 / 60);
  const secondElementsAfterFirstDispose = secondRoot.querySelectorAll('img, canvas').length;
  second.dispose();
  secondRoot.remove();

  // Twice: dispose() is documented as idempotent.
  const release = await trackObjectUrls(async () => {
    assets.dispose();
    assets.dispose();
  });

  return {
    createdUrls: load.created,
    playerCreatedUrls: built.created,
    regionCount: assets.regionImages.size,
    firstElementCount,
    secondElementCount,
    secondCanvasCount,
    aliveAfterFirstDispose,
    secondElementsAfterFirstDispose,
    revokedUrls: release.revoked,
    aliveAfter: await alive(load.created),
  };
}

/**
 * `loadModel({ regions })` (#74, item 2): `'none'` for a canvas-only load and
 * `'data'` for `data:` URLs in place of `blob:`. The oracle for the `data:`
 * pixels is the default load's blob cut of the same rig, decoded and compared
 * byte for byte.
 */
export async function regionLoadingProbe(): Promise<RegionLoadingProbeResult> {
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();

  const noneLoad = await trackObjectUrls(() => loadModel({ modelUrl: LOADER_RIG, regions: 'none' }));
  const none = noneLoad.result;
  let canvasPlayer: RigPlayer | undefined;
  let noneDisposed = false;
  let domPlayer: RigPlayer | undefined;
  let blobAssets: Awaited<ReturnType<typeof loadModel>> | undefined;
  let data: Awaited<ReturnType<typeof loadModel>> | undefined;
  let dataDisposed = false;
  try {
    let domRefusal = '';
    try {
      new RigPlayer(root, none);
    } catch (error) {
      domRefusal = error instanceof Error ? error.message : String(error);
    }
    canvasPlayer = new RigPlayer(root, none, { mode: 'canvas' });
    canvasPlayer.play(none.animations[0].name);
    canvasPlayer.seek(1.2);
    canvasPlayer.draw();
    const canvasElements = root.querySelectorAll('canvas').length;
    const canvasRenderer = canvasPlayer.renderer as CanvasRenderer;
    const canvasDrew = canvasRenderer.blits > 0 || canvasRenderer.drawCalls > 0;
    let switchRefusal = '';
    try {
      canvasPlayer.mode = 'dom';
    } catch (error) {
      switchRefusal = error instanceof Error ? error.message : String(error);
    }
    const modeAfterSwitch = canvasPlayer.mode;
    canvasPlayer.dispose();
    canvasPlayer = undefined;
    const noneRelease = await trackObjectUrls(async () => {
      none.dispose();
      noneDisposed = true;
    });

    blobAssets = await loadModel({ modelUrl: LOADER_RIG });
    const dataLoad = await trackObjectUrls(() => loadModel({ modelUrl: LOADER_RIG, regions: 'data' }));
    data = dataLoad.result;
    let dataUrls = 0;
    let passThroughUrls = 0;
    for (const image of data.regionImages.values()) {
      if (image.url.startsWith('data:image/png')) dataUrls++;
      else passThroughUrls++;
    }
    root.replaceChildren();
    domPlayer = new RigPlayer(root, data);
    domPlayer.play(data.animations[0].name);
    domPlayer.seek(1.2);
    domPlayer.draw();
    const imageCount = root.querySelectorAll('img').length;
    domPlayer.dispose();
    domPlayer = undefined;

    const decode = async (url: string): Promise<Uint8ClampedArray> => {
      const image = await loadImage(url);
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    let pixelMismatches = 0;
    let comparedRegions = 0;
    for (const [name, image] of data.regionImages) {
      const reference = blobAssets.regionImages.get(name);
      if (!reference) continue;
      const [a, b] = await Promise.all([decode(image.url), decode(reference.url)]);
      comparedRegions++;
      if (a.length !== b.length) {
        pixelMismatches++;
        continue;
      }
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
          pixelMismatches++;
          break;
        }
      }
    }
    const dataRelease = await trackObjectUrls(async () => {
      data!.dispose();
      dataDisposed = true;
    });
    blobAssets.dispose();
    blobAssets = undefined;

    return {
      none: {
        regionCount: none.regionImages.size,
        createdUrls: noneLoad.created.length,
        pageCount: none.pageImages.size,
        domRefusal,
        canvasElements,
        canvasDrew,
        switchRefusal,
        modeAfterSwitch,
        revokedOnDispose: noneRelease.revoked.length,
      },
      data: {
        regionCount: data.regionImages.size,
        dataUrls,
        passThroughUrls,
        createdUrls: dataLoad.created.length,
        imageCount,
        pixelMismatches,
        comparedRegions,
        revokedOnDispose: dataRelease.revoked.length,
      },
    };
  } finally {
    canvasPlayer?.dispose();
    domPlayer?.dispose();
    if (!noneDisposed) none.dispose();
    if (data && !dataDisposed) data.dispose();
    blobAssets?.dispose();
  }
}
