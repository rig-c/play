/**
 * unpackRegions starts the region cuts together and awaits them together, so
 * the properties that used to fall out of a serial loop — atlas order,
 * last-duplicate-wins, nothing stranded by a failure — now have to be held
 * deliberately. None of that is visible in a rendered frame either, and none of
 * it can be timed: the oracle is `HTMLCanvasElement.prototype.toBlob` itself,
 * wrapped so the probes can count how many encodes overlap and choose the order
 * the callbacks come back in.
 */

/** What one instrumented run saw at HTMLCanvasElement.prototype.toBlob. */
export interface CutTrapReport {
  /** toBlob calls started. */
  callCount: number;
  /** Backing pixels of each canvas at call time, in call order. */
  callPixels: number[];
  /** Highest (started − delivered) reached: 1 means the cuts ran in series. */
  peakInFlight: number;
  /** Highest Σ backing pixels held by those simultaneously in-flight cuts. */
  peakInFlightPixels: number;
  /** Call indices in the order their callbacks were finally delivered. */
  deliveryOrder: number[];
  /** True when a hold-and-reverse trap gave up waiting for every call. */
  deadlineHit: boolean;
}

/** How a trap hands the encoded blobs back to unpackRegions. */
type CutDelivery =
  /** Straight through — the trap only counts. */
  | { kind: 'immediate' }
  /** Hold every blob until `expected` have arrived, then deliver them backwards. */
  | { kind: 'reverse'; expected: number; deadlineMs: number }
  /** Answer call `nullAt` with null at once, hold the rest until release(). */
  | { kind: 'failOne'; nullAt: number };

interface CutTrap {
  /** The counters as they stand right now. */
  snapshot(): CutTrapReport;
  /** Cuts started whose callback has not been delivered yet. */
  inFlight(): number;
  /** Resolves once the nulled callback has been delivered ('failOne'). */
  nulled: Promise<void>;
  /** Delivers everything still held ('failOne'). */
  release(): void;
  restore(): void;
}

export function installCutTrap(delivery: CutDelivery): CutTrap {
  const real = HTMLCanvasElement.prototype.toBlob;
  const callPixels: number[] = [];
  const deliveryOrder: number[] = [];
  const held: Array<{ index: number; run: () => void }> = [];
  let inFlight = 0;
  let inFlightPixels = 0;
  let peakInFlight = 0;
  let peakInFlightPixels = 0;
  let deadlineHit = false;
  let released = false;
  let timer = 0;
  let resolveNulled = (): void => {};
  const nulled = new Promise<void>((resolve) => {
    resolveNulled = resolve;
  });

  const send = (index: number, run: () => void): void => {
    deliveryOrder.push(index);
    inFlight--;
    inFlightPixels -= callPixels[index] ?? 0;
    run();
  };

  const flush = (reverse: boolean): void => {
    const batch = held.splice(0, held.length);
    if (reverse) batch.reverse();
    for (const entry of batch) send(entry.index, entry.run);
  };

  HTMLCanvasElement.prototype.toBlob = function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
    quality?: unknown,
  ): void {
    const index = callPixels.length;
    const pixels = this.width * this.height;
    callPixels.push(pixels);
    inFlight++;
    inFlightPixels += pixels;
    peakInFlight = Math.max(peakInFlight, inFlight);
    peakInFlightPixels = Math.max(peakInFlightPixels, inFlightPixels);

    real.call(
      this,
      (blob) => {
        if (delivery.kind === 'immediate') {
          send(index, () => callback(blob));
          return;
        }
        if (delivery.kind === 'failOne') {
          if (index === delivery.nullAt) {
            send(index, () => callback(null));
            resolveNulled();
            return;
          }
          // Past release() the encodes that had not called back yet are the
          // latest arrivals of all, so they go straight through — holding them
          // would only mean nothing ever delivers them.
          if (released) send(index, () => callback(blob));
          else held.push({ index, run: () => callback(blob) });
          return;
        }
        held.push({ index, run: () => callback(blob) });
        clearTimeout(timer);
        if (held.length >= delivery.expected) {
          flush(true);
          return;
        }
        // A serial implementation never gets `expected` encodes in flight, so
        // the trap must not be able to deadlock it: it delivers what it has.
        timer = window.setTimeout(() => {
          deadlineHit = true;
          flush(true);
        }, delivery.deadlineMs);
      },
      type,
      quality as never,
    );
  } as typeof HTMLCanvasElement.prototype.toBlob;

  return {
    snapshot: () => ({
      callCount: callPixels.length,
      callPixels: [...callPixels],
      peakInFlight,
      peakInFlightPixels,
      deliveryOrder: [...deliveryOrder],
      deadlineHit,
    }),
    inFlight: () => inFlight,
    nulled,
    release: () => {
      released = true;
      flush(false);
    },
    restore: () => {
      clearTimeout(timer);
      HTMLCanvasElement.prototype.toBlob = real;
    },
  };
}
