import { transferPhysics } from './physics.js';
import { poseRawSetup, type RawPose } from '@rig-c/core/core';
import type { RigSet } from '../loadModel.js';
import { poseWithDrawnLocals, applySetToPose, assertDisjoint, composeSets, createEase, drawnChanged, drawnLocals, type SetEase, setEaseOption, setPhysicsOption, touchedBySet } from './sets.js';

import type { PlayerState, SetActivationOptions } from './state.js';

export function setSet(player: PlayerState, name: string | null, options?: SetActivationOptions): void {
  if (player.setList.length === 0) {
    throw new Error(`cannot setSet(${JSON.stringify(name)}): this model has no sets.json`);
  }
  const physics = setPhysicsOption('setSet', options);
  const ease = setEaseOption('setSet', options);
  player.activate(name === null ? [] : [player.namedSet(name)], physics, ease);
}

export function setSets(player: PlayerState, names: readonly string[], options?: SetActivationOptions): void {
  if (player.setList.length === 0) {
    throw new Error(`cannot setSets(${JSON.stringify(names)}): this model has no sets.json`);
  }
  const physics = setPhysicsOption('setSets', options);
  const ease = setEaseOption('setSets', options);
  const sets = names.map((name) => player.namedSet(name));
  for (let i = 0; i < sets.length; i++) {
    for (let j = 0; j < i; j++) {
      if (sets[i] === sets[j]) throw new Error(`set ${JSON.stringify(sets[i].name)} is named twice in setSets`);
    }
  }
  player.activate(sets, physics, ease);
}

export function addSet(player: PlayerState, name: string, options?: SetActivationOptions): void {
  if (player.setList.length === 0) {
    throw new Error(`cannot addSet(${JSON.stringify(name)}): this model has no sets.json`);
  }
  const physics = setPhysicsOption('addSet', options);
  const ease = setEaseOption('addSet', options);
  const found = player.namedSet(name);
  if (player.activeList.includes(found)) return;
  player.activate([...player.activeList, found], physics, ease);
}

export function removeSet(player: PlayerState, name: string, options?: SetActivationOptions): void {
  if (player.setList.length === 0) {
    throw new Error(`cannot removeSet(${JSON.stringify(name)}): this model has no sets.json`);
  }
  const physics = setPhysicsOption('removeSet', options);
  const ease = setEaseOption('removeSet', options);
  const found = player.namedSet(name);
  if (!player.activeList.includes(found)) return;
  player.activate(player.activeList.filter((s) => s !== found), physics, ease);
}

export function namedSet(player: PlayerState, name: string): RigSet {
  const found = player.setsByName.get(name);
  if (found === undefined) {
    throw new Error(
      `no set named ${JSON.stringify(name)} in sets.json (available: ${player.setList.map((s) => s.name).join(', ')})`,
    );
  }
  return found;
}

export function reposeDrawn(player: PlayerState): void {
  const stepper = player.tracks ?? player.track;
  if (stepper !== null && player.pose !== null) {
    player.setRawPose(stepper.step(0));
    return;
  }
  player.setRawPose(player.drawnSetup());
}

export function touched(player: PlayerState, set: RigSet): ReadonlySet<string> {
  let touched = player.touchedSets.get(set.name);
  if (touched === undefined) {
    touched = touchedBySet(player.view, set);
    player.touchedSets.set(set.name, touched);
  }
  return touched;
}

export function startEase(player: PlayerState, duration: number, shownBefore: RigSet | null, drawn: Readonly<Record<string, number>> | undefined, physics: 'carry' | 'reset' | undefined): boolean {
  if ((player.tracks ?? player.track) === null || player.pose === null) return false;
  const after = drawn === undefined ? null : drawnLocals(player.view, drawn);
  const easing = createEase(duration, shownBefore, physics, player.drawnPose, after, player.easing,
    (ease, from, to, clip) => player.easedLocal(ease, from, to, clip));
  if (easing === null) return false;
  if (player.easePlant === 'swap-at-0' || player.swapsNow(0, player.lastStep / duration)) easing.swapped = true;
  player.easing = easing;
  player.drawnPose = after;
  if (physics === 'reset') player.handOverPhysics(new Set(easing.bones.keys()), 'reset');
  player.reposeDrawn();
  return true;
}

export function advanceEase(player: PlayerState, easing: SetEase, step: number): void {
  easing.elapsed += step;
  if (easing.elapsed >= easing.duration) player.easing = null;
  else if (!easing.swapped && player.swapsNow(easing.elapsed / easing.duration, (easing.elapsed + step) / easing.duration)) easing.swapped = true;
  if (easing.physics === 'carry') player.handOverPhysics(new Set(easing.bones.keys()), 'carry');
}

export function activate(player: PlayerState, sets: readonly RigSet[], physics?: 'carry' | 'reset', ease = 0): void {
  player.oracle('attachment sets');
  assertDisjoint(sets, set => player.touched(set));
  const drawnBefore = player.activeSet?.drawn;
  const shownBefore = player.shownSet();
  player.activeList = player.setList.filter((s) => sets.includes(s));
  player.activeSet = composeSets(player.activeList);
  player.clearSeekCache();
  const drawn = player.activeSet?.drawn;
  if (ease > 0 && player.startEase(ease, shownBefore, drawn, physics)) return;
  const easing = player.easing;
  if (easing !== null) {
    // An instant call during an ease lands every eased bone at once, from what it shows.
    player.easing = null;
    const posedBefore = player.drawnPose;
    player.drawnPose = drawn === undefined ? null : drawnLocals(player.view, drawn);
    const changed = drawnChanged(posedBefore, player.drawnPose);
    for (const bone of easing.bones.keys()) changed.add(bone);
    if (physics !== undefined) player.handOverPhysics(changed, physics);
    player.reposeDrawn();
    return;
  }
  if (drawn !== drawnBefore && !(drawn === undefined && drawnBefore === undefined)) {
    const posedBefore = player.drawnPose;
    player.drawnPose = drawn === undefined ? null : drawnLocals(player.view, drawn);
    if (physics !== undefined) player.handOverPhysics(drawnChanged(posedBefore, player.drawnPose), physics);
    player.reposeDrawn();
    return;
  }
  const base = player.rawPose ?? (player.setup ?? (player.setup = poseRawSetup(player.view)));
  player.rawPose = base;
  player.pose = player.activeSet === null ? base : applySetToPose(player.view, base, player.activeSet);
  player.poseGeneration++;
  player.cachedIdentity = null;
}

export function drawnSetup(player: PlayerState): RawPose {
  const setup = player.setup ?? (player.setup = poseRawSetup(player.view));
  return player.drawnPose === null ? setup : poseWithDrawnLocals(player.view, player.drawnPose);
}

export function handOverPhysics(player: PlayerState, changed: ReadonlySet<string>, mode: 'carry' | 'reset', carryPlant: boolean): void {
  const stepper = player.tracks ?? player.track;
  if (stepper === null || player.pose === null || player.rawPose === null) return;
  transferPhysics(stepper, player.view, player.rawPose, changed, mode, carryPlant);
}
