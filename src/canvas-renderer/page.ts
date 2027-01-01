/** An image can finish loading without changing identity. Use the same
 * readiness check for the dirty signature and both raster paths. */
export function drawablePage(pages: ReadonlyMap<string, HTMLImageElement>, key: string) {
  const page = pages.get(key);
  return page?.complete && page.naturalWidth > 0 && page.naturalHeight > 0 ? page : undefined;
}
