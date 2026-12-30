import { RigPlayer, type ModelAssets } from '../../../src/index';
import { type SlotIdentityProbeResult } from './types';
import { checkCoherence, cloneSnap } from './coherence';

export function checkSets(root: HTMLElement, setsUnpacked: ModelAssets, setsPacked: ModelAssets): SlotIdentityProbeResult['setsFixtures'] {
  // 1. Bar 1: public two-set fixture (`sets` and `sets-packed`) across setSet(null / 'smile' / 'wink') and dance at t = 0.5
  const setsFixtures: SlotIdentityProbeResult['setsFixtures'] = [];
  for (const [rigName, assets] of [
    ['sets', setsUnpacked],
    ['sets-packed', setsPacked],
  ] as const) {
    const p = new RigPlayer(root, assets, { mode: 'canvas' });
    const coherenceDiffs: string[] = [];
    const generations: number[] = [];

    p.setSet(null);
    const setupBase = cloneSnap(p.slotIdentity());
    generations.push(setupBase.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:setupBase`, p, setupBase, p.posedFrame(), {
        body: { attachment: 'body_base', reason: null },
        face: { attachment: 'face_neutral', reason: null },
        face_still: { attachment: 'face_still', reason: null },
        prop: { attachment: 'prop_wand', reason: null },
      }),
    );

    p.setSet('smile');
    const setupSmile = cloneSnap(p.slotIdentity());
    generations.push(setupSmile.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:setupSmile`, p, setupSmile, p.posedFrame(), {
        body: { attachment: 'body_base', reason: null },
        face: { attachment: 'face_smile', reason: null },
        face_still: { attachment: null, reason: 'set-hide' },
        prop: { attachment: 'prop_star', reason: null },
      }),
    );

    p.setSet('wink');
    const setupWink = cloneSnap(p.slotIdentity());
    generations.push(setupWink.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:setupWink`, p, setupWink, p.posedFrame(), {
        body: { attachment: 'body_base', reason: null },
        face: { attachment: 'face_wink', reason: null },
        face_still: { attachment: null, reason: 'set-hide' },
        prop: { attachment: null, reason: 'set-hide' },
      }),
    );

    p.setSet(null);
    const setupRestored = cloneSnap(p.slotIdentity());
    generations.push(setupRestored.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:setupRestored`, p, setupRestored, p.posedFrame(), {
        body: { attachment: 'body_base', reason: null },
        face: { attachment: 'face_neutral', reason: null },
        face_still: { attachment: 'face_still', reason: null },
        prop: { attachment: 'prop_wand', reason: null },
      }),
    );

    p.play('dance');
    generations.push(p.slotIdentity().generation);
    p.advance(0.5);
    const danceBase = cloneSnap(p.slotIdentity());
    generations.push(danceBase.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:danceBase`, p, danceBase, p.posedFrame(), {
        body: { attachment: 'body_track', reason: null },
        face: { attachment: 'face_track', reason: null },
        face_still: { attachment: 'face_still', reason: null },
        prop: { attachment: 'prop_wand', reason: null },
      }),
    );

    p.setSet('smile');
    const danceSmile = cloneSnap(p.slotIdentity());
    generations.push(danceSmile.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:danceSmile`, p, danceSmile, p.posedFrame(), {
        body: { attachment: 'body_track', reason: null },
        face: { attachment: 'face_smile', reason: null },
        face_still: { attachment: null, reason: 'set-hide' },
        prop: { attachment: 'prop_star', reason: null },
      }),
    );

    p.setSet('wink');
    const danceWink = cloneSnap(p.slotIdentity());
    generations.push(danceWink.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:danceWink`, p, danceWink, p.posedFrame(), {
        body: { attachment: 'body_track', reason: null },
        face: { attachment: 'face_wink', reason: null },
        face_still: { attachment: null, reason: 'set-hide' },
        prop: { attachment: null, reason: 'set-hide' },
      }),
    );

    p.setSet(null);
    const danceRestored = cloneSnap(p.slotIdentity());
    generations.push(danceRestored.generation);
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:danceRestored`, p, danceRestored, p.posedFrame(), {
        body: { attachment: 'body_track', reason: null },
        face: { attachment: 'face_track', reason: null },
        face_still: { attachment: 'face_still', reason: null },
        prop: { attachment: 'prop_wand', reason: null },
      }),
    );
    p.dispose();

    // Multi-track mode (`tracks: true`)
    const pt = new RigPlayer(root, assets, { mode: 'canvas', tracks: true });
    pt.play('dance');
    pt.advance(0.5);
    pt.setSet('smile');
    const tracksDanceSmile = cloneSnap(pt.slotIdentity());
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:tracksDanceSmile`, pt, tracksDanceSmile, pt.posedFrame(), {
        body: { attachment: 'body_track', reason: null },
        face: { attachment: 'face_smile', reason: null },
        face_still: { attachment: null, reason: 'set-hide' },
        prop: { attachment: 'prop_star', reason: null },
      }),
    );
    pt.setSet('wink');
    const tracksDanceWink = cloneSnap(pt.slotIdentity());
    coherenceDiffs.push(
      ...checkCoherence(`${rigName}:tracksDanceWink`, pt, tracksDanceWink, pt.posedFrame(), {
        body: { attachment: 'body_track', reason: null },
        face: { attachment: 'face_wink', reason: null },
        face_still: { attachment: null, reason: 'set-hide' },
        prop: { attachment: null, reason: 'set-hide' },
      }),
    );
    pt.dispose();

    let generationsStrictlyIncreasing = true;
    for (let i = 1; i < generations.length; i++) {
      if (!(generations[i] > generations[i - 1])) {
        generationsStrictlyIncreasing = false;
      }
    }

    setsFixtures.push({
      rig: rigName,
      setupBase,
      setupSmile,
      setupWink,
      setupRestored,
      danceBase,
      danceSmile,
      danceWink,
      danceRestored,
      tracksDanceSmile,
      tracksDanceWink,
      coherenceDiffs,
      generations,
      generationsStrictlyIncreasing,
    });
  }
  return setsFixtures;
}
