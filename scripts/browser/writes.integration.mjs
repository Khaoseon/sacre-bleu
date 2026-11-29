// Phase 2 acceptance on the LOCAL stack: fluid writes on two real accounts ("two phones").
// Every RPC goes through Playwright routes that can add latency, hold a request or its
// reply, drop a reply after the commit, and count body bytes. Synthetic data only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
const require = createRequire(
  process.env.PLAYWRIGHT_PACKAGE ? resolve(process.env.PLAYWRIGHT_PACKAGE) : import.meta.url,
);
const { chromium } = require('playwright');
const statusRun = spawnSync(
  process.execPath,
  ['node_modules/supabase/dist/supabase.js', 'status', '-o', 'json'],
  { encoding: 'utf8' },
);
if (statusRun.status !== 0) throw new Error('Local Supabase unavailable; raw output suppressed');
const status = JSON.parse(statusRun.stdout);
const api = new URL(status.API_URL);
if (!['127.0.0.1', 'localhost'].includes(api.hostname)) throw new Error('Local-only fixtures');
const key = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const authAdmin = createClient(api.href, status.SECRET_KEY ?? status.SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const port = Number(
  readFileSync('supabase/config.toml', 'utf8').match(/\[db\]\s*\nport\s*=\s*(\d+)/)?.[1],
);
if (!port) throw new Error('Local DB port unavailable');
const admin = new pg.Client({
  host: '127.0.0.1',
  port,
  database: 'postgres',
  user: 'postgres',
  password: 'postgres',
});
await admin.connect();
const origin = 'http://127.0.0.1:5191';
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const users = [];
const clients = [];
let reserve, server, browser;
const results = {};

/** One simulated phone: its page, its network controls and its measurements. */
function phone(index) {
  return {
    index,
    latency: 0,
    /** Holds requests before they reach the server. */
    requestGate: null,
    /** Lets the request commit, then holds its reply. */
    replyGate: null,
    /** Lets the next mutation commit, then drops its reply. */
    dropNextReply: false,
    /** Gate armed for the requests that follow a dropped reply (automatic replays). */
    gateAfterDrop: null,
    mutations: [],
    rpc: { calls: {}, requestBytes: 0, responseBytes: 0, headerBytes: 0 },
    page: null,
  };
}
const phones = [phone(0), phone(1)];
const gate = () => {
  let release;
  const promise = new Promise((done) => (release = done));
  return { promise, release };
};

async function quantity(id) {
  return (await admin.query('select quantity from public.product_stock where product_id=$1', [id]))
    .rows[0].quantity;
}
/** The app opens on the scanner: the stock is one tab away. */
async function openStock(page) {
  await page
    .getByRole('navigation', { name: 'Navigation principale' })
    .getByRole('button', { name: /^Stock/ })
    .click();
}
/** Nothing about sync while all is well: no status pill at all. */
const calm = (page) => page.waitForFunction(() => !document.querySelector('.pill'));
function row(page, name) {
  return page
    .locator('.stock-row')
    .filter({ has: page.getByRole('button', { name: `Fiche de ${name}`, exact: true }) });
}
const confirmedValue = (page, name) =>
  row(page, name).locator('.quantity-value > span').first().innerText();
async function settledValue(page, name, expected, timeout = 15000) {
  const target = row(page, name);
  await target.locator('.quantity[aria-busy]').waitFor({ state: 'detached', timeout });
  await page.waitForFunction(
    ([label, value]) => {
      const button = [...document.querySelectorAll('.stock-row .stock-open')].find(
        (b) => b.getAttribute('aria-label') === `Fiche de ${label}`,
      );
      const span = button?.closest('.stock-row')?.querySelector('.quantity-value > span');
      return span?.textContent === String(value);
    },
    [name, expected],
    { timeout },
  );
}
const pendingKeys = (page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith('app-reserve.pending.v2:'))
      .map((k) => JSON.parse(localStorage.getItem(k))),
  );

