import { expect, test } from '@playwright/test';

export function registerAttachmentSetsTests(): void {
  test('sets() reads sets.json and setSet(name | null) switches attachment sets at setup and mid-track (#134)', async ({ page }) => {
    const probe = await page.evaluate(() => window.rigPlayHarness.setsProbe());

    expect(probe.declaredSets).toEqual([
      { name: 'smile', slots: { face: 'face_smile', prop: 'prop_star' }, hides: [] },
      { name: 'wink', slots: { face: 'face_wink' }, hides: ['prop'] },
    ]);
    expect(probe.emptySetsOnWalk).toBe(0);
    expect(probe.nullSetsUrlCount).toBe(0);
    expect(probe.spineSpecArraySets).toEqual(probe.declaredSets);

    expect(probe.invalidSpecError).toContain('spine-parts-sets/1');
    expect(probe.unknownSlotError).toContain('no_such_slot');
    expect(probe.unknownAttachmentError).toContain('no_such_attachment');
    expect(probe.noSetsSetError).toContain('no sets.json');
    expect(probe.unknownSetError).toContain('no_such_set');
    expect(probe.setAfterUnknownError).toBe('wink');

    // Setup pose before play:
    expect(probe.setupBaseRegions).toEqual([
      { slot: 'body', kind: 'region', region: 'body_base' },
      { slot: 'face', kind: 'region', region: 'face_neutral' },
      { slot: 'face_still', kind: 'region', region: 'face_still' },
      { slot: 'prop', kind: 'region', region: 'prop_wand' },
    ]);
    expect(probe.setupSmileRegions).toEqual([
      { slot: 'body', kind: 'region', region: 'body_base' },
      { slot: 'face', kind: 'mesh', region: 'mesh:skeleton.png' },
      { slot: 'prop', kind: 'region', region: 'prop_star' },
    ]);
    expect(probe.setupWinkRegions).toEqual([
      { slot: 'body', kind: 'region', region: 'body_base' },
      { slot: 'face', kind: 'region', region: 'face_wink' },
    ]);
    expect(probe.setupSmileMatchesDirectPose).toBe(true);
    expect(probe.setupCanvasSmileMatchesDirectPixels).toBe(true);
    expect(probe.setupRestoredByteIdentical).toBe(true);
    expect(probe.setupCanvasRestoredPixelIdentical).toBe(true);

    // Mid-track switching at t = 0.5 (track keys body -> body_track, face -> face_track):
    expect(probe.midTrackBaseRegions).toEqual([
      { slot: 'body', kind: 'region', region: 'body_track' },
      { slot: 'face', kind: 'region', region: 'face_track' },
      { slot: 'face_still', kind: 'region', region: 'face_still' },
      { slot: 'prop', kind: 'region', region: 'prop_wand' },
    ]);
    expect(probe.midTrackSmileRegions).toEqual([
      { slot: 'body', kind: 'region', region: 'body_track' },
      { slot: 'face', kind: 'mesh', region: 'mesh:skeleton.png' },
      { slot: 'prop', kind: 'region', region: 'prop_star' },
    ]);
    expect(probe.midTrackWinkRegions).toEqual([
      { slot: 'body', kind: 'region', region: 'body_track' },
      { slot: 'face', kind: 'region', region: 'face_wink' },
    ]);
    expect(probe.midTrackClearedRegions).toEqual(probe.midTrackBaseRegions);
    expect(probe.midTrackClearedNextFrameByteIdentical).toBe(true);
    expect(probe.tracksModeMidTrackByteIdentical).toBe(true);
    expect(probe.inactiveSetZeroPoseDiffs).toBe(0);
  });

  test('setSets / addSet / removeSet compose disjoint attachment sets as the union of each alone and refuse an overlap by name (#168)', async ({ page }) => {
    const fixtures = await page.evaluate(() => window.rigPlayHarness.multiSetsProbe());
    expect(fixtures.map((f) => f.fixture)).toEqual(['talk', 'talk-packed']);
    for (const fx of fixtures) {
      // Bar 1: both active pose exactly the union of each alone, base elsewhere.
      expect(fx.unionDiffs).toEqual({ setup: [], 'chat@0.5': [], 'chat@0.5 tracks': [] });
      expect(fx.unionSlots).toEqual(['body', 'arm_upper', 'arm_lower', 'head', 'mouth']);
      expect(fx.unionPixelsMatchDirect).toBe(true);
      // Order independence.
      expect(fx.orderDiffs).toEqual([]);
      for (const active of fx.activeSetsAfterEachOrdering) expect(active).toEqual(['viseme_o', 'gesture_chin']);
      // Bar 2: every overlap refused by name (the slot and both sets), nothing changed.
      const expectedSlot: Record<string, string> = {
        'viseme_o+viseme_a': 'mouth',
        'viseme_o+mouth_rest': 'mouth_still',
        'gesture_chin+arm_hide': 'arm_upper',
        'viseme_o+talk_point': 'mouth',
        'gesture_chin+talk_point': 'arm_lower',
      };
      expect(fx.overlaps).toHaveLength(10);
      for (const o of fx.overlaps) {
        const [a, b] = o.pair.split('+');
        expect(o.error, `${o.pair} via ${o.route}`).toContain(`"${a}"`);
        expect(o.error, `${o.pair} via ${o.route}`).toContain(`"${b}"`);
        expect(o.error, `${o.pair} via ${o.route}`).toContain(`slot "${expectedSlot[o.pair]}"`);
        expect(o.unchanged, `${o.pair} via ${o.route}`).toBe(true);
      }
      expect(fx.duplicateError).toContain('"viseme_o"');
      expect(fx.unknownError).toContain('no_such_set');
      // Bar 3: the empty list and setSet(null) restore the base byte-identically.
      expect(fx.restoreEmptyFrame).toBe(true);
      expect(fx.restoreEmptyPixels).toBe(true);
      expect(fx.restoreNullFrame).toBe(true);
      expect(fx.restoreNullPixels).toBe(true);
      expect(fx.midTrackRestoreNextFrame).toBe(true);
      expect(fx.tracksModeRestoreNextFrame).toBe(true);
      expect(fx.inactiveZeroPoseDiffs).toBe(0);
      // slotIdentity() reports the active list; `set` names a set only when exactly one is active.
      expect(fx.identity.noneSets).toEqual([]);
      expect(fx.identity.both).toEqual({ set: null, sets: ['viseme_o', 'gesture_chin'], hidden: ['mouth_still'] });
      expect(fx.identity.afterRemove).toEqual({ set: 'gesture_chin', sets: ['gesture_chin'], activeSets: ['gesture_chin'] });
      expect(fx.identity.afterSetSet).toEqual({ set: 'viseme_a', sets: ['viseme_a'] });
    }
  });

  test('a set\'s drawn bones pose as @rig-c/parts check --set poses them, and the rules around drawn hold (#170)', async ({ page }) => {
    const combos = await page.evaluate(() =>
      window.rigPlayHarness.drawnMatchProbe('gesture', [
        { sets: ['wave'], still: 'gesture-still-wave' },
        { sets: ['nod'], still: 'gesture-still-nod' },
        { sets: ['wave', 'nod'], still: 'gesture-still-wave+nod' },
      ]),
    );
    for (const c of combos) {
      const label = c.sets.join('+');
      expect(c.boneNameDiffs, label).toEqual([]);
      expect(c.slotDiffs, label).toEqual([]);
      expect(c.drawnSlots, label).toBe(4);
      expect(c.rotationMaxDeg, `${label} worst ${c.worstBone}`).toBeLessThanOrEqual(1e-3);
      expect(c.positionMaxAbs, label).toBeLessThanOrEqual(1e-3);
      expect(c.matrixMaxAbs, label).toBeLessThanOrEqual(1e-5);
      // The planted copy without drawn does not match.
      expect(c.stripped.rotationMaxDeg, `${label} stripped worst ${c.stripped.worstBone}`).toBeGreaterThanOrEqual(1);
      // drawnLength / registration / threshold / focus move nothing.
      expect(c.notPosedKeysIgnored, label).toBe(true);
    }

    const rules = await page.evaluate(() => window.rigPlayHarness.drawnRulesProbe());
    expect(rules.overlapError).toContain('"wave"');
    expect(rules.overlapError).toContain('"elbow_only"');
    expect(rules.overlapError).toContain('bone "elbow"');
    expect(rules.overlapUnchanged).toBe(true);
    expect(rules.unknownSetKeyError).toContain('"bogus"');
    expect(rules.unknownSetKeyError).toContain('known: slots, hides, drawn, drawnLength, registration, threshold, focus');
    expect(rules.unknownDocumentKeyError).toContain('"bogus"');
    expect(rules.unknownBoneError).toContain('no_such_bone');
    expect(Object.keys(rules.malformedFocusErrors).sort()).toEqual([
      'long',
      'nonFinite',
      'nullItem',
      'nullValue',
      'object',
      'short',
      'string',
    ]);
    for (const [label, err] of Object.entries(rules.malformedFocusErrors)) {
      expect(err, label).toContain('set "wave" "focus" must be [x, y] of two finite numbers');
    }
    expect(rules.parts163Control).toEqual({
      setsEqual: true,
      setKeys: ['name', 'slots', 'hides', 'drawn'],
      poseEqual: true,
    });
    expect(rules.declaredDrawn).toEqual({ wave: { shoulder: 50, elbow: 95 }, nod: { head: 105 }, elbow_only: { elbow: 10 } });
    expect(rules.midClipUndrawnMaxAbs).toBeLessThanOrEqual(1e-9);
    expect(rules.midClipShoulderOverTorso).toBeCloseTo(42, 4);
    expect(rules.midClipRestoreNextFrame).toBe(true);
    expect(rules.tracksModeRestoreNextFrame).toBe(true);
    expect(rules.setupRestore).toBe(true);
    expect(rules.slotOnlyIdentical).toBe(true);
    expect(rules.adjustAfterDrawn).toBeCloseTo(0, 4);
    expect(rules.skinChangeKeepsDrawn).toBe(true);
  });
}
