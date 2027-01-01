import { underNoSkin, underSkin } from '@rig-c/core/core';
import type { MeshBackend } from '../DomRenderer.js';
import type { ModelAssets, ReadDocument } from '../loadModel.js';
import { frameSource } from '../posedFrame.js';
import type { PlayerState } from './state.js';

type SetupOptions = {
  poser?: 'auto' | 'oracle';
  liveFrameChecks?: boolean;
  skin?: string;
  seekStep?: number;
  tracks?: boolean;
  meshBackend?: MeshBackend;
  adjust?: PlayerState['adjustFn'];
};

export const drawEverySlot = (): boolean => true;

export function preparePlayer(assets: ModelAssets, options: SetupOptions) {
  const read = assets.document as ReadDocument;
  if (options.poser !== undefined && options.poser !== 'auto' && options.poser !== 'oracle') {
    throw new Error(`poser must be auto or oracle, got ${String(options.poser)}`);
  }
  const oracleOnly = options.poser === 'oracle';
  const liveChecks = options.liveFrameChecks ?? (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true;
  const skinName = options.skin;
  const view = options.skin === undefined ? underNoSkin(read.doc) : underSkin(read.doc, options.skin);
  const source = frameSource(view, read.parsed);
  const seekStep = options.seekStep ?? 1 / 60;
  const trackMode = options.tracks === true;
  if (!(seekStep > 0)) throw new Error(`seekStep must be a positive number of seconds, got ${String(seekStep)}`);
  const setList = assets.sets ?? [];
  const setsByName = new Map(setList.map(set => [set.name, set]));
  return { read, oracleOnly, liveChecks, skinName, view, source, seekStep, trackMode, setList, setsByName,
    meshBackend: options.meshBackend, adjustFn: options.adjust ?? null };
}
