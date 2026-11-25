// Browser engine for a suite: Chrome by default, Playwright WebKit with E2E_BROWSER=webkit.
// WebKit here is the desktop engine build: neither iOS nor a real camera.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(
  process.env.PLAYWRIGHT_PACKAGE ? resolve(process.env.PLAYWRIGHT_PACKAGE) : import.meta.url,
);
const { chromium, webkit } = require('playwright');
export const engine = process.env.E2E_BROWSER === 'webkit' ? 'webkit' : 'chromium';
/** Chrome options such as `args` are ignored under WebKit. */
export function launch(options = {}) {
  if (engine === 'webkit') return webkit.launch({ headless: true });
  return chromium.launch({ headless: true, channel: 'chrome', ...options });
}
