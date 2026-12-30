import type { PosedFrame } from '../../src/posedFrame';
import { pngUrl, premultiplied, readImagePixels } from './png';
import { cutRulePageImage } from './cutRule';
import { loadImage } from './images';

/** A frame whose every slot declares its page premultiplied — what a `pma: true` document makes. */
export function withPmaSlots(frame: PosedFrame): PosedFrame {
  return { order: frame.order.map((slot) => ({ ...slot, pma: true })) };
}

/**
 * The premultiplied twin of a page image, as a blob URL the caller owns.
 *
 * The source is read through a canvas, which quantizes straight colour at low
 * alpha — but not the premultiplied *product*, which is all that is written
 * here, so the twin holds exactly `round(rgb * a / 255)` of the original file.
 */
function premultipliedTwin(page: HTMLImageElement): {
  url: string;
  width: number;
  height: number;
} {
  const { data, width, height } = readImagePixels(page);
  return { url: pngUrl(premultiplied(data), width, height), width, height };
}

/** Twin page images by page scale, minted once per document (like cutRulePages). */
const pmaTwins = new Map<number, Promise<{ image: HTMLImageElement; url: string }>>();

export function pmaTwinPage(scale: number): Promise<{ image: HTMLImageElement; url: string }> {
  const cached = pmaTwins.get(scale);
  if (cached) return cached;
  const built = (async () => {
    const straight = await cutRulePageImage(scale);
    const twin = premultipliedTwin(straight);
    return { image: await loadImage(twin.url), url: twin.url };
  })();
  pmaTwins.set(scale, built);
  return built;
}
