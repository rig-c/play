# Benchmarking @rig-c/play

The README's [*Measured*](../README.md#measured) summarizes this standing
comparison. The full table and its conditions, where each side wins and loses,
the Safari mesh-backend readings and the 0.x numbers are here, followed by the
benchmark that produces the table.

## Measured

**Standing comparison against `@esotericsoftware/spine-webgl 4.3.13` (`npm run bench`, #39)** —
measured on 2026-10-17 in **headed** Chromium `151.0.7922.34` on an Apple M4 GPU
(`ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)`, macOS `Darwin 25.6.0`,
10 cores, 32 GiB RAM, `1280×720` viewport, `devicePixelRatio: 1`, 100 warm-up frames +
600 measured frames per row, `loadPerCoreBefore: 0.33`, `loadPerCoreAfter: 0.33` under the
`1.0` load guard; each row is its own page load with only that runtime animating, and grid
scenes batch the official skeletons through one shared WebGL canvas while `small players`
mounts independent player instances):

| scene | runtime | rig | clipped to | fps | pose ms | render ms | drawn players | triangles | draw calls | origin Δpx | live contexts |
| --- | --- | --- | --- | --: | --: | --: | --: | --: | --: | --: | --: |
| 1 meshed rig animating | dom | `portrait-packed` `turn` | pane | 59.99 | 0.17 | 0.16 | —/1 | 48 | — | 0.007 | —/1 |
| 1 meshed rig animating | canvas | `portrait-packed` `turn` | pane | 59.99 | 0.23 | 0.18 | —/1 | 0 | 0 | 0.007 | —/1 |
| 1 meshed rig animating | official | `portrait-packed` `turn` | pane | 60.00 | 0.05 | 0.13 | 1/1 | 88 | 1 | 0.000 | 1/1 |
| 4 meshed rigs animating | dom | `portrait-packed` `turn` | pane | 60.01 | 0.46 | 0.48 | —/4 | 96 | — | 0.009 | —/1 |
| 4 meshed rigs animating | canvas | `portrait-packed` `turn` | pane | 60.00 | 0.60 | 0.49 | —/4 | 176 | 2 | 0.009 | —/1 |
| 4 meshed rigs animating | official | `portrait-packed` `turn` | pane | 59.99 | 0.13 | 0.17 | 4/4 | 352 | 1 | 0.000 | 1/1 |
| 16 meshed rigs animating | dom | `portrait-packed` `turn` | pane | 60.00 | 0.66 | 0.74 | —/16 | 384 | — | 0.010 | —/1 |
| 16 meshed rigs animating | canvas | `portrait-packed` `turn` | pane | 59.87 | 0.84 | 0.50 | —/16 | 704 | 8 | 0.010 | —/1 |
| 16 meshed rigs animating | official | `portrait-packed` `turn` | pane | 60.00 | 0.21 | 0.30 | 16/16 | 1408 | 1 | 0.000 | 1/1 |
| 36 meshed rigs animating | dom | `portrait-packed` `turn` | pane | 48.28 | 1.24 | 1.42 | —/36 | 1104 | — | 0.010 | —/1 |
| 36 meshed rigs animating | canvas | `portrait-packed` `turn` | pane | 60.11 | 1.15 | 0.85 | —/36 | 1760 | 20 | 0.010 | —/1 |
| 36 meshed rigs animating | official | `portrait-packed` `turn` | pane | 60.00 | 0.43 | 0.49 | 36/36 | 3168 | 1 | 0.000 | 1/1 |
| 64 meshed rigs animating | dom | `portrait-packed` `turn` | pane | 29.07 | 2.13 | 2.69 | —/64 | 1824 | — | 0.010 | —/1 |
| 64 meshed rigs animating | canvas | `portrait-packed` `turn` | pane | 53.99 | 1.62 | 1.17 | —/64 | 3168 | 36 | 0.010 | —/1 |
| 64 meshed rigs animating | official | `portrait-packed` `turn` | pane | 59.99 | 0.42 | 0.54 | 64/64 | 5632 | 1 | 0.000 | 1/1 |
| 1 meshed rig animating (canvas2d) | dom | `portrait-packed` `turn` | pane | 60.00 | 0.18 | 0.28 | —/1 | 48 | — | 0.007 | —/0 |
| 1 meshed rig animating (canvas2d) | canvas | `portrait-packed` `turn` | pane | 60.00 | 0.20 | 0.18 | —/1 | 88 | 1 | 0.007 | —/1 |
| 1 meshed rig animating (canvas2d) | official | `portrait-packed` `turn` | pane | 59.99 | 0.06 | 0.14 | 1/1 | 88 | 1 | 0.000 | 1/1 |
| 16 meshed rigs animating (canvas2d) | dom | `portrait-packed` `turn` | pane | 59.89 | 0.65 | 0.99 | —/16 | 384 | — | 0.010 | —/0 |
| 16 meshed rigs animating (canvas2d) | canvas | `portrait-packed` `turn` | pane | 60.00 | 0.93 | 0.59 | —/16 | 792 | 9 | 0.010 | —/1 |
| 16 meshed rigs animating (canvas2d) | official | `portrait-packed` `turn` | pane | 60.00 | 0.18 | 0.31 | 16/16 | 1408 | 1 | 0.000 | 1/1 |
| 1 held pose | dom | `portrait-packed` `turn` | pane | 60.11 | 0.00 | 0.15 | —/1 | 0 | — | 0.007 | —/1 |
| 1 held pose | canvas | `portrait-packed` `turn` | pane | 60.02 | 0.01 | 0.11 | —/1 | 0 | 0 | 0.007 | —/1 |
| 1 held pose | official | `portrait-packed` `turn` | pane | 60.00 | 0.00 | 0.13 | 1/1 | 88 | 1 | 0.000 | 1/1 |
| 16 held poses | dom | `portrait-packed` `turn` | pane | 60.09 | 0.00 | 0.43 | —/16 | 0 | — | 0.010 | —/1 |
| 16 held poses | canvas | `portrait-packed` `turn` | pane | 59.99 | 0.01 | 0.55 | —/16 | 0 | 0 | 0.010 | —/1 |
| 16 held poses | official | `portrait-packed` `turn` | pane | 60.08 | 0.00 | 0.35 | 16/16 | 1408 | 1 | 0.000 | 1/1 |
| 64 held poses | dom | `portrait-packed` `turn` | pane | 59.99 | 0.02 | 2.43 | —/64 | 0 | — | 0.010 | —/1 |
| 64 held poses | canvas | `portrait-packed` `turn` | pane | 60.10 | 0.02 | 2.56 | —/64 | 0 | 0 | 0.010 | —/1 |
| 64 held poses | official | `portrait-packed` `turn` | pane | 60.10 | 0.00 | 0.90 | 64/64 | 5632 | 1 | 0.000 | 1/1 |
| 1 rigid rig animating | dom | `walk-packed` `walk` | pane | 59.99 | 0.30 | 0.15 | —/1 | 0 | — | 0.007 | —/1 |
| 1 rigid rig animating | canvas | `walk-packed` `walk` | pane | 59.99 | 0.33 | 0.21 | —/1 | 30 | 1 | 0.007 | —/1 |
| 1 rigid rig animating | official | `walk-packed` `walk` | pane | 60.00 | 0.04 | 0.16 | 1/1 | 30 | 1 | 0.000 | 1/1 |
| 16 rigid rigs animating | dom | `walk-packed` `walk` | pane | 60.00 | 0.77 | 0.65 | —/16 | 0 | — | 0.010 | —/1 |
| 16 rigid rigs animating | canvas | `walk-packed` `walk` | pane | 60.00 | 0.62 | 0.47 | —/16 | 480 | 16 | 0.010 | —/1 |
| 16 rigid rigs animating | official | `walk-packed` `walk` | pane | 60.00 | 0.15 | 0.22 | 16/16 | 480 | 1 | 0.000 | 1/1 |
| 64 rigid rigs animating | dom | `walk-packed` `walk` | pane | 59.89 | 1.58 | 1.63 | —/64 | 0 | — | 0.010 | —/1 |
| 64 rigid rigs animating | canvas | `walk-packed` `walk` | pane | 42.00 | 1.50 | 1.21 | —/64 | 1920 | 64 | 0.010 | —/1 |
| 64 rigid rigs animating | official | `walk-packed` `walk` | pane | 60.00 | 0.14 | 0.13 | 64/64 | 1920 | 1 | 0.000 | 1/1 |
| 8 small players | dom | `walk-packed` `walk` | cell | 60.00 | 0.24 | 0.18 | —/8 | 0 | — | 0.012 | —/1 |
| 8 small players | canvas | `walk-packed` `walk` | cell | 60.00 | 0.33 | 0.30 | —/8 | 240 | 8 | 0.012 | —/1 |
| 8 small players | official | `walk-packed` `walk` | cell | 60.00 | 0.09 | 0.24 | 8/8 | 240 | 8 | 0.007 | 8/8 |
| 20 small players | dom | `walk-packed` `walk` | cell | 60.00 | 1.03 | 0.84 | —/20 | 0 | — | 0.015 | —/1 |
| 20 small players | canvas | `walk-packed` `walk` | cell | 59.99 | 0.69 | 0.54 | —/20 | 600 | 20 | 0.015 | —/1 |
| 20 small players | official | `walk-packed` `walk` | cell | 60.00 | 0.13 | 0.24 | 16/20 | 480 | 16 | 0.006 | 16/20 |


Where each side wins and loses on that table:

- **High-count meshed grids (`36` and `64 meshed rigs animating`) — `official` wins**: batching
  all 64 skeletons into one WebGL canvas holds `59.99 fps` (`5,632 triangles` in `1 draw call`),
  while `canvas` mode drops to `53.99 fps` (per-player `drawImage` blits from the shared WebGL
  context) and `dom` mode drops to `48.28 fps` at 36 rigs and `29.07 fps` at 64 rigs (per-part
  mesh canvas blits + DOM compositing). Up to 16 animating meshed rigs all three hold `60 fps`.
- **Held poses (`1`, `16`, `64 held poses`) — `dom` and `canvas` skip rasterization**: both
  modes reuse their rasters (`0 triangles`, `0 draw calls`), while `official` redraws
  `88` / `1,408` / `5,632 triangles` every frame.
- **Rigid-heavy grids (`64 rigid rigs animating`) — `dom` and batched `official` hold `60 fps`**:
  `dom` updates `<img>` CSS transforms (`0 triangles`, `59.89 fps`), whereas `canvas` pays 64
  per-player `drawImage` blits (`42.00 fps`).
- **Many independent players on one page (`20 small players`) — `dom` and `canvas` draw all 20;
  `official` loses 4 to the browser's 16-context WebGL cap**: both `@rig-c/play` modes share at
  most one WebGL context across the page, while mounting 20 independent `spine-webgl` players
  evicts 4 contexts (`16/20 drawn players`, `16/20 live contexts`).

**The element mode's mesh backend is `'webgl'` by default since 1.9 (#109)**, read off
macOS Safari on 2026-10-13 (1.8.2, gallery rig `look-packed`: 4 meshes, 464
triangles, `sweep`; the demo's stats line after a 30 s settle; the Mac was also
serving the builds, so absolute fps is low and only the comparison is the point —
readings verbatim on #25):

| macOS Safari | 1 rig | 10 rigs (4,640 triangles) |
| --- | --: | --: |
| canvas2d mesh backend | 21–26 fps | 2–3 fps |
| webgl mesh backend | 60 fps | 58 fps |

Nothing is claimed here for mobile browsers: no phone or tablet has been measured
on the 1.x line.

The numbers below are older: measured on the 0.x line, on the spineboy exports it then played (PoC, Apple silicon —
headless and on-device numbers are labeled, they do **not** substitute for each other).
The renderer tiers they describe carried over; they have not been re-measured since the
player moved to rigc's model (#60):

- Rigid only (spineboy-ess), headless Chromium: 10 skeletons / 180 slot images at
  **~0.03 ms skeleton math + ~0.22 ms DOM writes per frame** — about 1.5% of a
  60 fps frame budget. On-device Safari: 10 rigid skeletons hold **60 fps**.
- With meshes (spineboy-pro), headless Chromium: 1 skeleton = **~0.05 ms + ~0.5 ms
  render** (8 mesh canvases, 323 triangles); 10 running skeletons = **~3.5 ms/frame**
  total, smooth.
- Dirty-skip: 10 *static* skeletons (pose held) = **~0.4 ms/frame** headless and
  **~0.6 ms** on-device Safari — unchanged meshes reuse their raster, so idle or
  held parts cost nothing anywhere.
- Real Safari (on-device), canvas2d mesh backend: in-callback JS stays **~4–5
  ms/frame** for 10 running meshed skeletons — but the rAF rate tells the real
  story: **meshed ×1 = 37 fps, meshed ×10 = 3–4 fps** (rigid-only ×10 = 60 fps).
  The cost lives outside the frame callback, in the compositor/GPU process:
  Safari antialiases canvas2d **clip paths**, so every triangle pays for an AA
  mask. Chromium doesn't antialias clips and stays smooth. This is what the
  optional WebGL mesh backend (below) removes.
- Real Safari (on-device), **webgl mesh backend**: meshed ×1 holds **60 fps**
  (vs 37 on canvas2d), and the meshed ×10 stress scene jumps **3–4 → 45 fps** —
  80 mesh canvases / 3230 triangles redrawn every frame (0 reused, the worst
  case), in-callback JS ~5.8 ms at dpr=1. The per-triangle clip-AA tax is gone;
  the remaining gap to 60 is the blit/compositing cost of a 10-skeleton stress
  scene, not a per-triangle cost.
- Headless-WebKit numbers are a **software rasterizer** and measured up to 28×
  off real Safari in both directions — useful for visual regression only, never
  as Safari perf evidence.

## Benchmark: DOM, canvas and official WebGL

```bash
bun run bench:dev     # the page, for a person to watch (and for Safari)
bun run bench         # drives it in a headed Chromium and writes a report
bun run bench --headless # counters only; all timing fields are null
```

`bench/` is a separate vite project — not part of the library, and not part of
what `bun run build` emits — that compares DOM, whole-canvas and the independent
official WebGL reader, each with its own stats line. The paired JSON hash must
match the model before an official comparison can publish readings.
Scenes by query string: `?scene=mesh` (`portrait-packed` turning its head, the
deform tier working every frame), `?scene=held` (the same pose frozen, where
unchanged meshes reuse their raster and an unchanged frame is reused),
`?scene=rigid` (`walk-packed`, region attachments only) and
`?scene=many&count=N` independent players; `?rig=` and `?model=` name another
build. All four take `&count=N` up to 64 (a page limit, so that a cell stays
something you can see), laid out on one grid whose per-rig scale shrinks with
the column count, so a step up in count adds rigs rather than cropping the ones
already there.

**The comparison uses the same framing.** All paths place rigs with one derivation and
clip each to the same rect — the pane for a grid, the rig's own cell for `many`
— with `overflow: hidden` on a box, the way a page embeds a player, and then
*check* it: each side reports `origin Δpx`, the largest gap between where the
grid puts a rig and where that side drew it, and the report table carries it per
row. (`contain: layout paint` is deliberately not used: paint containment clips
to the same edge `overflow: hidden` does, and what it adds past the clip — a
stacking context, a containing block, an independent formatting context —
changes how one side is composited and buys the comparison nothing.) Production
modes retain the package's shared WebGL context. Official grid scenes batch
all skeletons through one context; only `many` uses independent contexts.
Official surviving contexts and drawn players are counted separately from
requested players. Production survival counters are null where its public
API cannot measure them, rather than treating requested counts as survivors.

`scripts/bench.mjs` walks `bench/scenes.json`, opens each scene in a **headed**
Chromium (a hidden page throttles `requestAnimationFrame`, so a headless
reading would be the browser's power policy rather than either mode's cost),
runs a fixed number of frames per mode — one at a time, because rAF has a single
cadence per document — and writes JSON plus a markdown table with the
conditions attached: browser version, device pixel ratio, window size, GPU
string, and the load average before and after. A software or unidentified GPU
invalidates a headed timing report. Over a load threshold it stamps the
whole report `INVALID: load average too high` and exits non-zero, because a
benchmark on a busy machine measures the machine. `--corpus <dir>` points it at
local rigc builds that never enter this repository. `--headless` instead steps
fixed frames and records counters only: FPS, pose/render timing and GPU fields
are null, with “측정 불가: 헤드리스” in JSON and the table. The official
additive-batching and drawing-buffer settings are recorded as conditions.

> **Performance numbers pending.** Counter reports establish the instrument,
> not a performance comparison. A timing reading taken on
> a loaded machine, a CI runner or a headless browser would not be worth
> printing. The table will be taken the way every other number in this README
> was: the stats lines read on a real device, on a quiet machine, per scene
> and per engine — including Safari, which stays manual because no automation
> preserves what is being measured there. Until then the instrument exists and
> the measurement does not.

The server is part of the test: a run tests whatever is being served on its
port. Two checkouts of this repository on one machine (a worktree, a second
clone) default to the same port 4321 and reuse an existing server, so the
second run quietly tests the first one's build — green, and about the wrong
tree. Give each concurrent checkout its own port with `TEST_PORT`
(`TEST_PORT=4333 bun run test`); setting it also disables server reuse, so a
busy port fails the run instead of being borrowed. Unset, nothing changes:
port 4321, reuse unless `CI`.

Standing rule: **headless numbers are never Safari performance evidence** —
nothing in the suite asserts timing, and headless-WebKit fps/ms readings do
not transfer (software rasterizer, measured up to 28× off real Safari). The
perf oracle is the demo's stats line on a real device.

## Load to first draw (development harness)

`bench/load.html` profiles loading separately from the steady-state benchmark.
Its official reference is `spine-pixi-v8` 4.3.13 in a private, non-workspace
install under `bench/oracle`; no official code enters the library bundle.

Prepare the isolated reference with
`npm ci --prefix bench/oracle --legacy-peer-deps --ignore-scripts`, then run
`bash scripts/fetch-load-assets.sh`, `bash scripts/fetch-assets.sh` and
`node scripts/prepare-load-bench.mjs`. The last command fetches the baseline
player and renderer sources from an immutable origin revision and records
their archive hash. The baseline renderer is independent of the candidate;
changing a renderer cannot silently change both arms. Check with
`bun scripts/check-load-profile.mjs` and
`node node_modules/typescript/bin/tsc --noEmit -p bench/tsconfig.load.json`.

Run `node scripts/load-bench.mjs --dry-run` before admitting a timed run.
It uses the actual browser, checks one model request per load, requires the
instrumented phases, and compares baseline/candidate first frames, three
RawPoses with signed zero preserved, and native pixels of every region (decoded URL images versus page-backed
canvas pixels for the explicit atlas candidate). Explicit blob/data map pixels
are checked separately outside the clock. Correctness serialization and image decoding happen outside
the clock. Timed runs compare first frames; the additional RawPoses and region
pixel checks run only in the dry-run. Measurement uses
`node scripts/load-bench.mjs --runs 12` on the exclusive remote runner.
The DOM candidate explicitly selects `regions: 'atlas'`; the default stays
`'blob'`. The output is `bench-results/203/load-results.json`, including raw spans,
input hashes, nearest-rank p50/p95, IQR and paired differences. Do not use dry-run timings
as measurements.

The cases are the adapters benchmark's checksum-pinned spineboy and raptor
inputs and the public parts-built wind-wave fixture. Each runs in default DOM
mode and canvas mode (`regions: 'none'`), with cold and warm results separate.
Cold means a fresh browser context with an empty browser asset cache; OS,
server and network caches are not cleared. Warm means loading the assets
again in the same context, with a new player and the renderer's shared GPU
context retained. JavaScript imports precede the clock. Order reverses on
alternate pairs; asynchronous loads cannot be compared within one animation
frame.

The opt-in Vite transform records fetch/body, the core JSON parse, model read
(which includes that parse), the second sequence-metadata parse, page-image
onload, sets and region cuts. The page records player construction, first pose,
frame assembly and draw submission including uploads. Development-only WebGL
wrappers also record `texImage2D` CPU submission time and drain the GL queue
with `finish()` after submission; `glCompletedMs` includes that drain, while
`submitMs` does not. This is GL command completion, not compositor completion.
The actual GL renderer strings are recorded in every raw row.
Nested or overlapping
spans are not additive; multiple page loads are reported as an envelope.
Region cutting is subdivided into page unpremultiplication (including separate
readback, arithmetic and writeback spans), per-region draw submission, and PNG
encode/callback wait. Synchronous child spans are summed; concurrent PNG waits
are an envelope. A missing phase means it had no calls, not a measured zero.
The runner hashes every baseline and candidate source module, its harness and
configuration, and the input fixtures.
A following two-rAF boundary is a paint opportunity, not a display timestamp.
Headless Chromium measures the CPU/submission and software GPU path here;
neither its uploads nor rAF imply hardware GPU or real-device performance.
The queue-drain figure does not isolate hardware execution from driver waits.

The current-head warm tables, region-cut subdivision, and two rejected
candidates are recorded in [the #203 findings](../bench/LOAD_FINDINGS.md).

The #213 opt-in comparison additionally waits for visible `<img>` decoding
inside `firstFrameReadyMs`, after GL queue drain, and records the following
two-rAF paint opportunity separately. This is resource readiness and a paint
opportunity, not proof of display completion. The prior A/A submit clock stays
comparable; it did not separately record visible-image decoding. Per-region
canvas raster spans (`rigid-region-raster`) are inside first-draw submission,
with their call counts retained, so skipping PNG encoding cannot hide that work.
