import { RIGID_POSE, rigidPageSource } from '../cutRule';
import { loadImage } from '../images';
import { straightAlphaDerivations } from '../../../src/DomTexture';
import { withPma } from '../../atlasLayout';
import { revokeRegions, unpackRegions } from '../../../src/index';
import { pmaTwinPage, withPmaSlots } from '../pmaFixture';
import { frameAt } from '../../rigFrames';
import { DomRenderer } from '../../../src/DomRenderer';

export interface PmaDerivationProbeResult {
  /** Derivations a straight-alpha load and two renderers cause: must be 0. */
  straightDerivations: number;
  /** The same over a premultiplied page: must be 1, shared by all three. */
  pmaDerivations: number;
  /** Both backends must have actually run, or the count proves less. */
  backendsActive: string[];
  meshesDrawn: number[];
}

/**
 * One derivation per page image, whoever asks for it.
 *
 * `unpackRegions` and every renderer on both backends go over the same
 * premultiplied page; the counter must move by exactly one. Each run uses its
 * own freshly loaded page element, so the weak cache starts empty however many
 * probes ran before this one.
 */
export async function pmaDerivationProbe(): Promise<PmaDerivationProbeResult> {
  const source = await rigidPageSource();
  const twin = await pmaTwinPage(1);
  const root = document.createElement('div');
  root.style.cssText = 'position: absolute; left: 0; top: 0; visibility: hidden';
  document.body.append(root);
  const backendsActive: string[] = [];
  const meshesDrawn: number[] = [];

  async function run(variant: 'straight' | 'pma'): Promise<number> {
    // A fresh element: the cache is keyed by the image, so a page another probe
    // already derived would make this count nothing.
    const image = await loadImage(variant === 'pma' ? twin.url : source.page.src);
    const layout = variant === 'pma' ? withPma(source.layout) : source.layout;
    const pageImages = new Map([[source.pageName, image]]);
    const posed = frameAt(source.assets, RIGID_POSE.animation, RIGID_POSE.time);
    const frame = variant === 'pma' ? withPmaSlots(posed) : posed;

    const before = straightAlphaDerivations();
    const regionImages = await unpackRegions(layout, pageImages);

    const renderers = (['canvas2d', 'webgl'] as const).map((backend) => {
      const renderer = new DomRenderer(root, regionImages, pageImages);
      renderer.meshBackend = backend;
      renderer.render(frame);
      if (variant === 'pma') {
        backendsActive.push(renderer.meshBackendActive);
        meshesDrawn.push(renderer.meshCount);
      }
      return renderer;
    });
    const derivations = straightAlphaDerivations() - before;

    for (const renderer of renderers) renderer.dispose();
    root.replaceChildren();
    revokeRegions(regionImages);
    return derivations;
  }

  const straightDerivations = await run('straight');
  const pmaDerivations = await run('pma');
  root.remove();
  return { straightDerivations, pmaDerivations, backendsActive, meshesDrawn };
}
