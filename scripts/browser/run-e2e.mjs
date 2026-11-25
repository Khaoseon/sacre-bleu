// Single entry point for the kept browser suites: npm run test:e2e [-- options]
//   --harness   only suites on the in-memory reserve (no Docker needed)
//   --stack     only suites on the local Supabase stack (npm run db:start first)
//   --engine=chromium|webkit   restrict to one engine
// Every suite is a standalone script; a failure is reported, never skipped silently.
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const harness = (file, engines = ['chromium']) => ({ file, engines, stack: false });
const stack = (file, engines = ['chromium']) => ({ file, engines, stack: true });
const both = ['chromium', 'webkit'];
// WebKit runs where the suite needs neither CDP touch input nor Chrome's fake camera.
// phase5 stays on Chrome: Playwright WebKit cannot intercept its dropped restore response.
const suites = [
  harness('foundations', both),
  harness('finishing', both),
  harness('i18n', both),
  harness('off', both),
  harness('photos', both),
  harness('updates', both),
  harness('navigation'),
  harness('polish'),
  harness('shop-scanner'),
  harness('motion'),
  harness('maison'),
  stack('phase5'),
  stack('two-scanners'),
  // release stays on Chrome: its photo-removal step failed once in five runs on WebKit (to investigate).
  stack('release'),
];

const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith('--engine='))?.split('=')[1];
const selected = suites
  .filter((s) => !args.includes('--harness') || !s.stack)
  .filter((s) => !args.includes('--stack') || s.stack)
  .flatMap((s) => s.engines.filter((e) => !only || e === only).map((engine) => ({ ...s, engine })));

const cli = resolve('node_modules/supabase/dist/supabase.js');
// The PWA update suite builds in cloud mode: use public placeholders so the build never
// embeds the real hosted project. Dev-server suites keep the local .env.local.
const cloudBuildEnv = {
  VITE_SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_ci_fixture',
};

let edge = null;
async function ensurePhotoFunction() {
  const status = spawnSync(process.execPath, [cli, 'status', '-o', 'json'], { encoding: 'utf8' });
  if (status.status !== 0)
    throw Error('Local Supabase stack is not running: start Docker, then npm run db:start.');
  const api = new URL(JSON.parse(status.stdout).API_URL);
  if (!['127.0.0.1', 'localhost'].includes(api.hostname))
    throw Error('Browser suites refuse a non-local Supabase API.');
  const ready = async () => {
    try {
      const response = await fetch(new URL('/functions/v1/product-photo', api), {
        method: 'OPTIONS',
        signal: AbortSignal.timeout(1500),
      });
      return response.ok;
    } catch {
      return false;
    }
  };
  if (await ready()) return;
  edge = spawn(process.execPath, [cli, 'functions', 'serve', 'product-photo', '--no-verify-jwt'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const deadline = Date.now() + 60_000;
  while (!(await ready())) {
    if (Date.now() > deadline || edge.exitCode !== null)
      throw Error('Local product-photo function did not start within 60 s.');
    await new Promise((r) => setTimeout(r, 300));
  }
}
function stopPhotoFunction() {
  if (!edge) return;
  if (process.platform === 'win32')
    spawnSync('taskkill', ['/pid', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  else edge.kill('SIGINT');
  spawnSync('docker', ['rm', '-f', 'supabase_edge_runtime_app_reserve'], { stdio: 'ignore' });
}

function run({ file, engine }) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(process.execPath, [`scripts/browser/${file}.integration.mjs`], {
      env: {
        ...process.env,
        ...(file === 'updates' ? cloudBuildEnv : {}),
        E2E_BROWSER: engine,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('exit', (code) =>
      done({ file, engine, ok: code === 0, seconds: (Date.now() - started) / 1000, output }),
    );
  });
}

const results = [];
try {
  if (selected.some((s) => s.stack)) await ensurePhotoFunction();
  for (const suite of selected) {
    const result = await run(suite);
    results.push(result);
    console.log(
      `${result.ok ? 'PASS' : 'FAIL'} ${result.file} [${result.engine}] ${result.seconds.toFixed(1)} s`,
    );
    if (!result.ok) console.log(result.output.trim().split('\n').slice(-25).join('\n'));
  }
} finally {
  stopPhotoFunction();
}
const failed = results.filter((r) => !r.ok);
const total = results.reduce((sum, r) => sum + r.seconds, 0);
console.log(
  `${results.length - failed.length}/${selected.length} browser suites passed in ${total.toFixed(0)} s.`,
);
process.exit(failed.length || results.length !== selected.length ? 1 : 0);
