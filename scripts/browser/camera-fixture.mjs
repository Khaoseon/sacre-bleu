// Synthetic camera for the browser suites: a decoder reading window.fixtureBarcode, and
// on WebKit (Playwright's Windows build has no MediaStream) a stub track and video element.
// Neither is iOS nor a real lens: the real phones are covered by docs/refonte/RECETTE.md.
import { engine } from './engine.mjs';

export const cameraLaunchArgs = [
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
];
export const cameraContextOptions = engine === 'chromium' ? { permissions: ['camera'] } : {};

export async function installCamera(context, origin) {
  await context.addInitScript(() => {
    window.fixtureBarcode = null;
    window.textFocus = [];
    document.addEventListener(
      'focusin',
      (event) => {
        const el = event.target;
        if (el instanceof HTMLInputElement && !['checkbox', 'radio', 'file'].includes(el.type))
          window.textFocus.push(el.outerHTML.slice(0, 80));
        if (el instanceof HTMLTextAreaElement) window.textFocus.push('textarea');
      },
      true,
    );
    if (navigator.userAgent.includes('Chrome')) return;
    const track = () => {
      const t = {
        kind: 'video',
        label: 'Fixture camera',
        readyState: 'live',
        getSettings: () => ({ width: 1280, height: 720 }),
        getCapabilities: () => ({}),
        applyConstraints: async () => {},
        addEventListener() {},
        removeEventListener() {},
        stop() {
          t.readyState = 'ended';
        },
      };
      return t;
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const tracks = [track()];
          return { getTracks: () => tracks, getVideoTracks: () => tracks };
        },
        enumerateDevices: async () => [],
      },
    });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    const sources = new WeakMap();
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      configurable: true,
      get() {
        return sources.get(this) ?? null;
      },
      set(value) {
        sources.set(this, value);
      },
    });
    HTMLMediaElement.prototype.play = function () {
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () {};
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      configurable: true,
      get() {
        return sources.get(this) ? 4 : 0;
      },
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
      configurable: true,
      get: () => 1280,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
      configurable: true,
      get: () => 720,
    });
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: async () => ({ state: 'granted' }) },
    });
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    // Open Food Facts images of the fixture products: local copies, never the network.
    if (url.hostname === 'images.openfoodfacts.org')
      return route.fulfill({ path: 'scripts/browser/fixtures/5449000000996.jpg' });
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/src/scanner/decoder.ts')
      return route.fulfill({
        contentType: 'application/javascript',
        body: 'export function createDecoder(){return {read(){window.fixtureReads=(window.fixtureReads||0)+1;return window.fixtureBarcode},dispose(){}}}',
      });
    return route.continue();
  });
}

/** Starts Vite on a port and resolves once it answers. */
export async function startVite(spawn, resolve, port) {
  const server = spawn(
    process.execPath,
    [
      resolve('node_modules/vite/bin/vite.js'),
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort',
    ],
    { stdio: 'pipe', windowsHide: true },
  );
  const origin = `http://127.0.0.1:${port}`;
  for (let n = 0; ; n++) {
    try {
      if ((await fetch(origin)).ok) break;
    } catch {}
    if (n > 80 || server.exitCode !== null) throw Error('Local server failed');
    await new Promise((r) => setTimeout(r, 100));
  }
  return { server, origin };
}
