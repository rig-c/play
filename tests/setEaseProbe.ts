import { RigPlayer } from '../src/index';
import { loadRig } from './rigFrames';
import { makeRoot } from './setPhysicsProbe';
import { runDrape, type DrapeEaseRun } from './setEase/drape';
import { setEaseB5Probe, type B5Hashes } from './setEase/hashes';
import { loadHeldWave, runHeld, type HeldRun } from './setEase/held';
import { STEP, WAVE_BONES, WAVE_SET, identityKey, recordLocals, setSets } from './setEase/player';
import { runReversal, type ReversalRun } from './setEase/reversal';
import { runWave, type EaseRun } from './setEase/wave';

export { expectedSwapFrame, type EasePhase } from './setEase/wave';
export type { EaseRun, HeldRun, ReversalRun, DrapeEaseRun, B5Hashes };

/**
 * An eased set switch (#174): `setSets(names, { ease: seconds })` turns the
 * bones a set draws from what they show to the drawn angles over the
 * duration, and swaps the attachments on the frame nearest the middle.
 *
 * The bar's rig is `wind-wave`, `@rig-c/parts`' public wind example built
 * with its gesture set (scripts/fetch-assets.sh): `wave_r` draws `sleeve_r0`
 * and `sleeve_r1`, which its `idle` clip itself keys, so what an ease starts
 * from moves with the clip. Every figure is read at `frame(1/60)` steps, in
 * both stepper modes, on players in the canvas mode that are never drawn.
 *
 * - B1 progress p = shortestΔ(start, shown) / shortestΔ(start, end) per eased
 *   bone and frame, start and end each the clip's local at that time or a
 *   fixed drawn local: activation runs from the clip to the drawn local,
 *   deactivation from the drawn local back to the clip. The shown local and
 *   the clip's are read through `adjust` (called after the player writes its
 *   drawn rotations), the clip's on a twin player that never switches.
 * - B2 the covered bones' world angles on a held clip: `idle` with every
 *   timeline of the covered bones and their ancestors taken out of the loaded
 *   document (the same build, edited on the way in).
 * - B3 the swap frame, read off `slotIdentity()` against two instant twins
 *   (the composition before and after), against the frame whose u = k·dt/ease
 *   is nearest ½, a tie (within 1e-9) going to the later frame.
 * - B4 every bone's world rotation and the slot identity against an instant
 *   twin switched at the same frame, from the first frame after the ease ends.
 * - B5 frame hashes without the option and with `ease: 0` (gesture, drape,
 *   wave; both modes; 480 frames).
 * - B6 a reversal mid-ease: the largest frame-to-frame step of the shown
 *   locals against an uninterrupted ease's.
 * - B7 drape with #173's D/R metric: none, carry, ease, ease + carry.
 * - B8 planted controls, test-only private switches on the player
 *   (`easePlant`), not API: the swap at u = 0, and w = 1.2u (clamped at u = 1).
 */

export interface SetEaseProbeResult {
  runs: EaseRun[];
  held: HeldRun[];
  reversal: ReversalRun[];
  drape: DrapeEaseRun[];
  b5: B5Hashes;
  /** Bad `ease` values: each one's error, and whether anything changed. */
  badEase: Array<{ value: string; error: string; unchanged: boolean }>;
  /** Before `play`: an eased call poses exactly as the instant one. */
  beforePlaySame: boolean;
  /** Paused mid-ease: the shown locals held over 30 advances, then the ease went on to the same end. */
  pausedHolds: boolean;
  pausedEndsSame: boolean;
}

export { setEaseB5Probe };

