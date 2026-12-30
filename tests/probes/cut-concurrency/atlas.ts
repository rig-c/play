import { type PageLayout } from '../../../src/index';
import { parseAtlas } from '../../atlasLayout';
import { makePageImage } from '../images';

/** Reads an atlas text into a page layout and paints one image per page. */
export async function paintAtlas(
  text: string,
  sizes: Record<string, { width: number; height: number }>,
): Promise<{
  layout: PageLayout[];
  pageImages: Map<string, HTMLImageElement>;
  pageUrls: string[];
}> {
  const layout = parseAtlas(text);
  const pageImages = new Map<string, HTMLImageElement>();
  const pageUrls: string[] = [];
  for (const page of layout) {
    const size = sizes[page.name] ?? { width: page.width, height: page.height };
    const painted = await makePageImage(size.width, size.height);
    pageImages.set(page.name, painted.image);
    pageUrls.push(painted.url);
  }
  return { layout, pageImages, pageUrls };
}
