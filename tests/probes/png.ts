

// --- premultiplied atlas pages (`pma: true`, #37) ---------------------------

/**
 * Fixtures for premultiplied pages, built here rather than committed.
 *
 * The repository's own atlas has no `pma:` line, so nothing in the suite ever
 * drew such a page. What follows makes one out of the page that ships: the same
 * artwork with `rgb = round(rgb * a / 255)` written into it, under the same
 * atlas text plus `pma: true`. Rendered correctly, the two must produce the
 * same picture — which is the whole test.
 *
 * The twin is encoded here, byte by byte, instead of through `canvas.toBlob`.
 * A 2D canvas stores premultiplied colour, so writing values into one and
 * encoding them back out quantizes them at low alpha (measured: up to ~12 of
 * 255 around alpha 11, on both engines) — the fixture would then carry an error
 * of the same order as the thing being measured. Reading the *source* page
 * through a canvas is safe by contrast: the premultiplied product survives that
 * round trip exactly, and the premultiplied product is all the twin holds.
 */

/** CRC-32 table (PNG chunk checksums). */
const PNG_CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function pngCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = PNG_CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngAdler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, pngCrc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * RGBA8 PNG bytes holding exactly `pixels` — no filtering (filter byte 0 per
 * row) and stored deflate blocks, so the file says what was handed in and the
 * encoder needs neither a dependency nor `CompressionStream`.
 */
export function encodePng(pixels: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const stride = 1 + width * 4;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    raw.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const zlib = new Uint8Array(2 + blocks * 5 + raw.length + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let at = 2;
  for (let block = 0; block < blocks; block++) {
    const start = block * 65535;
    const length = Math.min(65535, raw.length - start);
    zlib[at++] = block === blocks - 1 ? 1 : 0;
    zlib[at++] = length & 0xff;
    zlib[at++] = (length >> 8) & 0xff;
    zlib[at++] = ~length & 0xff;
    zlib[at++] = (~length >> 8) & 0xff;
    zlib.set(raw.subarray(start, start + length), at);
    at += length;
  }
  new DataView(zlib.buffer).setUint32(at, pngAdler32(raw));
  const ihdr = new Uint8Array(13);
  const header = new DataView(ihdr.buffer);
  header.setUint32(0, width);
  header.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

/** A blob URL for those pixels as a PNG. The caller owns it. */
export function pngUrl(pixels: Uint8ClampedArray, width: number, height: number): string {
  const png = encodePng(pixels, width, height);
  // The array is freshly allocated, so its buffer is exactly its bytes.
  return URL.createObjectURL(new Blob([png.buffer as ArrayBuffer], { type: 'image/png' }));
}

/** An image's pixels as a canvas reads them back (straight alpha). */
export function readImagePixels(image: HTMLImageElement): {
  data: Uint8ClampedArray;
  width: number;
  height: number;
} {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(image, 0, 0);
  return { data: ctx.getImageData(0, 0, width, height).data, width, height };
}

/** `rgb = round(rgb * a / 255)` — the exporter's premultiply, on a copy. */
export function premultiplied(pixels: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels.length);
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3];
    out[i] = Math.round((pixels[i] * a) / 255);
    out[i + 1] = Math.round((pixels[i + 1] * a) / 255);
    out[i + 2] = Math.round((pixels[i + 2] * a) / 255);
    out[i + 3] = a;
  }
  return out;
}