export async function setEaseProbe(): Promise<SetEaseProbeResult> {
  const wave = await loadRig('wind-wave');
  const held = await loadHeldWave();
  const drape = await loadRig('drape');
  try {
    const runs: EaseRun[] = [];
    const heldRuns: HeldRun[] = [];
    const reversal: ReversalRun[] = [];
    const drapeRuns: DrapeEaseRun[] = [];
    for (const tracks of [false, true]) {
      for (const ease of [0.5, 0.25]) runs.push(runWave(wave, tracks, ease, 'none'));
      runs.push(runWave(wave, tracks, 0.5, 'swap-at-0'));
      runs.push(runWave(wave, tracks, 0.5, 'overshoot'));
      heldRuns.push(runHeld(held, tracks, 0.5));
      reversal.push(runReversal(wave, tracks, 0.5));
      for (const clip of ['idle', 'shift'] as const) {
        for (const option of ['none', 'carry', 'ease', 'ease+carry', 'ease+reset'] as const) drapeRuns.push(runDrape(drape, tracks, clip, option, 0.5));
        for (const option of ['none', 'ease+carry'] as const) drapeRuns.push(runDrape(drape, tracks, clip, option, 0.5, 'g0'));
      }
    }
    const b5 = await setEaseB5Probe();

    // Bad values throw by name before anything changes.
    const root = makeRoot();
    const badEase: SetEaseProbeResult['badEase'] = [];
    let beforePlaySame = false;
    let pausedHolds = false;
    let pausedEndsSame = false;
    const p = new RigPlayer(root, wave, { mode: 'canvas' });
    try {
      p.play('idle');
      for (let i = 0; i < 10; i++) p.advance(STEP);
      for (const [label, value] of [['-1', -1], ['NaN', NaN], ['Infinity', Infinity], ['"0.5"', '0.5'], ['null', null]] as const) {
        const before = { sets: JSON.stringify(p.activeSets), frame: JSON.stringify(p.posedFrame()), gen: p.generation };
        let error = '';
        try { setSets(p, [WAVE_SET], { ease: value }); } catch (e) { error = (e as Error).message; }
        badEase.push({
          value: label,
          error,
          unchanged: JSON.stringify(p.activeSets) === before.sets && JSON.stringify(p.posedFrame()) === before.frame && p.generation === before.gen,
        });
      }
      // Before play: nothing steps, so the switch is instant.
      const a = new RigPlayer(root, wave, { mode: 'canvas' });
      const b = new RigPlayer(root, wave, { mode: 'canvas' });
      setSets(a, [WAVE_SET], 'absent');
      setSets(b, [WAVE_SET], { ease: 0.5 });
      beforePlaySame = JSON.stringify(a.posedFrame()) === JSON.stringify(b.posedFrame()) && identityKey(a.slotIdentity()) === identityKey(b.slotIdentity());
      a.dispose();
      b.dispose();
      // Paused mid-ease: holds, then ends where an unpaused ease ends.
      const c = new RigPlayer(root, wave, { mode: 'canvas' });
      const d = new RigPlayer(root, wave, { mode: 'canvas' });
      const rc = recordLocals(c, WAVE_BONES);
      for (const x of [c, d]) { x.play('idle'); for (let i = 0; i < 10; i++) x.advance(STEP); setSets(x, [WAVE_SET], { ease: 0.5 }); }
      for (let i = 0; i < 10; i++) { c.advance(STEP); d.advance(STEP); }
      const held0 = WAVE_BONES.map((bn) => rc.get(bn));
      const frame0 = JSON.stringify(c.posedFrame());
      c.pause();
      for (let i = 0; i < 30; i++) c.advance(STEP);
      pausedHolds = JSON.stringify(WAVE_BONES.map((bn) => rc.get(bn))) === JSON.stringify(held0) && JSON.stringify(c.posedFrame()) === frame0;
      c.resume();
      for (let i = 0; i < 40; i++) { c.advance(STEP); d.advance(STEP); }
      pausedEndsSame = JSON.stringify(c.posedFrame()) === JSON.stringify(d.posedFrame());
      c.dispose();
      d.dispose();
    } finally {
      p.dispose();
      root.remove();
    }
    return { runs, held: heldRuns, reversal, drape: drapeRuns, b5, badEase, beforePlaySame, pausedHolds, pausedEndsSame };
  } finally {
    wave.dispose();
    held.dispose();
    drape.dispose();
  }
}
