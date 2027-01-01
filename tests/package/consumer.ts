import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** The two resolution modes a consumer can meet the shipped types through. */
const MODULE_MODES = {
  bundler: 'ESNext',
  nodenext: 'NodeNext',
} as const;
type ModuleMode = keyof typeof MODULE_MODES;

/** Writes `<name>.ts` plus a tsconfig for it in the sandbox and returns the path of the tsconfig. */
export function writeConsumer(sandbox: string, name: string, source: string, mode: ModuleMode): string {
  writeFileSync(resolve(sandbox, `${name}.ts`), source);
  const config = resolve(sandbox, `tsconfig.${name}.${mode}.json`);
  writeFileSync(
    config,
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: MODULE_MODES[mode],
          moduleResolution: mode,
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          strict: true,
          noEmit: true,
          // Deliberately NOT skipped. Measured: with skipLibCheck on, a
          // fully extensionless dist/ typechecks clean under nodenext too —
          // the TS2835s are raised inside the shipped .d.ts, and that is
          // precisely the file skipLibCheck stops reading. Turning it on
          // here would cost ~3× less time and catch nothing.
          skipLibCheck: false,
        },
        files: [`${name}.ts`],
      },
      null,
      2,
    ),
  );
  return config;
}

/**
 * The consumer both typecheck modes compile: every name the `exports` map
 * offers, reached by package name through the shipped `.d.ts`.
 */
