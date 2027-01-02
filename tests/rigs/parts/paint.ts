export type RGB = [number, number, number];

/** Signed distance (px, negative inside) from a pixel centre to a part's outline. */
export type Shape = (x: number, y: number) => number;

export function roundedRect(w: number, h: number, inset: number, radius: number): Shape {
  const hw = w / 2 - inset;
  const hh = h / 2 - inset;
  return (x, y) => {
    const qx = Math.abs(x - w / 2) - (hw - radius);
    const qy = Math.abs(y - h / 2) - (hh - radius);
    const ox = Math.max(qx, 0);
    const oy = Math.max(qy, 0);
    return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - radius;
  };
}

export function ellipse(w: number, h: number, inset: number): Shape {
  const rx = w / 2 - inset;
  const ry = h / 2 - inset;
  return (x, y) => {
    const dx = (x - w / 2) / rx;
    const dy = (y - h / 2) / ry;
    // A distance scaled by the smaller radius — exact on a circle, close
    // enough on these mild ellipses for an antialiased edge and a halo.
    return (Math.hypot(dx, dy) - 1) * Math.min(rx, ry);
  };
}

/** A teardrop pointing up: a circle at the bottom drawn out to a point at the top. */
export function teardrop(w: number, h: number, inset: number): Shape {
  const r = w / 2 - inset;
  const cy = h - inset - r;
  const tip = inset;
  return (x, y) => {
    const dx = x - w / 2;
    const dy = y - cy;
    if (y >= cy) return Math.hypot(dx, dy) - r;
    // Between the tip and the circle's equator the half-width narrows linearly.
    const t = (cy - y) / (cy - tip);
    const half = r * (1 - t);
    return Math.max(Math.abs(dx) - half, tip - y);
  };
}

export interface Look {
  base: RGB;
  /** Stripe brightness offset, ± on alternate stripes. 0 = no stripes. */
  stripe: number;
  /** Stripe period in px, along x + y. */
  period: number;
  /** Width of the dark rim inside the outline, px. */
  rim: number;
  /** Halo width outside the outline, px, and its peak alpha. */
  halo: number;
  haloAlpha: number;
  /** Top-to-bottom brightness ramp, added at the top and subtracted at the bottom. */
  ramp: number;
  /**
   * Hairlines: every `lines`-th texel column and row (offset per part) darkened
   * by `lineDark`. 0 = none. One texel wide and high-contrast, they are the
   * detail a resample treats differently from a 1:1 copy — what the cut-rule
   * comparison needs to see a page drawn at another resolution at all.
   */
  lines: number;
  lineDark: number;
}

const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

/** One part: the shape, coloured by `look`, supersampled 4 × 4 per pixel. */
export function paint(w: number, h: number, shape: Shape, look: Look): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  const S = 4;
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      // Straight-alpha accumulation: colour weighted by coverage, then divided.
      let a = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = px + (sx + 0.5) / S;
          const y = py + (sy + 0.5) / S;
          const d = shape(x, y);
          let sampleA: number;
          let colour: RGB;
          if (d <= 0) {
            sampleA = 1;
            const shade = look.ramp * (1 - (2 * y) / h);
            const band = look.stripe && Math.floor((x + y) / (look.period / 2)) % 2 === 0 ? look.stripe : -look.stripe;
            const rim = -d < look.rim ? -60 : 0;
            const line =
              look.lines && (Math.floor(x) % look.lines === 0 || Math.floor(y) % (look.lines + 1) === 0)
                ? -look.lineDark
                : 0;
            colour = [
              look.base[0] + shade + band + rim + line,
              look.base[1] + shade + band + rim + line,
              look.base[2] + shade + band + rim + line,
            ];
          } else if (d < look.halo) {
            // Linear falloff: every alpha from haloAlpha down to 0 occurs.
            sampleA = (look.haloAlpha / 255) * (1 - d / look.halo);
            colour = [look.base[0] * 0.35, look.base[1] * 0.35, look.base[2] * 0.35];
          } else {
            continue;
          }
          a += sampleA;
          r += colour[0] * sampleA;
          g += colour[1] * sampleA;
          b += colour[2] * sampleA;
        }
      }
      const i = (py * w + px) * 4;
      if (a === 0) continue;
      out[i] = clamp(r / a);
      out[i + 1] = clamp(g / a);
      out[i + 2] = clamp(b / a);
      out[i + 3] = clamp((a / (S * S)) * 255);
    }
  }
  return out;
}

/** A soft radial glow: colour constant, alpha falling smoothly from the centre to 0 at the edge. */
export function glow(w: number, h: number, colour: RGB, peak: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const dx = (px + 0.5 - w / 2) / (w / 2);
      const dy = (py + 0.5 - h / 2) / (h / 2);
      const t = Math.max(0, 1 - Math.hypot(dx, dy));
      const i = (py * w + px) * 4;
      out[i] = colour[0];
      out[i + 1] = colour[1];
      out[i + 2] = colour[2];
      out[i + 3] = clamp(peak * t * t);
    }
  }
  return out;
}

export function look(base: RGB, overrides: Partial<Look> = {}): Look {
  return { base, stripe: 22, period: 10, rim: 3, halo: 6, haloAlpha: 150, ramp: 30, lines: 0, lineDark: 0, ...overrides };
}
