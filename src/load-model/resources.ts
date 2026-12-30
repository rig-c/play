export type FetchModel = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function resolveAgainstModel(pageName: string, modelUrl: string): string {
  return new URL(pageName, new URL(modelUrl, document.baseURI)).href;
}

export async function fetchText(fetchImpl: FetchModel, url: string): Promise<string> {
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`);
  return response.text();
}

export function loadImage(url: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (crossOrigin !== undefined) image.crossOrigin = crossOrigin as HTMLImageElement['crossOrigin'];
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Failed to load page image: ${url}`));
    image.src = url;
  });
}

/** The URL's path without its query or fragment, lower-cased — what the export check reads. */
export function pathOf(url: string): string {
  return url.split(/[?#]/, 1)[0].toLowerCase();
}