export const CONSUMER_SOURCE = [
  "import { CanvasRenderer, discoverTurnDials, DomRenderer, loadModel, normalizedDial, readSetupMesh, revokeRegions, RigPlayer, unpackRegions } from '@rig-c/play';",
  "import type { ModelAssets, PosedFrame, PosedSlot, RigPlayerOptions, SlotIdentity, SlotIdentityReason, SlotIdentitySnapshot } from '@rig-c/play';",
  "import type { BoneAdjust, BoneAdjustContext, PhysicsParameters, PhysicsParameterPatch, PhysicsParameterRead } from '@rig-c/play';",
  "import type { TurnAxis, TurnDial } from '@rig-c/play';",
  "import { ComposedTakeError, mountComposedTake, type CameraMode, type ComposedPlane, type ComposedTakeOptions, type MountedTake } from '@rig-c/play/composed-take';",
  "import { bindSceneCamera, renderSceneCameraFrame, SCENE_CAMERA_REPORT_MAX_BYTES, sceneCameraProjection, type BoundSceneCamera, type SceneCameraClock, type SceneCameraFrame } from '@rig-c/play/composed-take';",
  'export const reportBudget: number = SCENE_CAMERA_REPORT_MAX_BYTES;',
  "const backdrop: ComposedPlane = { role: 'backdrop', slots: ['backdrop'] };",
  "const options: ComposedTakeOptions = { modelUrl: '/take/skeleton.model.json', animation: 'idle', loop: true, planes: { backdrop, figure: { role: 'figure', slots: ['body'] } } };",
  "export async function mountNamed(root: HTMLElement, mode: CameraMode): Promise<MountedTake> { const take = await mountComposedTake(root, { ...options, camera: mode }); const player: RigPlayer = take.player; const refusal: ComposedTakeError | null = take.refusal; void player; void refusal; return take; }",
  "export const mountOneShot = (root: HTMLElement) => mountComposedTake(root, { ...options, sceneReportUrl: '/take/scene.json', loop: false });",
  "export const mountFixedHold = (root: HTMLElement) => mountComposedTake(root, { ...options, camera: 'fixed', sceneReportUrl: '/take/scene.json', hoverHold: true });",
  'export function drawAuthored(renderer: CanvasRenderer, pose: PosedFrame, report: unknown, assets: ModelAssets, sha256: string): SceneCameraFrame | null {',
  '  const bound: BoundSceneCamera | null = bindSceneCamera(report, { sha256, stage: assets.stage, animations: assets.animations });',
  "  const clock: SceneCameraClock = { endpoint: 'terminal' };",
  '  const sample = bound?.sample(options.animation, clock) ?? null;',
  '  if (sample) {',
  '    renderSceneCameraFrame(renderer, pose, sample, { width: 128, height: 128 });',
  '    const projection = sceneCameraProjection(sample);',
  '    projection.outputToWorld(projection.worldToOutput({ x: 0, y: 0 }));',
  '  }',
  '  return sample;',
  '}',
  "const slots = { background: ['backdrop'], figure: ['body'] };",
  "const legacy = { modelUrl: '/take/skeleton.model.json', animation: 'idle', loop: true as const, slots };",
  '// @ts-expect-error the published mount requires named planes',
  'export const mountLegacy = (root: HTMLElement) => mountComposedTake(root, legacy);',
  '// @ts-expect-error legacy slots are absent from the public options',
  'export const legacyOptions: ComposedTakeOptions = legacy;',
  '// @ts-expect-error named plane options do not accept a legacy slot partition',
  'export const mountMixed = (root: HTMLElement) => mountComposedTake(root, { ...options, slots });',
  'export function turn(model: unknown, assets: ModelAssets, input: Partial<Record<TurnAxis, number>>): BoneAdjust { const dials: TurnDial[] = discoverTurnDials(model, assets.animations); return bones => { for (const dial of dials) bones.bone(dial.bone)[dial.channel] = normalizedDial(input[dial.axis] ?? 0, dial); }; }',
  "export const unaryAdjust: BoneAdjust = bones => { bones.bone('root').rotation = 3; };",
  "export const contextualAdjust: BoneAdjust = (bones, ctx: BoneAdjustContext) => { const time: number | null = ctx.trackTime; const animation: string | null = ctx.animation; const global: number = ctx.globalTime; bones.bone('root').rotation = time ?? global; void animation; };",
  "export function physics(p: RigPlayer): PhysicsParameterRead { const patch: PhysicsParameterPatch = { strength: 2, damping: 0.4, inertia: 1, wind: 0, gravity: 3, mix: 0.5 }; p.setPhysicsParameters('cloth', patch); const read: PhysicsParameterRead = p.readPhysicsParameters('cloth'); const effective: PhysicsParameters | null = read.effective; p.clearPhysicsParameters('cloth'); void effective; return read; }",
  '// @ts-expect-error public parameter fields are readonly',
  'export function readonlyParameters(p: PhysicsParameters): void { p.damping = 1; }',
  '// @ts-expect-error public context fields are readonly',
  'export function readonlyContext(c: BoneAdjustContext): void { c.trackTime = 1; }',
  'export const surface = [CanvasRenderer, DomRenderer, RigPlayer, loadModel, unpackRegions, revokeRegions];',
  "import type { SetupMesh, SetupMeshTarget } from '@rig-c/play';",
  'export function setup(assets: ModelAssets, target: SetupMeshTarget): SetupMesh { const m = readSetupMesh(assets, target); const xy: number[] = m.vertices; const triangles: number[] = m.triangles; const hull: number | null = m.hull; return { ...m, vertices: xy, triangles, hull }; }',
  "export const targets: SetupMeshTarget[] = [{ slot: 's', attachment: 'm' }, { slot: 's', attachment: 'm', skin: null }, { slot: 's', attachment: 'm', skin: 'all' }];",
  'export function drawCanvas(renderer: CanvasRenderer, frame: PosedFrame): number { renderer.render(frame); return renderer.drawCalls; }',
  'export function draw(renderer: DomRenderer, frame: PosedFrame): PosedSlot[] { renderer.render(frame); return frame.order; }',
  'export function play(root: HTMLElement, assets: ModelAssets, options: RigPlayerOptions): RigPlayer { const p = new RigPlayer(root, assets, options); p.play(assets.animations[0].name, { loop: true }); return p; }',
  'export function inspectSlots(player: RigPlayer): { snap: SlotIdentitySnapshot; first: SlotIdentity | undefined; reason: SlotIdentityReason | null | undefined } { const snap = player.slotIdentity(); return { snap, first: snap.slots[0], reason: snap.slots[0]?.reason }; }',
  '',
].join('\n');
