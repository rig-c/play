import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { build } from 'vite';
import type { ComposedHarnessWindow, MountOptions } from '../composed-take-harness.js';
import { FIXTURES, model, NAMED_PLANES, SLOTS } from './fixtures.js';

export type Backend = NonNullable<MountOptions['backend']>;
type NamedMountOptions = Extract<MountOptions, { planes: object }>;
export type Mode = NonNullable<MountOptions['camera']>;

const bundledHarnesses = new Map<boolean, Promise<{ html: string; script: string }>>();
function harness(shortDialTravel: boolean) {
  const cached = bundledHarnesses.get(shortDialTravel);
  if (cached) return cached;
  const bundle = (async () => {
    const [html, bundle] = await Promise.all([
      readFile('tests/composed-take-harness.html', 'utf8'),
      build({
        configFile: false, logLevel: 'silent',
        plugins: shortDialTravel ? [{
          name: 'test-dial-travel', enforce: 'pre',
          transform(source, id) {
            if (id !== resolve('src/composed-take.ts')) return;
            const setting = 'TURN_FULL_RANGE_AT_STAGE_EDGE = 1;';
            if (!source.includes(setting)) throw new Error('Missing default dial travel setting');
            return source.replace(setting, 'TURN_FULL_RANGE_AT_STAGE_EDGE = 0.5;');
          },
        }] : [],
        build: { write: false, lib: { entry: resolve('tests/composed-take-harness.ts'), formats: ['es'] } },
      }),
    ]);
    const output = Array.isArray(bundle) ? bundle[0] : bundle;
    if (!('output' in output)) throw new Error('Expected composed harness bundle');
    const entry = output.output.find(item => item.type === 'chunk' && item.isEntry);
    if (entry?.type !== 'chunk') throw new Error('Missing composed harness entry');
    return { html: html.replace('./composed-take-harness.ts', '/composed-probe.js'), script: entry.code };
  })();
  bundledHarnesses.set(shortDialTravel, bundle);
  return bundle;
}

export async function open(page: Page, shortDialTravel = false): Promise<void> {
  const { html, script } = await harness(shortDialTravel);
  await page.unroute('**/composed-probe.html');
  await page.unroute('**/composed-probe.js');
  await page.unroute(`**/${FIXTURES}/**`);
  await page.route('**/composed-probe.html', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.route('**/composed-probe.js', route => route.fulfill({ contentType: 'text/javascript', body: script }));
  await page.route(`**/${FIXTURES}/**`, async route => {
    const filename = new URL(route.request().url()).pathname.slice(FIXTURES.length + 2);
    if (!/^[a-z0-9-]+\/skeleton\.(model\.json|png)$/.test(filename)) return route.fallback();
    return route.fulfill({ path: join(FIXTURES, filename) });
  });
  await page.goto('/composed-probe.html');
  await page.waitForFunction(() => Boolean((window as ComposedHarnessWindow).composedTest), undefined, { polling: 20 });
}

export function mountOptions(backend: Backend, overrides: Partial<MountOptions> = {}): MountOptions {
  return {
    modelUrl: model('overscan'), animation: 'idle', loop: true, slots: SLOTS, backend, ...overrides,
  } as MountOptions;
}

export function mount(page: Page, backend: Backend, overrides: Partial<MountOptions> = {}) {
  return page.evaluate(options => (window as ComposedHarnessWindow).composedTest.mount(options), mountOptions(backend, overrides));
}

export function mountNamed(page: Page, backend: Backend, modelUrl: string, overrides: Partial<Omit<NamedMountOptions, 'loop' | 'sceneReportUrl'>> = {}) {
  const options: NamedMountOptions = {
    modelUrl, animation: 'idle', loop: true, planes: NAMED_PLANES, backend,
    camera: 'parallax', maxDisplacement: { x: 64, y: 0 }, transitionMs: 120, pointerTurn: false,
    ...overrides,
  };
  return page.evaluate(options => (window as ComposedHarnessWindow).composedTest.mount(options), options);
}

export function setCamera(page: Page, mode: Mode) {
  return page.evaluate(mode => (window as ComposedHarnessWindow).composedTest.camera(mode), mode);
}

export function state(page: Page) {
  return page.evaluate(() => (window as ComposedHarnessWindow).composedTest.state());
}

export function point(page: Page, x: number, y: number, event?: 'pointerenter' | 'pointermove', pointerType?: 'mouse' | 'pen' | 'touch') {
  return page.evaluate(args => (window as ComposedHarnessWindow).composedTest.point(...args), [x, y, event, pointerType] as const);
}

export function tick(page: Page, ms: number) {
  return page.evaluate(dt => (window as ComposedHarnessWindow).composedTest.tick(dt), ms);
}

export function reset(page: Page, event: 'pointercancel' | 'pointerleave', pointerType?: 'mouse' | 'pen' | 'touch') {
  return page.evaluate(args => (window as ComposedHarnessWindow).composedTest.reset(...args), [event, pointerType] as const);
}

export function draw(page: Page, ms = 0) {
  return page.evaluate(ms => (window as ComposedHarnessWindow).composedTest.draw(ms), ms);
}

export function backdrop(page: Page) {
  return page.evaluate(slots => (window as ComposedHarnessWindow).composedTest.backdrop(slots), SLOTS.background);
}

export function freeze(page: Page, time: number) {
  return page.evaluate(time => (window as ComposedHarnessWindow).composedTest.freeze(time), time);
}

export function ordinary(page: Page, backend: Backend, url: string) {
  return page.evaluate(([url, backend]) => (window as ComposedHarnessWindow).composedTest.openReference(url, 'idle', backend),
    [url, backend] as const);
}
