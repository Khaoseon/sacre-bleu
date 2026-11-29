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
// WebKit runs where the suite needs no CDP touch input; its camera is a stub track
// (camera-fixture.mjs) because Playwright's Windows WebKit has no MediaStream.
// phase5 stays on Chrome: Playwright WebKit cannot intercept its dropped restore response.
const suites = [
  // Phase 4 acceptance: Courses, « Ranger les courses », Stock and the product sheet.
  harness('courses', both),
  // Phase 3b acceptance: the continuous scanning session and the visual system.
  harness('scanner', both),
  harness('visual', both),
  harness('foundations', both),
  harness('finishing', both),
  harness('i18n', both),
  harness('off', both),
  harness('photos', both),
  harness('updates', both),
  harness('polish'),
  harness('shop-scanner'),
  stack('phase5'),
  stack('two-scanners'),
  // Phase 2 acceptance: latency, held replies, refusals, reload, polling cost, propagation.
  stack('writes'),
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

function ensureLocalStack() {
  const status = spawnSync(process.execPath, [cli, 'status', '-o', 'json'], { encoding: 'utf8' });
  if (status.status !== 0)
    throw Error('Local Supabase stack is not running: start Docker, then npm run db:start.');
  const api = new URL(JSON.parse(status.stdout).API_URL);
  if (!['127.0.0.1', 'localhost'].includes(api.hostname))
    throw Error('Browser suites refuse a non-local Supabase API.');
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
if (selected.some((s) => s.stack)) ensureLocalStack();
for (const suite of selected) {
  const result = await run(suite);
  results.push(result);
  console.log(
    `${result.ok ? 'PASS' : 'FAIL'} ${result.file} [${result.engine}] ${result.seconds.toFixed(1)} s`,
  );
  if (!result.ok) console.log(result.output.trim().split('\n').slice(-25).join('\n'));
}
const failed = results.filter((r) => !r.ok);
const total = results.reduce((sum, r) => sum + r.seconds, 0);
console.log(
  `${results.length - failed.length}/${selected.length} browser suites passed in ${total.toFixed(0)} s.`,
);
process.exit(failed.length || results.length !== selected.length ? 1 : 0);
