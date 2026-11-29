// Disposable local accounts, real Root/store/RPC/photo processor. No hosted requests.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { launch } from './engine.mjs';
import jpeg from 'jpeg-js';
import pg from 'pg';

const statusRun = spawnSync(
  process.execPath,
  ['node_modules/supabase/dist/supabase.js', 'status', '-o', 'json'],
  { encoding: 'utf8', windowsHide: true },
);
if (statusRun.status !== 0) throw Error('Local Supabase unavailable; diagnostics suppressed');
const status = JSON.parse(statusRun.stdout);
const api = new URL(status.API_URL);
if (api.hostname !== '127.0.0.1') throw Error('Local-only fixtures');
const key = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const authAdmin = createClient(api.href, status.SECRET_KEY ?? status.SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const port = Number(
  readFileSync('supabase/config.toml', 'utf8').match(/\[db\]\s*\nport\s*=\s*(\d+)/)?.[1],
);
assert(port);
const admin = new pg.Client({
  host: '127.0.0.1',
  port,
  database: 'postgres',
  user: 'postgres',
  password: 'postgres',
});
await admin.connect();
// The processor's documented local allowed origin, with a strict port to avoid reusing another app.
const origin = 'http://127.0.0.1:5173';
const users = [],
  clients = [],
  errors = [],
  external = [];
let reserve, server, browser;
const photo = jpeg.encode(
  { width: 32, height: 24, data: new Uint8Array(32 * 24 * 4).fill(200) },
  80,
).data;
async function rpc(client, name, args) {
  const result = await client.rpc(name, args);
  if (result.error) throw Error(`Local RPC failed: ${name}`);
  return result.data;
}
const snapshot = () => rpc(clients[0], 'get_reserve_snapshot', { p_reserve_id: reserve });
try {
  for (let index = 0; index < 2; index++) {
    const email = `${randomUUID()}@example.test`,
      password = `FixtureAa1!${randomUUID()}`;
    const result = await authAdmin.auth.admin.createUser({ email, password, email_confirm: true });
    assert(!result.error && result.data.user);
    users.push({ id: result.data.user.id, email, password });
    const client = createClient(api.href, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    clients.push(client);
    assert(!(await client.auth.signInWithPassword({ email, password })).error);
  }
  reserve = (
    await rpc(clients[0], 'create_reserve', {
      p_request_id: randomUUID(),
      p_name: 'Release QA fictive',
    })
  ).reserve_id;
  await admin.query('select private.add_member($1,$2)', [reserve, users[1].email]);
  server = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
    {
      env: { ...process.env, VITE_SUPABASE_URL: api.origin, VITE_SUPABASE_PUBLISHABLE_KEY: key },
      stdio: 'pipe',
      windowsHide: true,
    },
  );
  for (let attempt = 0; ; attempt++) {
    if (server.exitCode !== null) throw Error('Strict local QA server unavailable');
    try {
      if ((await fetch(origin)).ok) break;
    } catch {}
    assert(attempt < 70, 'Local server starts');
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await launch();
  const contexts = [],
    pages = [];
  for (const user of users) {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    contexts.push(context);
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if ([origin, api.origin].includes(url.origin)) return route.continue();
      external.push(url.origin);
      return route.abort();
    });
    const page = await context.newPage();
    pages.push(page);
    page.setDefaultTimeout(12000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(origin);
    await page.locator('input[type=email]').fill(user.email);
    await page.locator('input[type=password]').fill(user.password);
    await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
    // The app opens on the scanner: both phones look at the stock here.
    await page
      .locator('.tabbar')
      .getByRole('button', { name: /^Stock/ })
      .click();
    await page.getByRole('heading', { name: 'Stock', exact: true }).waitFor();
  }
  const [page, member] = pages;
  const stock = page.locator('.screen-stock');
  const dialog = page.locator('dialog[open]');
  const nav = page.locator('.tabbar');
  // A search without result creates the product (the « + Ajouter » button is gone).
  await stock.getByRole('textbox', { name: 'Rechercher un produit' }).fill('Riz QA');
  await stock.getByRole('button', { name: 'Ajouter « Riz QA » au stock' }).click();
  // Phase 4: a creation sheet (name, category, stock, threshold), then the single product
  // sheet, where the light photo is taken and saved at once.
  await dialog.getByRole('heading', { name: 'Nouveau produit' }).waitFor();
  await dialog.getByRole('button', { name: 'Ajouter un Riz QA', exact: true }).click();
  assert.equal((await snapshot()).products.length, 0, 'The sheet writes nothing before Create');
  await dialog.getByRole('button', { name: 'Créer le produit', exact: true }).click();
  await dialog.getByRole('heading', { name: 'Riz QA', exact: true }).waitFor();
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo });
  await dialog.getByRole('button', { name: 'Retirer la photo', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await stock.getByRole('textbox', { name: 'Rechercher un produit' }).fill('');
  await stock.locator('.stock-row img[src^="blob:"]').waitFor();
  let data = await snapshot();
  const id = data.products[0].id;
  assert(data.products[0].photo_path);
  const path = data.products[0].photo_path;
  await member.locator('.stock-row img[src^="blob:"]').waitFor();
  // Photo references must not prevent the *inventory* offline cache from advancing.
  assert.equal(
    await page
      .getByText('La copie hors ligne n’a pas pu être conservée sur cet appareil.', { exact: true })
      .count(),
    0,
  );
  await stock.getByRole('button', { name: 'Fiche de Riz QA' }).click();
  await dialog.getByRole('button', { name: 'Ajouter un Riz QA', exact: true }).click();
  await dialog.locator('.quantity-value > span').filter({ hasText: '3' }).waitFor();
  await dialog.getByRole('button', { name: 'Ajouter à la liste', exact: true }).click();
  await dialog.getByRole('button', { name: /Un de plus dans la liste/ }).waitFor();
  await dialog.getByRole('textbox', { name: 'Nom', exact: true }).fill('Riz QA modifié');
  await dialog.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await dialog.getByRole('heading', { name: 'Riz QA modifié', exact: true }).waitFor();
  await dialog
    .getByRole('button', { name: 'Enregistrer', exact: true })
    .waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  data = await snapshot();
  assert.equal(data.products[0].photo_path, path, 'Metadata preserves photo');
  assert.equal(data.products[0].quantity, 3);
  assert.equal(data.shopping[0].product_id, id);
  await nav.getByRole('button', { name: /^Courses/ }).click();
  await page.getByRole('button', { name: /^Quantité de Riz QA modifié/ }).click();
  await page
    .getByRole('button', { name: 'Un Riz QA modifié de plus à acheter', exact: true })
    .click();
  await page.locator('.line-qty').filter({ hasText: '×2' }).waitFor();
  await nav.getByRole('button', { name: /^Stock/ }).click();
  // Small representative set, no screenshot matrix. Check clipping inside panes as well as the document.
  for (const width of [320, 430, 900]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 932 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert(await stock.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    for (const button of await stock.locator('.quantity-button').all()) {
      assert(
        await button.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return r.width >= 44 && r.height >= 44;
        }),
      );
    }
  }
  await rpc(clients[0], 'mutate_reserve', {
    p_request_id: randomUUID(),
    p_reserve_id: reserve,
    p_action: 'stock',
    p_payload: { product_id: id, delta: 9996 },
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await stock.locator('.quantity > .quantity-value').filter({ hasText: '9' }).waitFor();
  const cached = await page.evaluate(() => {
    const entry = Object.keys(localStorage).find(
      (k) => k.startsWith('app-reserve.private.v1:') && !k.endsWith(':owner'),
    );
    return entry ? JSON.parse(localStorage.getItem(entry)) : null;
  });
  assert.equal(
    cached?.snapshot.products[0].quantity,
    9999,
    'Photographed stock stays current on disk',
  );
  assert.equal(cached.snapshot.products[0].photo_path, path);
  assert(!JSON.stringify(cached).includes('data:image'), 'No image bytes in offline snapshot');
  await page.reload();
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await stock.locator('.stock-row img[src^="blob:"]').waitFor();
  await contexts[0].setOffline(true);
  await page.locator('.pill[data-kind=offline]:visible').waitFor();
  await stock.locator('img[src^="blob:"]').waitFor({ state: 'detached' });
  assert(
    await stock
      .getByRole('button', { name: 'Retirer un Riz QA modifié', exact: true })
      .isDisabled(),
  );
  await contexts[0].setOffline(false);
  await page.waitForFunction(() => !document.querySelector('.pill'));
  await stock.locator('.stock-row img[src^="blob:"]').waitFor();
  await page.locator('.toast.error').waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  assert(
    await stock
      .locator('.quantity > .quantity-value')
      .evaluate((e) => e.scrollWidth <= e.clientWidth),
    'Enlarged quantity text must not overlap the buttons',
  );
  assert(await stock.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), 'Large text pane fits');
  const clipped = await stock.locator('.quantity-button').evaluateAll((buttons) =>
    buttons.some((e) => {
      const r = e.getBoundingClientRect(),
        p = e.closest('.screen-stock').getBoundingClientRect();
      return r.left < p.left || r.right > p.right;
    }),
  );
  mkdirSync('test-results/phase7c', { recursive: true });
  const largeTextStockControl = stock.getByRole('button', {
    name: 'Retirer un Riz QA modifié',
    exact: true,
  });
  await largeTextStockControl.scrollIntoViewIfNeeded();
  assert(
    await largeTextStockControl.evaluate((e) => {
      const r = e.getBoundingClientRect(),
        p = e.closest('.screen-stock').getBoundingClientRect();
      return (
        r.top >= p.top &&
        r.bottom <= p.bottom &&
        r.bottom <= document.querySelector('.tabbar').getBoundingClientRect().top
      );
    }),
    'Large text stock controls scroll clear of fixed navigation',
  );
  await page.screenshot({ path: 'test-results/phase7c/large-text-320.png' });
  assert(!clipped, 'Large text stock controls remain reachable');
  await page.evaluate(() => (document.documentElement.style.fontSize = ''));
  await page.setViewportSize({ width: 375, height: 812 });
  mkdirSync('test-results/phase7c', { recursive: true });
  await page.screenshot({ path: 'test-results/phase7c/connected-stock-375.png' });
  await page.getByRole('button', { name: 'Réglages', exact: true }).click();
  await page.getByRole('heading', { name: 'Compte et réserve', exact: true }).waitFor();
  // The export never refuses because of a photo: it says the photos are not included.
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter la réserve JSON', exact: true }).click();
  await exported;
  await page
    .getByRole('status')
    .filter({ hasText: 'Les photos du foyer n’y sont pas incluses.' })
    .waitFor();
  await page.getByRole('button', { name: 'Retour', exact: true }).click();
  await stock.getByRole('button', { name: 'Fiche de Riz QA modifié' }).click();
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'replacement.jpg', mimeType: 'image/jpeg', buffer: photo });
  for (let i = 0; i < 100 && (await snapshot()).products[0].photo_path === path; i++)
    await page.waitForTimeout(100);
  assert.notEqual(
    (await snapshot()).products[0].photo_path,
    path,
    'Replacement has immutable locator',
  );
  await dialog.getByRole('button', { name: 'Retirer la photo', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Retirer la photo', exact: true })
    .waitFor({ state: 'detached' });
  assert.equal((await snapshot()).products[0].photo_path, null);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Réglages', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter la réserve JSON', exact: true }).click();
  assert((await download).suggestedFilename().endsWith('.json'));
  await page.getByRole('button', { name: 'Retour', exact: true }).click();
  await stock.getByRole('button', { name: 'Fiche de Riz QA modifié' }).click();
  await dialog.getByRole('button', { name: 'Supprimer ce produit', exact: true }).click();
  await dialog.getByRole('button', { name: 'Confirmer la suppression', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  data = await snapshot();
  assert.equal(data.products.length, 0);
  assert.equal(data.shopping[0].product_id, null, 'Deletion retains free shopping row');
  assert.equal(data.shopping[0].quantity, 2);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log(
    'Release connected: two members, create/photo preview/upload, stock, linked shopping, metadata, 320/430/900px, 200% text, JSON guard/export, replace/remove and delete/detach passed. Local only; no physical-device claim.',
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
