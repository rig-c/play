import type { PosedClip } from '../posedFrame.js';
import { copyClipToCss, localClipPath, rootClipPath } from './clip-path.js';
import { acceptClip } from './frame.js';
import type { SlotView } from './slot-view.js';

export interface ClipHost {
  clipping: boolean;
  clipCount: number;
  clipSkipCount: number;
  clipWriteCount: number;
}

/**
 * Owns the element-level CSS `clip-path` state machine for `DomRenderer`:
 * active clip caching, per-frame deduplication, and borrowing/restoring the
 * caller's inline `clip-path` on the root fast path.
 */
export class ClipState {
  /** True while the active clip is served by one clip-path on the root. */
  onRoot = false;
  /** The clip whose polygon is loaded in `polygon`, if any. */
  private active: PosedClip | null = null;
  /** The clips counted so far this frame, applied or skipped — one count each. */
  private readonly seen = new Map<PosedClip, boolean>();
  private inverse = false;
  /** The active clip polygon in CSS space (Y already negated), flat x,y. */
  private polygon = new Float64Array(0);
  private polygonLength = 0;
  /** Tracks the copied coordinates, length and inverse flag across borrowed frames. */
  private revision = 0;
  private rootRevision = -1;
  /**
   * The root's inline `clip-path` before this renderer borrowed it; null means
   * not borrowed. The root belongs to the caller, so the fast path gives back
   * exactly the string it found.
   */
  private rootSaved: string | null = null;
  /** Inline priority belongs to the caller along with the value. */
  private rootSavedPriority = '';
  /** Last clip-path string written to the root, to skip no-op style writes. */
  private rootWritten = '';

  constructor(private readonly root: HTMLElement) {}

  beginFrame(): void {
    this.active = null;
    this.onRoot = false;
    if (this.seen.size) this.seen.clear();
  }

  activateRoot(host: ClipHost, clip: PosedClip, ensureScratch: (count: number) => Float32Array): void {
    this.use(host, clip, ensureScratch);
    if (!this.active) return;
    this.onRoot = true;
    if (this.rootSaved === null || this.rootRevision !== this.revision) {
      this.writeRoot(host, rootClipPath(this.polygon, this.polygonLength));
      this.rootRevision = this.revision;
    }
  }

  use(host: ClipHost, clip: PosedClip | undefined, ensureScratch: (count: number) => Float32Array): void {
    if (clip && clip === this.active) return;
    if (!clip || !acceptClip(clip, this.seen, host)) {
      this.active = null;
      return;
    }
    const count = clip.polygon.length;
    const polygon = clip.polygon;
    const world = ensureScratch(count);
    for (let v = 0; v < count; v++) {
      world[v] = polygon[v];
      // Finite doubles can still overflow while rounding to the CSS-space input.
      if (!Number.isFinite(world[v])) {
        this.seen.set(clip, false);
        this.active = null;
        host.clipCount--;
        host.clipSkipCount++;
        return;
      }
    }
    if (this.polygon.length < count) this.polygon = new Float64Array(count);
    const changed = copyClipToCss(world, this.polygon, count);
    if (changed || count !== this.polygonLength || this.inverse !== clip.inverse) this.revision++;
    this.polygonLength = count;
    this.active = clip;
    this.inverse = clip.inverse;
  }

  apply(
    host: ClipHost, view: SlotView, a: number, b: number, c: number, d: number,
    e: number, f: number, boxW: number, boxH: number,
  ): void {
    if (!this.active || this.onRoot) {
      this.setPath(host, view, '');
      return;
    }
    // A transform change or a clear invalidates the local path. The inverse
    // ring also depends on the box, which can resize without any motion.
    if (view.clipRevision === this.revision && (!this.inverse || (view.clipW === boxW && view.clipH === boxH))) return;
    const path = localClipPath(this.polygon, this.polygonLength, this.inverse, a, b, c, d, e, f, boxW, boxH);
    if (path === undefined) return;
    this.setPath(host, view, path);
    view.clipRevision = this.revision;
    view.clipW = boxW;
    view.clipH = boxH;
  }

  setPath(host: ClipHost, view: SlotView, clipPath: string): void {
    if (view.clipPath === clipPath) return;
    view.el.style.clipPath = clipPath;
    view.clipPath = clipPath;
    if (!clipPath) view.clipRevision = -1;
    host.clipWriteCount++;
  }

  releaseRoot(host: ClipHost): void {
    if (this.rootSaved === null) return;
    this.root.style.setProperty('clip-path', this.rootSaved, this.rootSavedPriority);
    this.rootSaved = null;
    this.rootSavedPriority = '';
    this.rootWritten = '';
    this.rootRevision = -1;
    host.clipWriteCount++;
  }

  dispose(host: ClipHost): void {
    this.releaseRoot(host);
    this.active = null;
    this.onRoot = false;
    this.seen.clear();
  }

  private writeRoot(host: ClipHost, clipPath: string): void {
    // Borrow the caller's inline declaration once, including its priority.
    const style = this.root.style;
    if (this.rootSaved === null) {
      this.rootSaved = style.clipPath;
      this.rootSavedPriority = style.getPropertyPriority('clip-path');
    }
    if (this.rootWritten === clipPath) return;
    style.setProperty('clip-path', clipPath, this.rootSavedPriority);
    this.rootWritten = clipPath;
    host.clipWriteCount++;
  }
}
