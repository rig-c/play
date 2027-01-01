# Changelog

## 1.32.1

### Bug Fixes

* **composed take, physics, DomTexture:** reject inherited report headers and indices, isolate trial physics steps and guard coordinate/inverse overflow, preserve copied axes, clean up failed observer listeners, block layout reads after disposal during playback, handle holes and pending sources, clear stale PMA after zero-pixel failures, and guard invalid geometry/ratios/oversized writes/lost contexts ([#384](https://github.com/rig-c/play/pull/384), closes [#383](https://github.com/rig-c/play/issues/383)).
* **renderer lifecycle & WebGL:** restore `TEXTURE_WRAP_T` clamp for NPOT WebGL1 atlas pages, retire lost WebGL contexts before the event, free failed/thrown texture uploads cleanly, skip empty-batch buffer growth, avoid redundant program binds on stride changes, recover automatic canvas backing after oversized spans, guard malformed rigid DOM dimensions, and restore caller root clip priority after disposal/failure ([#385](https://github.com/rig-c/play/pull/385), closes [#382](https://github.com/rig-c/play/issues/382)).
* **canvas, DOM, composed take:** harden texture invalidation and preserve redraw after `CanvasRenderer.dispose()` ([#380](https://github.com/rig-c/play/pull/380)).
* **render & raster inputs:** guard raster inputs, skip invalid canvas backings and redraw newly loaded pages, reject malformed region corners, skip collapsed and crossing clips while preserving reuse counts, and guard WebGL uploads ([#375](https://github.com/rig-c/play/pull/375), [#367](https://github.com/rig-c/play/pull/367), [#363](https://github.com/rig-c/play/pull/363), [#357](https://github.com/rig-c/play/pull/357), [#352](https://github.com/rig-c/play/pull/352)).
* **player:** preserve completion identity across reentrant playback ([#347](https://github.com/rig-c/play/pull/347)).

### Performance

* **player, DOM, WebGL, canvas, live frame:** cut steady-state allocations and redundant state writes across snapshots, subscriptions, live frames, canvas run records, DOM clip checks, and WebGL frame program binds ([#385](https://github.com/rig-c/play/pull/385), [#377](https://github.com/rig-c/play/pull/377)).

### Refactor

* **internal modules:** decompose `player.ts`, `composed-take.ts`, `DomRenderer.ts`, `MeshGlBlitter.ts`, `DomTexture.ts`, and `scene-camera.ts` into acyclic internal modules with zero import cycles, flat 36-file `dist/` layout, and byte-identical public `.d.ts` declarations ([#385](https://github.com/rig-c/play/pull/385), [#377](https://github.com/rig-c/play/pull/377), [#375](https://github.com/rig-c/play/pull/375), [#365](https://github.com/rig-c/play/pull/365), [#361](https://github.com/rig-c/play/pull/361), [#359](https://github.com/rig-c/play/pull/359), [#355](https://github.com/rig-c/play/pull/355), [#349](https://github.com/rig-c/play/pull/349), [#345](https://github.com/rig-c/play/pull/345)).

### Tests, Docs, and CI

* **probes & tests:** split browser harness probes, scene-hold, sets, track/cut/env, seek/clip/slot, PMA/mesh/posed, and five large test modules with boundary controls ([#381](https://github.com/rig-c/play/pull/381), [#373](https://github.com/rig-c/play/pull/373), [#371](https://github.com/rig-c/play/pull/371), [#369](https://github.com/rig-c/play/pull/369), [#353](https://github.com/rig-c/play/pull/353), [#343](https://github.com/rig-c/play/pull/343)).
* **docs:** document mix-on-empty-track cut-ins, composed takes, and headless rendering with chosen attachment sets ([#336](https://github.com/rig-c/play/pull/336), [#334](https://github.com/rig-c/play/pull/334)).
* **tooling & CI:** migrate to TypeScript 7 and `bun lint`, and run typecheck/lint before browser setup ([#340](https://github.com/rig-c/play/pull/340), [#338](https://github.com/rig-c/play/pull/338)).

## 1.32.0

### Features

* **live frame:** a borrowed `LiveFrame` gives each drawn slot's full draw-order `z` and, for a mesh, its `sequence`, through `drawMetadata(i)`. `i` is the same compact index as `drawOrder[i]`, and the values equal what `posedFrame()` reports for the same frame, on both posers. A host that keeps a record of what it drew can now read them per frame instead of caching them per attachment. A cache goes stale when a hidden slot moves across a visible one, because the true `z` changes while the visible slot's compact index does not. The values are read from existing render rows on demand; nothing is written per draw. A read after the lease's generation has passed throws `LIVE_FRAME_STALE` in checked mode, and an index outside `0 <= i < count` throws `LIVE_FRAME_DRAW_INDEX`. The member is optional on the `LiveFrame` type, so `LiveFrame` objects built by callers still type-check. A frame borrowed from a player always has it. The packed declarations are byte-identical to 1.31.2 apart from this member and its comment ([#331](https://github.com/rig-c/play/pull/331), closes [#330](https://github.com/rig-c/play/issues/330)).

## 1.31.2

### Performance

* **live frame:** live attachment metadata keeps V8 fast properties on a model that contains a clipping attachment. Since 1.21.0, such a model's metadata objects had their `clip` installed by redefining a data property as an accessor, which drops the object to dictionary mode; every field read on live metadata then cost a hash lookup, on every attachment, whether or not the animation used the clip. `clip` is now one shared own accessor added to a literal that never held the field. Models without a clip are unchanged. Public declarations are byte-identical to 1.31.1. Measured with 100 instances of a model with one unused clip on the Pixi host, 1.31.1 and this release paired in one page: frame time fell by 27–36 % across three launches (six paired readings; two identical copies of one build differed by up to 14 % in the same launches); a model without a clip did not change beyond that A/A floor ([#328](https://github.com/rig-c/play/pull/328), closes [#325](https://github.com/rig-c/play/issues/325)).
* **live frame:** `liveFrame()` no longer repeats the draw-order walk on every borrow of an unchanged pose. A borrow reuses the completed walk when the pose generation, the player's colour and the slot selection are unchanged. A predicate passed as `slots` is still asked on every borrow, because its answer can change without a setter or a pose step. `draw()` and `posedFrame()` are unchanged ([#327](https://github.com/rig-c/play/pull/327), closes [#326](https://github.com/rig-c/play/issues/326)).

## 1.31.1

### Bug Fixes

* **composed take:** `pointerScenePhase` now admits a clip that repeats its swing. 1.31.0 required exactly two monotonic arcs per clip and refused a clip that repeats one swing several times. It now admits an even number of arcs, two or more, when every arc runs between the same two extremes (within `1e-5`) and every pair of arcs agrees at the same view-centre x. Arcs are compared by x, never by key time. The agreement tolerance per channel is `1e-5 + 2 * S * Q`. `S` is the channel's largest slope over the compared segments and any neighbouring interval within `Q`. `Q` is one float32 step at the compiled duration plus one unit of the finest decimal place written in the scene report's camera key times. This covers the rounding between the report's written times and the model's float32 times. A refusal now names the channel, the x, both values, the difference and the allowed tolerance. Takes without `pointerScenePhase` are unchanged ([#323](https://github.com/rig-c/play/pull/323), closes [#322](https://github.com/rig-c/play/issues/322)).

## 1.31.0

### Read before upgrading

* **A Fixed take can let the pointer select a phase of its own scene travel.** `mountComposedTake` accepts `pointerScenePhase?: 'horizontal'`, for Fixed only. When it is omitted, every mount keeps its 1.30.0 behaviour. With it, pointer x maps to the view-centre x the take already authors, and the scene-driven timelines move to the matching phase. No displacement is added, so a take at its exact minimum zoom, which Parallax refuses with `COMPOSED_BACKDROP_COVERAGE`, can still follow the pointer. Admission is read from the compiled track: the view-centre x track must be two continuous monotonic arcs that agree on the view and scene-owned channels, and the backdrop must be opaque and keep covering the view on every interpolation segment. Otherwise the mount is refused by name (`COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE` or `COMPOSED_POINTER_SCENE_PHASE_UNVERIFIED_COVERAGE`). Parallax and Pan are refused with `COMPOSED_POINTER_SCENE_PHASE_UNSUPPORTED_MODE`, and combining the option with `hoverHold: true` is refused with `COMPOSED_POINTER_SCENE_PHASE_CONFLICT`.
* **Motion.** The selected view follows the pointer with the same exponential response Parallax uses, with `transitionMs` as its time constant. On leave, the scene resumes forward from the displayed phase with no catch-up.

### Features

* **composed take:** select authored scene phases with the pointer on a Fixed take ([#320](https://github.com/rig-c/play/pull/320), closes [#319](https://github.com/rig-c/play/issues/319)).

## 1.30.0

### Read before upgrading

* **A Fixed take can hold its scene on hover.** `mountComposedTake` accepts `hoverHold?: boolean`. Omitted, nothing changes: Parallax holds as in 1.29.0, Fixed and Pan do not. `hoverHold: true` with `camera: 'fixed'` holds the scene-driven timelines while the pointer is on the take and resumes on leave, with no pointer displacement. It needs the same scene hold binding Parallax needs; without one the mount is refused with `COMPOSED_HOVER_HOLD_UNAVAILABLE`, naming what is missing. `hoverHold: true` with Pan is refused with `COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE`. `hoverHold: false` turns the Parallax hold off. `COMPOSED_BACKDROP_COVERAGE` is unchanged.
* **Built against `@rig-c/core` 3.12.0.** Play now uses core's exported `f32` for stored float32 key times, pan and zoom instead of its own copy. The values are bit-identical, and posed frames and captures match 1.29.0.

### Features

* **composed take:** allow hover hold with a fixed camera. New option `hoverHold` on `ComposedTakeOptions` and two refusal codes, `COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE` and `COMPOSED_HOVER_HOLD_UNAVAILABLE` ([#317](https://github.com/rig-c/play/pull/317), closes [#316](https://github.com/rig-c/play/issues/316)).

### Build

* move `@rig-c/core` to 3.12.0 and `@rig-c/parts` to 2.70.0, and use core's `f32` in the scene camera ([#313](https://github.com/rig-c/play/pull/313), closes [#306](https://github.com/rig-c/play/issues/306)).

### Tests and tooling

* unused-code lint (ESLint) at pre-commit and in `bun run lint` ([#315](https://github.com/rig-c/play/pull/315), closes [#314](https://github.com/rig-c/play/issues/314)).
* await the first Pan frame on mount in the composed-take spec ([#312](https://github.com/rig-c/play/pull/312)).

## 1.29.0

### Read before upgrading

* **A keyed take in Parallax can hold its scene while the pointer is on it.** This applies only when every one of these is true: the take is mounted with `camera: 'parallax'`, its report carries a `scene_driven` declaration (written by `@rig-c/parts` 2.67.0), the take loops, a keyed scene camera exists, and every listed timeline is a numeric bone address. The pointer then eases the scene camera and the listed bone timelines to rest over `transitionMs` and holds the phase they reached. On leave they ease back to full rate from that phase. Character animation, events and physics keep playing on their own clocks. Any other take keeps its 1.28.0 behaviour, and `sceneHandoff` names the reason a declaration was not applied.
* **Coverage is still checked per sampled row.** A held phase can stay between two sampled rows, where the backdrop margin may be smaller than at either row. The guard is the same one automatic playback uses. Takes and reports without the declaration are unchanged.
* **Stepped scene-camera keys compare on the stored key time.** For every keyed report /2 take, a stepped key now switches at the key time as the model stores it (float32), not at the authored time.

### Features

* **composed take:** hold scene-driven timelines while the pointer has a Parallax take. `MountedTake` gains a read-only `sceneHandoff` (type `SceneHandoff`): `behavior: 'hold'` with the unwrapped compiled `phase`, `'additive'` with a null phase, or `'refused'` with a null phase and a `reason` ([#309](https://github.com/rig-c/play/pull/309), refs [#307](https://github.com/rig-c/play/issues/307)).

### Bug Fixes

* **loadModel:** type the `fetch` option as its call signature, so a dependant that typechecks Play from source with Bun's types is no longer refused (TS2345). No runtime change ([#305](https://github.com/rig-c/play/pull/305), closes [#304](https://github.com/rig-c/play/issues/304)).

### Tests and release tooling

* a source guard refuses imports of `@rig-c/core` paths that bypass its `exports` map ([#309](https://github.com/rig-c/play/pull/309)).

## 1.28.0

### Read before upgrading

* **Composed takes can play an authored scene camera.** Pass `sceneReportUrl` (the Parts `scene.json`) to `mountComposedTake` with `modelUrl` set to the exact model that report names. A `spine-parts-scene-report/2` report is bound to those model bytes by SHA-256, so serve a keyed mount from a secure context (HTTPS or localhost). The take then follows the report's camera and its loop flag, which must agree with the mount's `loop` option. With no report, a /1 report, or a /2 report without a camera track, a take plays as in 1.27.0.
* **Pointer modes on a keyed take need room.** A pointer mode is admitted only when the backdrop keeps a margin larger than the mode's maximum displacement plus one backing pixel at every reported frame. Otherwise the take falls back to Fixed with `COMPOSED_BACKDROP_COVERAGE`. Takes without a camera report are not affected.
* **A report has a size cap.** `SCENE_CAMERA_REPORT_MAX_BYTES` is 8,388,608 bytes. A larger report is refused with `SCENE_CAMERA_REPORT_TOO_LARGE`.

### Features

* **composed take:** play authored scene cameras. New exports on `@rig-c/play/composed-take`: `bindSceneCamera`, `BoundSceneCamera.sample`, `sceneCameraProjection`, `renderSceneCameraFrame`, `SCENE_CAMERA_REPORT_MAX_BYTES`, and the `sceneReportUrl` option of `mountComposedTake`. New refusal codes: `SCENE_CAMERA_REPORT_INVALID`, `SCENE_CAMERA_REPORT_TOO_LARGE`, `SCENE_CAMERA_MODEL_MISMATCH`, `SCENE_CAMERA_CLIP_MISMATCH`, `SCENE_CAMERA_CLOCK_INVALID` and `SCENE_CAMERA_VIEW_INVALID`. The package ships `dist/scene-camera.d.ts` ([#302](https://github.com/rig-c/play/pull/302), closes [#301](https://github.com/rig-c/play/issues/301)).

### Performance

* **webgl:** reuse one capacity-managed vertex buffer across draws instead of re-specifying its storage on every submission ([#298](https://github.com/rig-c/play/pull/298), closes [#297](https://github.com/rig-c/play/issues/297)).

### Documentation

* the README links the getting-started guide in one line ([#300](https://github.com/rig-c/play/pull/300), refs [#299](https://github.com/rig-c/play/issues/299)).

### Tests and release tooling

* restore the composed-take handoff plant, and check in CI that every plant still applies ([#293](https://github.com/rig-c/play/pull/293), closes [#288](https://github.com/rig-c/play/issues/288)).
* cover the first three cold WebGL renders in a fresh browser ([#294](https://github.com/rig-c/play/pull/294), refs [#264](https://github.com/rig-c/play/issues/264)).
* release: retry registry confirmation for up to 15 minutes after publishing, with a confirmation-only rerun when a name is not served in time ([#296](https://github.com/rig-c/play/pull/296), closes [#295](https://github.com/rig-c/play/issues/295)).

## 1.27.0

### Read before upgrading

* **New subpath `@rig-c/play/composed-take`.** It exports `mountComposedTake` and `ComposedTakeError`, and the types `CameraMode`, `ComposedPlane`, `ComposedTakeOptions` and `MountedTake`. Bind planes with named `planes`. The option names and refusal codes are supported. Until the demo page ships on this entry, a minor release may retune the defaults of `transitionMs`, `autoSweep` and the pointer hover excursion. `docs/REFERENCE.md` gives each default with its date.
* **`dist/index.js` bytes change.** The root entry and the new subpath now share their renderer and player code in the private chunk `dist/_play-runtime.js`, so both use one `RigPlayer` and `CanvasRenderer`. The root exports and every existing declaration file are unchanged. If your deployment copies individual package files, ship the chunk with either entry.
* **The package ships its reference docs.** `docs/REFERENCE.md`, `docs/MIGRATION.md` and `docs/STABILITY.md` are now in the tarball, so they can be read from an installed copy. The package page already resolved the README's links against the repository.

### Features

* **composed take:** ship the composed take as the package entry `@rig-c/play/composed-take`, moved from the sample, with the camera logic in `src/composed-camera.ts` ([#291](https://github.com/rig-c/play/pull/291), closes [#290](https://github.com/rig-c/play/issues/290)).
* **package:** ship `docs/REFERENCE.md`, `docs/MIGRATION.md` and `docs/STABILITY.md` ([#286](https://github.com/rig-c/play/pull/286), closes [#285](https://github.com/rig-c/play/issues/285)).

### Bug Fixes

* **canvas:** clip composed Canvas2D attachments in stock coordinates, then project the clipped positions, so a composed take matches its stock render ([#289](https://github.com/rig-c/play/pull/289), closes [#279](https://github.com/rig-c/play/issues/279)).

### Documentation

* the README names six things the reference documents ([#281](https://github.com/rig-c/play/pull/281), refs [#280](https://github.com/rig-c/play/issues/280)).
* STABILITY records `dist/composed-camera.d.ts` as a type dependency of the subpath, not an import surface ([#289](https://github.com/rig-c/play/pull/289)).

### Tests

* cover fresh-browser Canvas2D mounts of the composed take ([#287](https://github.com/rig-c/play/pull/287), closes [#277](https://github.com/rig-c/play/issues/277)).

## 1.26.0

### Features

* **turn dials:** export `discoverTurnDials(model, durations?)`, `normalizedDial(value, range)` and the `TurnAxis` and `TurnDial` types, which find a rig's compiled yaw, pitch and body turn dials and map normalized input onto their slider ranges ([#283](https://github.com/rig-c/play/pull/283), refs [#282](https://github.com/rig-c/play/issues/282)).
* **sample:** the composed-take sample hands the camera between automatic baked travel and the pointer, binds each named plate with its own gain, checks coverage per plate and on the composed backdrop, and drives the rig's turn dials from the pointer ([#276](https://github.com/rig-c/play/pull/276), [#278](https://github.com/rig-c/play/pull/278), [#283](https://github.com/rig-c/play/pull/283)).

### Documentation

* use the `@rig-c/core` module names and the manual release wording ([#273](https://github.com/rig-c/play/pull/273)).
* add a stability inventory, `docs/STABILITY.md` ([#283](https://github.com/rig-c/play/pull/283)).

### CI

* pin the Ubuntu archive mirror for Playwright system dependencies ([#275](https://github.com/rig-c/play/pull/275)).

## 1.25.0

### Features

* **player:** replay physics from time zero with `seek(time, environmentAt)`, sampling wind and gravity at the start of each step and resuming under the standing environment ([#266](https://github.com/rig-c/play/pull/266)).
* **renderers:** report why the last render selected Canvas2D through `backendFallbackReason` on `CanvasRenderer` and `meshBackendFallbackReason` on `DomRenderer` ([#267](https://github.com/rig-c/play/pull/267)).
* **sample:** add a pointer-driven parallax camera with a centered animated figure and pan and fixed modes for comparison ([#270](https://github.com/rig-c/play/pull/270)).

### Bug Fixes

* **release:** omit the checkout-only `@rig-c/source` export condition from published manifests so installed packages resolve the built bundle and declarations ([#268](https://github.com/rig-c/play/pull/268), refs [#259](https://github.com/rig-c/play/issues/259)).

### CI

* **permissions:** limit the CI workflow token to `contents: read` ([#261](https://github.com/rig-c/play/pull/261)).
* **release:** pin npm to `12.2.2` for publication and alias repair, and exercise release packing with the same version in CI ([#262](https://github.com/rig-c/play/pull/262)).
* **smoke:** require the installed package to draw pixels in Chromium, using a packed tarball in CI and the canonical registry package after publication ([#263](https://github.com/rig-c/play/pull/263)).

## 1.24.0

### Features

* **workspace:** opt into the live TypeScript entry with `@rig-c/source`; default package imports and types keep their `dist/` entries.

### Release preparation

* **release:** use validated version-tag publication for the canonical package and both aliases.
* **dependencies:** version `@rig-c/play` independently, with exact `@rig-c/core` 3.7.0 and `@rig-c/parts` 2.37.0 development pins and matching fixture tags.

## 3.7.0

Deprecated on npm ("Version alignment withdrawn; the next release returns to the 1.x line").

**Explicit `@rig-c/source` export condition** (#254). `package.json` `exports["."]` now declares `"@rig-c/source": "./src/index.ts"` ahead of `"types": "./dist/index.d.ts"` and `"import": "./dist/index.js"`, letting workspace consumers that opt into the `@rig-c/source` condition resolve the live TypeScript entrypoint directly while standard package imports continue to resolve `./dist/index.js`.

**Validated manual version-tag publication** (#255). `.github/workflows/release.yml` now cuts releases from deliberate `vX.Y.Z` version tags pushed on `main` (and `workflow_dispatch` retries on `refs/tags/vX.Y.Z`) without automated release pull requests or a pre-existing GitHub Release dependency. Both tag push and tag retry enforce strict `vX.Y.Z` semver (`RELEASE_TAG_FORM`) and `refs/tags/vX.Y.Z` workflow refs (`RELEASE_REF_NOT_TAG`), require an explicit npm `E404` before publishing `@rig-c/play` (`RELEASE_ALREADY_PUBLISHED`, `RELEASE_REGISTRY_LOOKUP`), resolve `commits/refs%2Ftags%2FvX.Y.Z` to a 40-character commit SHA (`RELEASE_TAG_UNRESOLVED`), require `GITHUB_SHA` and post-checkout `HEAD` to match that commit (`PROVENANCE_SHA_MISMATCH`, `PROVENANCE_SHA_LOOKUP`), and verify `origin/main` ancestry (`RELEASE_TAG_NOT_ON_MAIN`) and `@rig-c/play@X.Y.Z` in `package.json` (`RELEASE_TAG_VERSION`) before publishing `@rig-c/play`, `rig-play`, and `spine-html` with provenance and registry tarball confirmation.

### Bug Fixes

* **workspace:** resolve live play source explicitly (#254) (d707d2e)
* **release:** validate explicit version-tag publication (#255) (cdc090d)

## [1.23.0](https://github.com/rig-c/play/compare/v1.22.3...v1.23.0) (2026-11-04)


### Features

* **player:** hold() steps physics at a held track time ([#248](https://github.com/rig-c/play/issues/248)) ([#249](https://github.com/rig-c/play/issues/249)) ([7049e53](https://github.com/rig-c/play/commit/7049e53bc625b2dcf1608b43b89c33b4ab2a78b7))

## [1.22.3](https://github.com/rig-c/play/compare/v1.22.2...v1.22.3) (2026-11-03)


### Bug Fixes

* **blitter:** draw past the grant in passes and tiles instead of canvas2d ([#245](https://github.com/rig-c/play/issues/245)) ([#246](https://github.com/rig-c/play/issues/246)) ([a78f2ca](https://github.com/rig-c/play/commit/a78f2ca82a0bc6a085bd1df8199b40aa14425f35))

## [1.22.2](https://github.com/rig-c/play/compare/v1.22.1...v1.22.2) (2026-11-03)


### Bug Fixes

* **blitter:** draw only through a buffer the browser granted in full ([rig-c/review#332](https://github.com/rig-c/review/issues/332)) ([#241](https://github.com/rig-c/play/issues/241)) ([7c46667](https://github.com/rig-c/play/commit/7c4666735069e85e7d35d2efee68bc4ff2eacb41))

## [1.22.1](https://github.com/rig-c/play/compare/v1.22.0...v1.22.1) (2026-11-01)


### Bug Fixes

* **readme:** title the README @rig-c/play ([#239](https://github.com/rig-c/play/issues/239)) ([a4389c6](https://github.com/rig-c/play/commit/a4389c6bf652c4fe00c8362c8a6c26e465624467)), closes [#238](https://github.com/rig-c/play/issues/238)

## [1.22.0](https://github.com/rig-c/play/compare/v1.21.3...v1.22.0) (2026-11-01)


### Features

* ship the rig-play agent skill ([#236](https://github.com/rig-c/play/issues/236)) ([a5e8efd](https://github.com/rig-c/play/commit/a5e8efdf9bfb01c89b81c6f943fb76f77e8352fd)), closes [#235](https://github.com/rig-c/play/issues/235)

## [1.21.3](https://github.com/rig-c/play/compare/v1.21.2...v1.21.3) (2026-11-01)


### Bug Fixes

* **docs:** move the Measured table to BENCHMARK.md and hold the README cap ([#229](https://github.com/rig-c/play/issues/229)) ([5668f2e](https://github.com/rig-c/play/commit/5668f2e1c9b81f884a08b7b9676c44141dff1a37)), closes [#228](https://github.com/rig-c/play/issues/228)
* show the shared banner ([#233](https://github.com/rig-c/play/issues/233)) ([1e52e76](https://github.com/rig-c/play/commit/1e52e76b68fac71323cfdb8c6c56084708630843)), closes [#232](https://github.com/rig-c/play/issues/232)

## [1.21.2](https://github.com/rig-c/play/compare/v1.21.1...v1.21.2) (2026-10-29)


### Bug Fixes

* **docs:** describe the runtime-poser draw path and point at the moved reference sections ([#226](https://github.com/rig-c/play/issues/226)) ([619ef10](https://github.com/rig-c/play/commit/619ef1016cc052dd45693f2eb0883ac507bd49d8)), closes [#225](https://github.com/rig-c/play/issues/225)

## [1.21.1](https://github.com/rig-c/play/compare/v1.21.0...v1.21.1) (2026-10-28)


### Bug Fixes

* **docs:** name @rig-c/core as the build tool's canonical package in the README and the migration guide ([#223](https://github.com/rig-c/play/issues/223)) ([0b16a15](https://github.com/rig-c/play/commit/0b16a15e1aee081e2303428138fbd1329bad5377)), closes [#222](https://github.com/rig-c/play/issues/222)

## [1.21.0](https://github.com/rig-c/play/compare/v1.20.0...v1.21.0) (2026-10-28)


### Features

* **physics:** a head-local physics input — physicsMoved(scope, motion) moves only the named constraints ([#218](https://github.com/rig-c/play/issues/218)) ([fb67c3c](https://github.com/rig-c/play/commit/fb67c3c501ba2b8f1a7193c759dc6a6eb98f5a8e))
* **runtime:** play the finished runtime poser (rig-c 2.79) and read its dark colour, draw order and clipping ([#221](https://github.com/rig-c/play/issues/221)) ([eaedd3a](https://github.com/rig-c/play/commit/eaedd3a01a928190f01f32d3042a4f13c337fc7f)), closes [#220](https://github.com/rig-c/play/issues/220)

## [1.20.0](https://github.com/rig-c/play/compare/v1.19.0...v1.20.0) (2026-10-26)


### Features

* **dom:** add opt-in atlas-backed rigid regions ([#213](https://github.com/rig-c/play/issues/213)) ([#215](https://github.com/rig-c/play/issues/215)) ([af1bff2](https://github.com/rig-c/play/commit/af1bff2699aecf447156bd8022f69b488e824d66))

## [1.19.0](https://github.com/rig-c/play/compare/v1.18.0...v1.19.0) (2026-10-26)


### Features

* **runtime:** adopt rig-c 2.74.0 and re-measure the 58-row live-frame tally ([#209](https://github.com/rig-c/play/issues/209)) ([#210](https://github.com/rig-c/play/issues/210)) ([ef447f8](https://github.com/rig-c/play/commit/ef447f843ca8d68791d32f52ad5558ff854298c8))

## [1.18.0](https://github.com/rig-c/play/compare/v1.17.1...v1.18.0) (2026-10-26)


### Features

* **runtime:** adopt core's stage-1 runtime — skins, forwarded events, restore() — pinned to rig-c 2.72.0 ([#208](https://github.com/rig-c/play/issues/208)) ([8130157](https://github.com/rig-c/play/commit/8130157fb23adbe97b3125804f687c803b1aa5f4))
* **runtime:** draw from core's runtime poser through a liveFrame() view; posedFrame() stays a detached snapshot ([#206](https://github.com/rig-c/play/issues/206)) ([1df8712](https://github.com/rig-c/play/commit/1df87123cb742191ee8ac6cc3cc8db201ebec442))


### Performance Improvements

* **posedFrame:** skip the per-frame triangle scan for frozen topology, and index slot lookups ([#198](https://github.com/rig-c/play/issues/198)) ([#199](https://github.com/rig-c/play/issues/199)) ([4f2cc2c](https://github.com/rig-c/play/commit/4f2cc2c080a8c04fd2d7588ebf5015bf1fac69ac))
* **render:** read frozen triangle topology through a private plain copy in the raster loops ([#204](https://github.com/rig-c/play/issues/204)) ([8880808](https://github.com/rig-c/play/commit/88808082b367bf9b6839da1cb03041663a362fe1))

## [1.17.1](https://github.com/rig-c/play/compare/v1.17.0...v1.17.1) (2026-10-25)


### Bug Fixes

* **loadModel:** accept the alternate set's focus key that parts 1.62+ writes ([#196](https://github.com/rig-c/play/issues/196)) ([f94da0b](https://github.com/rig-c/play/commit/f94da0b2296c441703e2d5bd39767bec6ffc87fb)), closes [#195](https://github.com/rig-c/play/issues/195)
* stabilize mesh rasterization across packed jobs ([#188](https://github.com/rig-c/play/issues/188)) ([6bebb77](https://github.com/rig-c/play/commit/6bebb77a7bb81710baeec7de50ab89ce7e1c7b2f))

## [1.17.0](https://github.com/rig-c/play/compare/v1.16.0...v1.17.0) (2026-10-23)


### Features

* **sets:** ease a drawn set's bones in and out, swapping attachments at the midpoint ([#177](https://github.com/rig-c/play/issues/177)) ([568a8ae](https://github.com/rig-c/play/commit/568a8ae43af027155eb304344120d34723729b7c))

## [1.16.0](https://github.com/rig-c/play/compare/v1.15.0...v1.16.0) (2026-10-23)


### Features

* **sets:** carry or reset the physics under bones a set switch re-poses ([#175](https://github.com/rig-c/play/issues/175)) ([8670318](https://github.com/rig-c/play/commit/86703185002042cd177015fdeb6cb864fc68b59a))

## [1.15.0](https://github.com/rig-c/play/compare/v1.14.1...v1.15.0) (2026-10-22)


### Features

* **sets:** activate several attachment sets at once when they touch disjoint slots ([#169](https://github.com/rig-c/play/issues/169)) ([2b6edbf](https://github.com/rig-c/play/commit/2b6edbf2044a8bda0509908e2b5db5180cad2ded)), closes [#168](https://github.com/rig-c/play/issues/168)
* **sets:** pose a set's drawn bones as @rig-c/parts check --set does ([#172](https://github.com/rig-c/play/issues/172)) ([5223755](https://github.com/rig-c/play/commit/5223755c37034d8df88b6f65693b2a42a428f1fa)), closes [#170](https://github.com/rig-c/play/issues/170)

## [1.14.1](https://github.com/rig-c/play/compare/v1.14.0...v1.14.1) (2026-10-21)


### Bug Fixes

* **ci:** bind push release provenance to the cut tag commit ([#164](https://github.com/rig-c/play/issues/164)) ([3f80984](https://github.com/rig-c/play/commit/3f809845e767f3e164c1472f058269ff24c165d4))
* **ci:** resolve annotated release tags through full refs ([#167](https://github.com/rig-c/play/issues/167)) ([1d2266d](https://github.com/rig-c/play/commit/1d2266d1eaf7a94ce4f8b39c52796e6fef3f7fc0))

## [1.14.0](https://github.com/rig-c/play/compare/v1.13.0...v1.14.0) (2026-10-21)


### Features

* forward adjust context and live physics parameters ([#161](https://github.com/rig-c/play/issues/161)) ([fcac1d1](https://github.com/rig-c/play/commit/fcac1d1443bf72b6301f95b30705dc11c2dffb75))

## [1.13.0](https://github.com/rig-c/play/compare/v1.12.1...v1.13.0) (2026-10-21)


### Features

* read named mesh setup geometry through core ([#159](https://github.com/rig-c/play/issues/159)) ([c77f490](https://github.com/rig-c/play/commit/c77f490605953fbcf476ef8afed709310100f661))

## [1.12.1](https://github.com/rig-c/play/compare/v1.12.0...v1.12.1) (2026-10-21)


### Bug Fixes

* **ci:** bind dispatched publication to its checkout commit ([#158](https://github.com/rig-c/play/issues/158)) ([2aa6b6a](https://github.com/rig-c/play/commit/2aa6b6a6bf535fa93be7aebe010e63eca6c03cbc)), closes [#155](https://github.com/rig-c/play/issues/155)
* **ci:** retry publication for an already-cut release tag ([#156](https://github.com/rig-c/play/issues/156)) ([12d3e20](https://github.com/rig-c/play/commit/12d3e20bf2fce93598deb97214b50f267103b045))

## [1.12.0](https://github.com/rig-c/play/compare/v1.11.2...v1.12.0) (2026-10-18)


### Features

* add read-only slotIdentity() snapshot coherent with posedFrame ([#144](https://github.com/rig-c/play/issues/144)) ([#145](https://github.com/rig-c/play/issues/145)) ([3666f4f](https://github.com/rig-c/play/commit/3666f4f7ba56ed790b4fe8dc26394907655ea905))

## [1.11.2](https://github.com/rig-c/play/compare/v1.11.1...v1.11.2) (2026-10-18)


### Bug Fixes

* snapshot-backed deterministic seek ([#141](https://github.com/rig-c/play/issues/141)) ([#142](https://github.com/rig-c/play/issues/142)) ([55cba45](https://github.com/rig-c/play/commit/55cba455128424dfadd8887b03060c21751aa930))

## [1.11.1](https://github.com/rig-c/play/compare/v1.11.0...v1.11.1) (2026-10-18)


### Bug Fixes

* report canvas2d on DomRenderer.meshBackendActive after flush fallback ([#138](https://github.com/rig-c/play/issues/138)) ([#139](https://github.com/rig-c/play/issues/139)) ([3022a29](https://github.com/rig-c/play/commit/3022a2959669493998351b738561c3e272d65ad1))

## [1.11.0](https://github.com/rig-c/play/compare/v1.10.1...v1.11.0) (2026-10-17)


### Features

* **player:** read sets.json and expose sets() / setSet() ([#134](https://github.com/rig-c/play/issues/134), [#135](https://github.com/rig-c/play/issues/135)) ([defe097](https://github.com/rig-c/play/commit/defe097340a9dc70bbde64ac0c8a73a4594c3d23))

## [1.10.1](https://github.com/rig-c/play/compare/v1.10.0...v1.10.1) (2026-10-14)


### Bug Fixes

* reuse mesh rasters across Float32-rounded integer translations ([9ff9862](https://github.com/rig-c/play/commit/9ff9862a3938103b4789e2a898ff5f493c3e5431))

## [1.10.0](https://github.com/rig-c/play/compare/v1.9.2...v1.10.0) (2026-10-13)


### Features

* **player:** the page sets the physics environment and tells the rig it moved — environment() and moved() ([#122](https://github.com/rig-c/play/issues/122)) ([1faf35e](https://github.com/rig-c/play/commit/1faf35e8301f2b29467756533cae4065b8d54f67))

## [1.9.2](https://github.com/rig-c/play/compare/v1.9.1...v1.9.2) (2026-10-13)


### Bug Fixes

* **player:** step physics on rig-c's render clock, so a fixed-rate player shows no single-frame spring jump ([#116](https://github.com/rig-c/play/issues/116)) ([a016c73](https://github.com/rig-c/play/commit/a016c732706864421ff14f15a8b2a51e0a300570)), closes [#103](https://github.com/rig-c/play/issues/103)

## [1.9.1](https://github.com/rig-c/play/compare/v1.9.0...v1.9.1) (2026-10-13)


### Performance Improvements

* **canvas2d:** draw mesh triangles from the whole page except on Linux WebKit — macOS Safari pays 12–15% for the per-triangle sub-rect ([#108](https://github.com/rig-c/play/issues/108)) ([84cf5bf](https://github.com/rig-c/play/commit/84cf5bf6bde76eeef8275e32f2baa722c0d71228))

## [1.9.0](https://github.com/rig-c/play/compare/v1.8.2...v1.9.0) (2026-10-13)


### Features

* **dom:** the element mode draws meshes through the shared WebGL context by default — canvas2d becomes its fallback ([#111](https://github.com/rig-c/play/issues/111)) ([62cf482](https://github.com/rig-c/play/commit/62cf4823857f796a08af0c25df09d81dcafa89b3))

## [1.8.2](https://github.com/rig-c/play/compare/v1.8.1...v1.8.2) (2026-10-13)


### Bug Fixes

* **canvas2d:** close mesh seams by moving each triangle edge along its normal, not its corners from the centroid ([#105](https://github.com/rig-c/play/issues/105)) ([b6d1d91](https://github.com/rig-c/play/commit/b6d1d91634897a5a07416332f3002a296dcf1d33)), closes [#104](https://github.com/rig-c/play/issues/104)

## [1.8.1](https://github.com/rig-c/play/compare/v1.8.0...v1.8.1) (2026-10-11)


### Bug Fixes

* **pkg:** the package is @rig-c/play and the repository is rig-c/play — rig-play and spine-html stay as aliases ([#99](https://github.com/rig-c/play/issues/99)) ([5b47a34](https://github.com/rig-c/play/commit/5b47a347ae9816336f8184183835e88c7b289b00)), closes [#98](https://github.com/rig-c/play/issues/98)

## [1.8.0](https://github.com/firejune/rig-play/compare/v1.7.0...v1.8.0) (2026-10-11)


### Features

* **player:** entry weight and additive layers on the tracks — play/queue take alpha and additive, setAlpha changes a weight live ([#96](https://github.com/firejune/rig-play/issues/96)) ([5663a36](https://github.com/firejune/rig-play/commit/5663a36b1ce52b460510ee3621873c0ef57f9eb0))

## [1.7.0](https://github.com/firejune/rig-play/compare/v1.6.0...v1.7.0) (2026-10-11)


### Features

* **player:** stand the player on the live tracks from the first play (tracks: true), so the first composing call never replays ([#94](https://github.com/firejune/rig-play/issues/94)) ([1d1e9d1](https://github.com/firejune/rig-play/commit/1d1e9d163f9d252bd6cf84ffdd975aee0067d052))

## [1.6.0](https://github.com/firejune/rig-play/compare/v1.5.0...v1.6.0) (2026-10-11)


### Features

* **player:** a slot filter — which slots a player draws, up front and live, in both modes ([#91](https://github.com/firejune/rig-play/issues/91)) ([9e59bac](https://github.com/firejune/rig-play/commit/9e59bac8216476fd74d383030a8736b8d5094e9c)), closes [#88](https://github.com/firejune/rig-play/issues/88)

## [1.5.0](https://github.com/firejune/rig-play/compare/v1.4.0...v1.5.0) (2026-10-11)


### Features

* **player:** several tracks — play on a track with a mix, queue, clear — on rig-c's live tracks, with a plain play unchanged ([#89](https://github.com/firejune/rig-play/issues/89)) ([4ef1c1f](https://github.com/firejune/rig-play/commit/4ef1c1fd159e4b8c7daf984bb9e6524e448015eb)), closes [#87](https://github.com/firejune/rig-play/issues/87)

## [1.4.0](https://github.com/firejune/rig-play/compare/v1.3.0...v1.4.0) (2026-10-11)


### Features

* **loader:** load for the canvas mode without cutting regions, or cut them into data: URLs ([#84](https://github.com/firejune/rig-play/issues/84)) ([e1b4a29](https://github.com/firejune/rig-play/commit/e1b4a29636b51a871c0dad50bbc0c2a2c529968b))
* **player:** change the skin on a live player, say what ModelAssets.stage is, and land the region-loading tests [#84](https://github.com/firejune/rig-play/issues/84) shipped without ([#86](https://github.com/firejune/rig-play/issues/86)) ([5b1fda3](https://github.com/firejune/rig-play/commit/5b1fda31a8c5f20f274d8034420f6d1ee2ebe072))

## [1.3.0](https://github.com/firejune/rig-play/compare/v1.2.0...v1.3.0) (2026-10-11)


### Features

* **render:** give CanvasRenderer syncPixelRatio(), the DOM tier's call with the same meaning ([#82](https://github.com/firejune/rig-play/issues/82)) ([e30f034](https://github.com/firejune/rig-play/commit/e30f034a78603b57732574d95209719003707eec))

## [1.2.0](https://github.com/firejune/rig-play/compare/v1.1.0...v1.2.0) (2026-10-10)


### Features

* **player:** pass rig-c's bone-local adjust hook through RigPlayer, and re-pose a held pose on demand ([#80](https://github.com/firejune/rig-play/issues/80)) ([fbc4ae2](https://github.com/firejune/rig-play/commit/fbc4ae2579f593eff8a954947bbcd557168d13c7)), closes [#79](https://github.com/firejune/rig-play/issues/79)

## [1.1.0](https://github.com/firejune/rig-play/compare/v1.0.0...v1.1.0) (2026-10-10)


### Features

* **player:** read a bone's world transform by name and the bounds of the pose the player holds ([#75](https://github.com/firejune/rig-play/issues/75)) ([c41fd7f](https://github.com/firejune/rig-play/commit/c41fd7f675e8c5231f1a38b7b3a9dbd8047e3ff3)), closes [#73](https://github.com/firejune/rig-play/issues/73)


### Bug Fixes

* **docs:** a table from spine-html 0.8 to rig-play 1.0, and what 1.0.0 has no counterpart for ([#76](https://github.com/firejune/rig-play/issues/76)) ([f0b6ce4](https://github.com/firejune/rig-play/commit/f0b6ce47941f8e8ef8056884506e5c7a313af9d4))

## [1.0.0](https://github.com/firejune/rig-play/compare/v0.8.0...v1.0.0) (2026-10-10)


### ⚠ BREAKING CHANGES

* **package:** published as rig-play; spine-html continues as a byte-identical alias.
* **package:** the `@esotericsoftware/spine-core` peer dependency is removed — the package declares no peer and needs nothing installed beside it (rig-c/core is bundled). No `./binary` entry remains (removed in #60; `spine-html/binary` is asserted to be ERR_PACKAGE_PATH_NOT_EXPORTED).
* **player:** removed exports, with replacements:
    - `SpineHtmlRenderer` -> `DomRenderer` (`render(frame: PosedFrame)`,
      constructor `(root, regionImages, pageImages)`), or `RigPlayer`
    - `loadSkeletonAssets`, `loadAtlasAssets`, `loadSkeletonJson` -> `loadModel`
    - `spine-html/binary` / `loadSkeletonBinary` -> removed (Spine exports are
      refused; build with `rigc build`)
    - `DomTexture` -> removed
    - `unpackRegions(atlas: TextureAtlas, ...)` -> `unpackRegions(pages: PageLayout[], pageImages)`
    - new: `RigPlayer`, `loadModel`, `PosedFrame`, `PosedSlot`, `PosedRegion`,
      `PosedMesh`, `PosedClip`, `BlendMode`, `ModelAssets`, `PageLayout`

### Features

* **package:** link nothing from Esoteric Software — drop the spine-core peer and both runtimes, the oracle and frame gate, the spineboy fetch; pin rig-c exactly ([#69](https://github.com/firejune/rig-play/issues/69)) ([52ead20](https://github.com/firejune/rig-play/commit/52ead203c2eeeefafdc2a3811f620fe106550d5e))
* **package:** publish as rig-play, keep spine-html as a byte-identical alias, and state what the package and the repository link ([#70](https://github.com/firejune/rig-play/issues/70)) ([1c3b18d](https://github.com/firejune/rig-play/commit/1c3b18d695f8e4b137f20a0be4f7d50f53d30f31))
* **player:** load skeleton.model.json, pose it through rig-c/core, and draw a PosedFrame instead of a spine-core Skeleton ([#66](https://github.com/firejune/rig-play/issues/66)) ([0681482](https://github.com/firejune/rig-play/commit/06814829edfb5b1ff86b3854a303a920f6020666))
* **render:** add a canvas render mode that draws the whole frame into one canvas through the shared WebGL context ([#68](https://github.com/firejune/rig-play/issues/68)) ([3d55339](https://github.com/firejune/rig-play/commit/3d55339ce381a25e9440256d18905e4a7a1b4073)), closes [#61](https://github.com/firejune/rig-play/issues/61)

## [0.8.0](https://github.com/firejune/spine-html/compare/v0.7.1...v0.8.0) (2026-09-19)


### Features

* **core:** run on spine-core 4.1 and 4.0, each held by a CI column ([#54](https://github.com/firejune/spine-html/issues/54)) ([0db050b](https://github.com/firejune/spine-html/commit/0db050b97882032bd634f1af07238e4b73f87187)), closes [#53](https://github.com/firejune/spine-html/issues/53)

## [0.7.1](https://github.com/firejune/spine-html/compare/v0.7.0...v0.7.1) (2026-09-18)


### Bug Fixes

* **loader:** unpack rotated atlas regions the way spine-core's UVs say ([#50](https://github.com/firejune/spine-html/issues/50)) ([f10e7c5](https://github.com/firejune/spine-html/commit/f10e7c561c195df9884178ebd428c27b65a2d1b2)), closes [#49](https://github.com/firejune/spine-html/issues/49)

## [0.7.0](https://github.com/firejune/spine-html/compare/v0.6.0...v0.7.0) (2026-09-18)


### Features

* **core:** run on spine-core 4.2 as well as 4.3, behind one access seam ([#45](https://github.com/firejune/spine-html/issues/45)) ([602ff94](https://github.com/firejune/spine-html/commit/602ff943c6b006d76520c4c9b21a5d909b7cac63))

## [0.6.0](https://github.com/firejune/spine-html/compare/v0.5.2...v0.6.0) (2026-09-18)


### Features

* **renderer:** clipping attachments as element-level clip-paths ([#41](https://github.com/firejune/spine-html/issues/41)) ([3d7c73d](https://github.com/firejune/spine-html/commit/3d7c73ddde67fedbf428eb5b0d2213508fe88ac4)), closes [#36](https://github.com/firejune/spine-html/issues/36)


### Bug Fixes

* **render:** honour pma atlas pages in every tier ([#43](https://github.com/firejune/spine-html/issues/43)) ([0c441c3](https://github.com/firejune/spine-html/commit/0c441c330cf2fe3f254387b0a6a1e5f3dc776d36))

## [0.5.2](https://github.com/firejune/spine-html/compare/v0.5.1...v0.5.2) (2026-09-18)


### Bug Fixes

* **loader:** cut rigid regions in the image's own frame so pages may ship at another resolution ([#33](https://github.com/firejune/spine-html/issues/33)) ([039ba85](https://github.com/firejune/spine-html/commit/039ba858899d0eb5136ebc21b5ce913e4216ce79)), closes [#32](https://github.com/firejune/spine-html/issues/32)

## [0.5.1](https://github.com/firejune/spine-html/compare/v0.5.0...v0.5.1) (2026-09-18)


### Bug Fixes

* **build:** keep the demo entry out of the published package ([#29](https://github.com/firejune/spine-html/issues/29)) ([cfcc255](https://github.com/firejune/spine-html/commit/cfcc255297f12bc5a062b6ce9e6a8e3ec3e17148)), closes [#24](https://github.com/firejune/spine-html/issues/24)


### Performance Improvements

* **loader:** cut atlas regions concurrently instead of one toBlob at a time ([#31](https://github.com/firejune/spine-html/issues/31)) ([8543977](https://github.com/firejune/spine-html/commit/8543977f5bb77ee8868f69d0ed64821d464ab903)), closes [#27](https://github.com/firejune/spine-html/issues/27)

## [0.5.0](https://github.com/firejune/spine-html/compare/v0.4.1...v0.5.0) (2026-09-17)


### Features

* **loader:** load an atlas once and read several skeletons against it ([#18](https://github.com/firejune/spine-html/issues/18)) ([1747cc6](https://github.com/firejune/spine-html/commit/1747cc66a450b90e75bcd07020260e3cc57e600b)), closes [#6](https://github.com/firejune/spine-html/issues/6)
* **loader:** read binary (.skel) exports through a separate spine-html/binary entry ([#22](https://github.com/firejune/spine-html/issues/22)) ([5ff069b](https://github.com/firejune/spine-html/commit/5ff069b040b80d6ecfb3f98a02ebd9a7117f48b0))
* **renderer:** syncPixelRatio() and a backing-pixels counter for scaled stages ([#20](https://github.com/firejune/spine-html/issues/20)) ([d32928e](https://github.com/firejune/spine-html/commit/d32928ec3099bc6feca0823a2dd6f75568603b16)), closes [#9](https://github.com/firejune/spine-html/issues/9)


### Bug Fixes

* **build:** write .js on relative imports so Node's resolver can load the package ([#23](https://github.com/firejune/spine-html/issues/23)) ([55409d8](https://github.com/firejune/spine-html/commit/55409d8ff5a0399bd0674f14d4e7b7219a17868a)), closes [#16](https://github.com/firejune/spine-html/issues/16)
* **mesh:** draw a per-triangle source sub-rect in the canvas2d path ([#19](https://github.com/firejune/spine-html/issues/19)) ([232bb39](https://github.com/firejune/spine-html/commit/232bb391cb8bbc7eea7633595ce616f346ad384f))
* **mesh:** release a page's GL texture when its last renderer is disposed ([#21](https://github.com/firejune/spine-html/issues/21)) ([a3a1fd5](https://github.com/firejune/spine-html/commit/a3a1fd54a3750727ffac6db30cd503a590f48998)), closes [#15](https://github.com/firejune/spine-html/issues/15)
* **mesh:** shrink the canvas backing when pixelRatio drops ([#11](https://github.com/firejune/spine-html/issues/11)) ([7258d3f](https://github.com/firejune/spine-html/commit/7258d3f1753bbcaa4059bf2aa3a27ef9385c2dd9)), closes [#8](https://github.com/firejune/spine-html/issues/8)
