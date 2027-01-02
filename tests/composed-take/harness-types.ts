import type { mountComposedTake } from '../../samples/composed-take.js';

export type MountOptions = Parameters<typeof mountComposedTake>[1];
export type TranslationDial = { bone: string; channel: 'x' | 'y' };
export type Take = Awaited<ReturnType<typeof mountComposedTake>>;
export type Backend = NonNullable<MountOptions['backend']>;
export type Point = { x: number; y: number };
export type PointerKind = 'mouse' | 'pen' | 'touch';
