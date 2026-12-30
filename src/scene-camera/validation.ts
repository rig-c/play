export type Refuse<Code extends string> = (code: Code, detail: string, cause?: unknown) => never;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
export const durationValue = (value: unknown): value is number => finite(value) && value >= 0;
export const positive = (value: unknown): value is number => finite(value) && value > 0;
export const usableZoom = (zoom: unknown): zoom is number => positive(zoom) && positive(1 / zoom);
