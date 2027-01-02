import {
  skinProbe,
  slotFilterProbe,
  trackModeProbe,
  tracksProbe,
} from '../probes/tracks';
import { trackFadeProbe } from '../trackFadeProbe';
import { playerBasicsProbe } from '../probes/player';
import {
  environmentProbe,
  physicsClockProbe,
  runtimeScheduledSeekProbe,
  scheduledSeekProbe,
} from '../probes/environment';
import {
  drawnMatchProbe,
  drawnRulesProbe,
  multiSetsProbe,
  setsProbe,
} from '../probes/sets';
import { setPhysicsProbe } from '../setPhysicsProbe';
import { heldClockProbe } from '../heldClockProbe';
import { setEaseB5Probe, setEaseProbe } from '../setEaseProbe';
import { seekSnapshotProbe } from '../probes/seekSnapshot';
import { slotIdentityProbe } from '../probes/slotIdentity';
import {
  posedFrameInputContractProbe,
  posedFrameTrianglesProbe,
} from '../probes/posedFrame';

export const playbackProbes = {
  skinProbe,
  tracksProbe,
  slotFilterProbe,
  trackModeProbe,
  trackFadeProbe,
  playerBasicsProbe,
  physicsClockProbe,
  environmentProbe,
  scheduledSeekProbe,
  runtimeScheduledSeekProbe,
  setsProbe,
  multiSetsProbe,
  drawnMatchProbe,
  drawnRulesProbe,
  setPhysicsProbe,
  heldClockProbe,
  setEaseProbe,
  setEaseB5Probe,
  seekSnapshotProbe,
  slotIdentityProbe,
  posedFrameTrianglesProbe,
  posedFrameInputContractProbe,
};

export type PlaybackHarness = typeof playbackProbes;