try {
  for (let index = 0; index < 2; index++) {
    const email = `${randomUUID()}@example.test`;
    const password = `FixtureAa1!${randomUUID()}`;
    const created = await authAdmin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error('Local fixture account failed');
    users.push({ id: created.data.user.id, email, password });
    const client = createClient(api.href, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    if ((await client.auth.signInWithPassword({ email, password })).error)
      throw new Error('Local sign-in failed');
    clients.push(client);
  }
  const call = async (client, name, args) => {
    const result = await client.rpc(name, args);
    if (result.error) throw Object.assign(new Error(result.error.message), result.error);
    return result.data;
  };
  reserve = (
    await call(clients[0], 'create_reserve', { p_request_id: randomUUID(), p_name: 'Écritures' })
  ).reserve_id;
  await admin.query('select private.add_member($1,$2)', [reserve, users[1].email]);
  const pates = randomUUID();
  const riz = randomUUID();
  for (const [id, name] of [
    [pates, 'Pâtes essai'],
    [riz, 'Riz essai'],
  ])
    await call(clients[0], 'mutate_reserve', {
      p_request_id: randomUUID(),
      p_reserve_id: reserve,
      p_action: 'create_product',
      p_payload: { id, name, initial_quantity: 2 },
    });

  server = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5191', '--strictPort'],
    {
      env: { ...process.env, VITE_SUPABASE_URL: api.origin, VITE_SUPABASE_PUBLISHABLE_KEY: key },
      stdio: 'pipe',
      windowsHide: true,
    },
  );
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await fetch(origin)).ok) break;
    } catch {}
    if (attempt > 50 || server.exitCode !== null) throw new Error('Local Vite did not start');
    await wait(100);
  }
  browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  const errors = [];
  const external = [];
  for (const p of phones) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (![origin, api.origin].includes(url.origin)) {
        external.push(url.origin);
        return route.abort();
      }
      if (url.origin !== api.origin || !url.pathname.startsWith('/rest/v1/rpc/'))
        return route.continue();
      const name = url.pathname.split('/').pop();
      const body = request.postData() ?? '';
      p.rpc.calls[name] = (p.rpc.calls[name] ?? 0) + 1;
      p.rpc.requestBytes += Buffer.byteLength(body);
      const headerSize = (headers) =>
        Object.entries(headers).reduce((sum, [k, v]) => sum + k.length + String(v).length + 4, 0);
      p.rpc.headerBytes += headerSize(await request.allHeaders());
      if (p.latency) await wait(p.latency);
      const mutation = name === 'mutate_reserve' ? JSON.parse(body) : null;
      if (mutation) {
        p.mutations.push({
          id: mutation.p_request_id,
          payload: mutation.p_payload,
          at: Date.now(),
        });
        if (p.requestGate) await p.requestGate.promise;
      }
      if (mutation && p.dropNextReply) {
        p.dropNextReply = false;
        await route.fetch(); // The commit really happens; only the reply is lost.
        if (p.gateAfterDrop) [p.requestGate, p.gateAfterDrop] = [p.gateAfterDrop, null];
        return route.abort('failed');
      }
      const response = await route.fetch();
      const bytes = await response.body();
      p.rpc.responseBytes += bytes.length;
      p.rpc.headerBytes += headerSize(response.headers());
      if (mutation) {
        p.mutations.at(-1).answeredAt = Date.now();
        if (p.replyGate) await p.replyGate.promise;
      }
      return route.fulfill({ response, body: bytes });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(error.message));
    p.page = page;
    await page.goto(origin);
    await page.locator('input[type=email]').fill(users[p.index].email);
    await page.locator('input[type=password]').fill(users[p.index].password);
    await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
    await page.locator('.scanner').waitFor();
    await openStock(page);
    await row(page, 'Pâtes essai').waitFor();
    await calm(page);
  }
  const [a, b] = phones;
  const A = a.page;
  const B = b.page;

  // 1. 250 ms on every RPC, 6 taps on + within one second: +6 in the database.
  a.latency = 250;
  const before = await quantity(pates);
  const plus = row(A, 'Pâtes essai').getByRole('button', { name: 'Ajouter un Pâtes essai' });
  const firstMutation = a.mutations.length;
  const started = Date.now();
  for (let tap = 0; tap < 6; tap++) {
    await plus.click();
    if (tap < 5) await wait(150);
  }
  const tapsMs = Date.now() - started;
  assert.ok(tapsMs < 1000, `6 taps took ${tapsMs} ms`);
  // While waiting: the confirmed value, with the pending delta beside it.
  assert.equal(await confirmedValue(A, 'Pâtes essai'), String(before));
  assert.match(await row(A, 'Pâtes essai').locator('.quantity-state').innerText(), /^\+[1-6]$/);
  await settledValue(A, 'Pâtes essai', before + 6);
  assert.equal(await quantity(pates), before + 6);
  results.rapidTaps = {
    latencyMs: 250,
    taps: 6,
    tapsWithinMs: tapsMs,
    before,
    after: await quantity(pates),
    mutateRequests: a.mutations.length - firstMutation,
  };

  // 2. The request commits, its reply is held: nothing is shown as done before the receipt.
  a.latency = 0;
  const rizBefore = await quantity(riz);
  const reply = gate();
  a.replyGate = reply;
  const held = a.mutations.length;
  await row(A, 'Riz essai').getByRole('button', { name: 'Ajouter un Riz essai' }).click();
  for (let i = 0; i < 100 && !a.mutations[held]?.answeredAt; i++) await wait(50);
  assert.ok(a.mutations[held]?.answeredAt, 'the server answered');
  assert.equal(await quantity(riz), rizBefore + 1, 'committed on the server');
  // Well inside the 2 s after which a waiting write shows the pill (StatusPill): the batch
  // window (400 ms) plus the server time already count towards it.
  await wait(800);
  const during = {
    confirmed: await confirmedValue(A, 'Riz essai'),
    chip: await row(A, 'Riz essai').locator('.quantity-state').innerText(),
    pending: await row(A, 'Riz essai').locator('.quantity').getAttribute('data-pending'),
    pill: await A.locator('.pill').count(),
    toast: await A.locator('.toast').count(),
  };
  assert.deepEqual(during, {
    confirmed: String(rizBefore),
    chip: '+1',
    pending: 'waiting',
    pill: 0,
    toast: 0,
  });
  // A write waiting more than 2 s shows « 1 en attente », never a success.
  await A.locator('.pill[data-kind=pending]:visible').getByText('1 en attente').waitFor();
  during.pillAfter2s = '1 en attente';
  a.replyGate = null;
  reply.release();
  await settledValue(A, 'Riz essai', rizBefore + 1);
  await calm(A);
  results.noSuccessBeforeReceipt = { heldReplyMs: 1500, during };

  // 3. A batch refused by the server (stock_insufficient): shown as refused, back to confirmed.
  const rizNow = await quantity(riz);
  const requests = gate();
  a.requestGate = requests;
  const refusedAt = a.mutations.length;
  const minus = row(A, 'Riz essai').getByRole('button', { name: 'Retirer un Riz essai' });
  for (let tap = 0; tap < rizNow; tap++) await minus.click();
  for (let i = 0; i < 100 && a.mutations.length === refusedAt; i++) await wait(50);
  // Meanwhile the other phone takes two packages.
  await call(clients[1], 'mutate_reserve', {
    p_request_id: randomUUID(),
    p_reserve_id: reserve,
    p_action: 'stock_batch',
    p_payload: { deltas: [{ product_id: riz, delta: -2 }] },
  });
  a.requestGate = null;
  requests.release();
  await row(A, 'Riz essai').locator('.quantity[data-refused]').waitFor();
  const refusal = {
    sent: a.mutations[refusedAt].payload,
    chip: await row(A, 'Riz essai').locator('.quantity-state').innerText(),
    toast: await A.locator('.toast.error').innerText(),
    shown: await confirmedValue(A, 'Riz essai'),
    database: await quantity(riz),
  };
  assert.deepEqual(refusal.sent, { deltas: [{ product_id: riz, delta: -rizNow }] });
  assert.equal(refusal.chip, 'Refusé');
  assert.match(refusal.toast, /Stock insuffisant pour ce retrait\./);
  assert.equal(refusal.database, rizNow - 2);
  assert.equal(refusal.shown, String(refusal.database));
  results.refusedBatch = refusal;
  await A.getByRole('button', { name: 'Fermer le message' }).click();

  // 4. An uncertain intention survives a reload and is not applied twice.
  const pastaBefore = await quantity(pates);
  const lost = a.mutations.length;
  a.dropNextReply = true;
  const replays = gate();
  a.gateAfterDrop = replays; // Automatic replays wait: the reload must find the intention.
  await plus.click();
  await plus.click();
  await A.locator('.pill[data-kind=uncertain]:visible').waitFor();
  const journal = await pendingKeys(A);
  assert.equal(journal.length, 1);
  assert.equal(journal[0].sent, true);
  assert.equal(journal[0].steps[0].id, a.mutations[lost].id);
  assert.equal(await quantity(pates), pastaBefore + 2, 'committed before the reply was lost');
  await A.reload();
  await openStock(A);
  await row(A, 'Pâtes essai').waitFor();
  await row(A, 'Pâtes essai').locator('.quantity[data-pending=uncertain]').waitFor();
  assert.equal(await row(A, 'Pâtes essai').locator('.quantity-state').innerText(), '+2');
  a.requestGate = null;
  replays.release();
  await settledValue(A, 'Pâtes essai', pastaBefore + 2);
  const keys = a.mutations.slice(lost).map((m) => m.id);
  assert.ok(keys.length >= 2);
  assert.equal(new Set(keys).size, 1, 'replayed with the same key only');
  assert.equal(await quantity(pates), pastaBefore + 2);
  assert.deepEqual(await pendingKeys(A), []);
  results.uncertainReload = {
    before: pastaBefore,
    after: await quantity(pates),
    attemptsWithSameKey: keys.length,
    journalAfter: 0,
  };

  // 5. At rest, polling costs less than 1 kB per 30 s (RPC bodies, as measured in the audit).
  await wait(1000);
  const rest = { ...a.rpc, calls: { ...a.rpc.calls } };
  await wait(30000);
  const idle = {
    calls: Object.fromEntries(
      Object.entries(a.rpc.calls).map(([name, count]) => [name, count - (rest.calls[name] ?? 0)]),
    ),
    requestBodyBytes: a.rpc.requestBytes - rest.requestBytes,
    responseBodyBytes: a.rpc.responseBytes - rest.responseBytes,
  };
  idle.totalBodyBytes = idle.requestBodyBytes + idle.responseBodyBytes;
  // For information: uncompressed HTTP/1.1 headers on the local stack (the JWT dominates);
  // HTTP/2 header compression on the hosted project reduces repeated headers to a few bytes.
  idle.localHeaderBytes = a.rpc.headerBytes - rest.headerBytes;
  assert.equal(idle.calls.get_reserve_snapshot ?? 0, 0);
  assert.ok(idle.totalBodyBytes < 1024, `${idle.totalBodyBytes} bytes in 30 s`);
  results.idlePolling30s = idle;

  // 6. A change made on one phone appears on the other in less than 6 s (250 ms per RPC).
  a.latency = 250;
  b.latency = 250;
  const samples = [];
  for (let sample = 0; sample < 4; sample++) {
    const value = await quantity(pates);
    const at = b.mutations.length;
    await row(B, 'Pâtes essai').getByRole('button', { name: 'Ajouter un Pâtes essai' }).click();
    await settledValue(B, 'Pâtes essai', value + 1);
    const committed = b.mutations[at].answeredAt;
    await A.waitForFunction(
      (expected) =>
        [...document.querySelectorAll('.stock-row')]
          .find((r) => r.textContent.includes('Pâtes essai'))
          ?.querySelector('.quantity-value > span')?.textContent === String(expected),
      value + 1,
      { timeout: 10000, polling: 50 },
    );
    samples.push(Date.now() - committed);
    await wait(700 + sample * 1100); // Different phases of the 4 s polling period.
  }
  assert.ok(Math.max(...samples) < 6000, `propagation ${samples.join(', ')} ms`);
  results.propagationMs = {
    latencyMs: 250,
    samples,
    max: Math.max(...samples),
    pollIntervalMs: 4000,
  };

  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  server?.kill();
  await Promise.all(clients.map((client) => client.auth.signOut()));
  if (reserve) await admin.query('delete from public.reserves where id=$1', [reserve]);
  if (users.length) {
    const ids = users.map((user) => user.id);
    await admin.query('delete from private.requests where actor_id=any($1::uuid[])', [ids]);
    await admin.query('delete from auth.users where id=any($1::uuid[])', [ids]);
  }
  await admin.end();
}
