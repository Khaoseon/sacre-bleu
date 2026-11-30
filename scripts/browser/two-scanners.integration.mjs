import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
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
const config = readFileSync('supabase/config.toml', 'utf8');
const port = Number(config.match(/\[db\]\s*\nport\s*=\s*(\d+)/)?.[1]);
if (!port) throw new Error('Local DB port unavailable');
const admin = new pg.Client({
  host: '127.0.0.1',
  port,
  database: 'postgres',
  user: 'postgres',
  password: 'postgres',
});
await admin.connect();
const users = [],
  clients = [];
let reserve, server, browser;
const origin = 'http://127.0.0.1:5190';
const codes = ['3017620422003', '3274080005003'];
const names = ['Produit A local', 'Produit B local'];
/** Shows a code to the synthetic camera (null takes it away). */
async function present(page, code) {
  await page.evaluate((value) => {
    window.fixtureBarcode = value;
  }, code);
}
const toast = (page) => page.getByTestId('scan-toast');
async function rpc(client, name, args) {
  const result = await client.rpc(name, args);
  if (result.error) throw new Error(`Local RPC failed: ${name}`);
  return result.data;
}
try {
  for (let index = 0; index < 2; index++) {
    const email = `${randomUUID()}@example.test`,
      password = `FixtureAa1!${randomUUID()}`;
    const created = await authAdmin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error('Local fixture account failed');
    users.push({ id: created.data.user.id, email, password });
    const client = createClient(api.href, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    clients.push(client);
    if ((await client.auth.signInWithPassword({ email, password })).error)
      throw new Error('Local sign-in failed');
  }
  reserve = (
    await rpc(clients[0], 'create_reserve', {
      p_request_id: randomUUID(),
      p_name: 'Deux scanners isolés',
    })
  ).reserve_id;
  await admin.query('select private.add_member($1,$2)', [reserve, users[1].email]);
  const ids = [randomUUID(), randomUUID()];
  for (let index = 0; index < 2; index++) {
    await rpc(clients[0], 'mutate_reserve', {
      p_request_id: randomUUID(),
      p_reserve_id: reserve,
      p_action: 'create_product',
      p_payload: { id: ids[index], name: names[index], barcode: codes[index], initial_quantity: 0 },
    });
    await rpc(clients[0], 'mutate_reserve', {
      p_request_id: randomUUID(),
      p_reserve_id: reserve,
      p_action: 'add_shopping',
      p_payload: { product_id: ids[index], quantity: 5 },
    });
  }
  server = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5190', '--strictPort'],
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
    await new Promise((done) => setTimeout(done, 100));
  }
  browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  });
  const pages = [],
    contexts = [],
    errors = [],
    external = [];
  let offRequests = 0,
    slowRead = false,
    dropMutation = false;
  const mutationKeys = [];
  let replayGate = null;
  for (let index = 0; index < 2; index++) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      permissions: ['camera'],
    });
    contexts.push(context);
    await context.addInitScript(() => {
      window.fixtureBarcode = null;
      window.fixtureReads = 0;
    });
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === '/src/scanner/decoder.ts') {
        await route.fulfill({
          contentType: 'application/javascript',
          body: 'export function createDecoder(){return {read(){window.fixtureReads++;return window.fixtureBarcode},dispose(){}}}',
        });
        return;
      }
      if (url.origin === api.origin && url.pathname === '/functions/v1/product-lookup') {
        offRequests++;
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          headers: {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Headers': 'authorization,apikey,content-type',
            'Retry-After': '6',
          },
          body: JSON.stringify({
            status: 'unavailable',
            reason: 'cooldown',
            budget: { allowed: false, reason: 'cooldown', retryAfterSeconds: 6 },
          }),
        });
        return;
      }
      if (![origin, api.origin].includes(url.origin)) {
        external.push(url.origin);
        await route.abort();
        return;
      }
      if (index === 0 && url.pathname === '/rest/v1/rpc/mutate_reserve') {
        mutationKeys.push(JSON.parse(route.request().postData()).p_request_id);
        if (!dropMutation && replayGate) await replayGate.promise;
      }
      if (dropMutation && index === 0 && url.pathname === '/rest/v1/rpc/mutate_reserve') {
        dropMutation = false;
        await route.fetch(); // Commit really happens locally; only the reply is lost.
        await route.abort('failed');
        return;
      }
      if (slowRead && index === 0 && url.pathname === '/rest/v1/rpc/get_reserve_snapshot') {
        slowRead = false;
        const response = await route.fetch();
        await new Promise((done) => setTimeout(done, 500));
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    pages.push(page);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin);
    await page.locator('input[type=email]').fill(users[index].email);
    await page.locator('input[type=password]').fill(users[index].password);
    await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
    // The app opens on the scanner; the camera starts by itself (permission granted).
    await page.locator('.cam-target, .cam-placeholder button').first().waitFor();
    if (!(await page.locator('.cam-target').count()))
      await page.locator('.cam-placeholder button').click();
    await page.waitForFunction(() => window.fixtureReads > 0);
  }
  await Promise.all(pages.map((page, index) => present(page, codes[index])));
  await Promise.all(
    pages.map((page, index) =>
      toast(page).filter({ hasText: names[index] }).getByText('Ajouté · stock 1').waitFor(),
    ),
  ).catch(async (error) => {
    for (const page of pages)
      console.log(
        await page.locator('.scanner').innerText(),
        await page.evaluate(() => window.fixtureReads),
      );
    throw error;
  });
  assert.equal(offRequests, 0);
  // Force polling and delayed snapshots while the camera presentation stays held.
  slowRead = true;
  await Promise.all(
    pages.map((page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))),
  );
  await new Promise((done) => setTimeout(done, 6000));
  for (let index = 0; index < 2; index++)
    assert.ok(
      await pages[index].evaluate(
        () =>
          !!document
            .querySelector('video')
            .srcObject?.getVideoTracks()
            .some((t) => t.readyState === 'live'),
      ),
    );
  let snapshot = await rpc(clients[0], 'get_reserve_snapshot', { p_reserve_id: reserve });
  for (const product of snapshot.products)
    assert.equal(product.quantity, 1, 'held code counted once');
  // Scans never change manual shopping.
  for (const item of snapshot.shopping) assert.equal(item.quantity, 5);
  // A distinct new presentation on each camera works after the remote revision.
  await Promise.all(pages.map((page, index) => present(page, codes[1 - index])));
  await Promise.all(
    pages.map((page, index) =>
      toast(page)
        .filter({ hasText: names[1 - index] })
        .getByText('Ajouté · stock 2')
        .waitFor(),
    ),
  );
  assert.equal(offRequests, 0);
  snapshot = await rpc(clients[0], 'get_reserve_snapshot', { p_reserve_id: reserve });
  for (const product of snapshot.products) assert.equal(product.quantity, 2);
  for (const item of snapshot.shopping) assert.equal(item.quantity, 5);
  await Promise.all(pages.map((page) => present(page, null)));
  // Unknown code while the shared OFF slot is busy: created nameless in « À compléter »,
  // the camera stays live and the next code is counted.
  await present(pages[0], '7613034626844');
  await toast(pages[0]).getByText('Recherche sur Open Food Facts…').waitFor();
  await present(pages[0], null);
  await toast(pages[0])
    .getByText(/Ajouté à « À compléter » · stock 1/)
    .waitFor({ timeout: 40000 });
  snapshot = await rpc(clients[0], 'get_reserve_snapshot', { p_reserve_id: reserve });
  const unknown = snapshot.products.find((p) => p.barcode === '7613034626844');
  assert.ok(unknown?.incomplete_since, 'unknown code waits in « À compléter »');
  assert.equal(unknown.name, null);
  assert.ok(offRequests >= 1);
  mkdirSync('test-results', { recursive: true });
  await pages[0].screenshot({ path: 'test-results/scanner-unknown-local.png' });
  // The reply is lost after the commit: the intention stays "to check", is replayed
  // automatically with the same key, and the movement is counted once.
  const quantityOf = async (id) =>
    (await rpc(clients[0], 'get_reserve_snapshot', { p_reserve_id: reserve })).products.find(
      (p) => p.id === id,
    ).quantity;
  await new Promise((done) => setTimeout(done, 1200));
  const beforeLost = await quantityOf(ids[1]);
  const firstLost = mutationKeys.length;
  dropMutation = true;
  let release;
  replayGate = { promise: new Promise((done) => (release = done)) };
  await present(pages[0], codes[1]);
  await pages[0].locator('.pill[data-kind=uncertain]:visible').waitFor();
  await toast(pages[0]).getByText('À vérifier · reprise automatique').waitFor();
  // Replays are held here: until one is answered, nothing is shown as done.
  await pages[0].waitForTimeout(4500);
  assert.equal(
    await toast(pages[0])
      .getByText(/Ajouté · stock/)
      .count(),
    0,
  );
  replayGate = null;
  release();
  await toast(pages[0])
    .getByText(`Ajouté · stock ${beforeLost + 1}`)
    .waitFor();
  assert.equal(await quantityOf(ids[1]), beforeLost + 1);
  const replayed = mutationKeys.slice(firstLost);
  assert.ok(replayed.length >= 2, 'lost reply then replay');
  assert.equal(new Set(replayed).size, 1, 'one idempotency key for the lost scan');
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        twoRealAccounts: true,
        independentBrowserContexts: true,
        simulatedCameraDecoder: true,
        localProductIdentityCorrect: true,
        heldBarcodeNoDoubleMovement: true,
        nextLocalScanWorks: true,
        unknownCodeToCompleteAndCameraLive: true,
        lostReceiptThenSameKeyResumeWithoutDoubleMovement: true,
        offKnownRequests: 0,
        unknownMockRequests: offRequests,
        errors,
        externalRequests: external.length,
      },
      null,
      2,
    ),
  );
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
