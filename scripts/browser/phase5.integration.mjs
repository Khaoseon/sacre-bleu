import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import pg from 'pg';
import { launch } from './engine.mjs';
const require = createRequire(import.meta.url);

const cli = JSON.parse(readFileSync('node_modules/supabase/package.json', 'utf8'));
const status = JSON.parse(
  execFileSync(
    process.execPath,
    [resolve('node_modules/supabase', cli.bin.supabase), 'status', '-o', 'json'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ),
);
const api = new URL(status.API_URL);
if (api.hostname !== '127.0.0.1') throw new Error('Local-only fixtures');
const port = Number(
  readFileSync('supabase/config.toml', 'utf8').match(/\[db\]\s*\nport\s*=\s*(\d+)/)?.[1],
);
const admin = new pg.Client({
  host: '127.0.0.1',
  port,
  user: 'postgres',
  password: 'postgres',
  database: 'postgres',
});
const key = status.PUBLISHABLE_KEY;
const users = [];
async function request(path, body, token) {
  const response = await fetch(new URL(path, api), {
    method: 'POST',
    headers: {
      apikey: key,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Local fixture API ${path} returned ${response.status}`);
  return response.json();
}
async function account(name) {
  const email = `${randomUUID()}@example.test`,
    password = `Aa1!${randomBytes(24).toString('base64url')}`;
  const signup = await request('/auth/v1/signup', { email, password });
  const id = (signup.user ?? signup).id;
  users.push(id);
  await admin.query('update auth.users set email_confirmed_at=now() where id=$1', [id]);
  const session = await request('/auth/v1/token?grant_type=password', { email, password });
  const reserve = await request(
    '/rest/v1/rpc/create_reserve',
    { p_request_id: randomUUID(), p_name: name },
    session.access_token,
  );
  return { id, email, password, token: session.access_token, reserve: reserve.reserve_id };
}
async function mutate(user, action, payload) {
  return request(
    '/rest/v1/rpc/mutate_reserve',
    {
      p_request_id: randomUUID(),
      p_reserve_id: user.reserve,
      p_action: action,
      p_payload: payload,
    },
    user.token,
  );
}
const root = resolve('dist');
const headers = Object.fromEntries(
  (await readFile('public/_headers', 'utf8'))
    .split(/\r?\n/)
    .filter((l) => /^\s+\S/.test(l))
    .map((l) => {
      const i = l.indexOf(':');
      return [
        l.slice(0, i).trim(),
        l
          .slice(i + 1)
          .trim()
          .replace('__SUPABASE_ORIGIN__', api.origin),
      ];
    }),
);
const types = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    let file = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(root + sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    let bytes;
    try {
      bytes = await readFile(file);
    } catch {
      file = resolve(root, 'index.html');
      bytes = await readFile(file);
    }
    res.writeHead(200, {
      ...headers,
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(bytes);
  } catch {
    res.writeHead(500);
    res.end();
  }
});
let browser;
await admin.connect();
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
try {
  const owner = await account('Réserve fictive phase 5'),
    other = await account('Autre compte fictif');
  const product = (
    await mutate(owner, 'create_product', {
      name: 'Riz fictif',
      barcode: '00123456',
      initial_quantity: 0,
      minimum: 2,
    })
  ).product_id;
  await mutate(owner, 'add_shopping', { product_id: product, quantity: 3 });
  browser = await launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const external = [],
    errors = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (![origin, api.origin].includes(url.origin)) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    await route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));
  /** The app opens on the scanner: the stock (and the settings button) is one tab away. */
  async function stock(target = page) {
    await target
      .getByRole('navigation', { name: /^(Navigation principale|Main navigation)$/ })
      .getByRole('button', { name: /^Stock/ })
      .click();
    await target
      .getByRole('heading', { name: 'Stock', exact: true })
      .waitFor()
      .catch(async (error) => {
        // The screen at the failure, for the report (test-results is ignored by Git).
        await target.screenshot({ path: 'test-results/phase5/failure.png' }).catch(() => {});
        console.log((await target.locator('body').innerText()).slice(0, 600));
        throw error;
      });
  }
  async function login(user) {
    await page.getByLabel('Email', { exact: true }).fill(user.email);
    await page.getByLabel('Mot de passe', { exact: true }).fill(user.password);
    await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
    await stock();
  }
  async function settings() {
    await page.getByRole('button', { name: 'Réglages', exact: true }).click();
    await page.getByRole('heading', { name: 'Compte et réserve', exact: true }).waitFor();
  }
  async function closeSettings() {
    await page.getByRole('button', { name: /^(Retour|Back)$/ }).click();
    await page.getByRole('heading', { name: 'Stock', exact: true }).waitFor();
  }
  async function snapshot() {
    return request(
      '/rest/v1/rpc/get_reserve_snapshot',
      { p_reserve_id: owner.reserve },
      owner.token,
    );
  }
  await page.goto(origin);
  await login(owner);
  // Phase 6C: switching a live authenticated scope preserves Auth and server data.
  const authBeforeLanguage = await page.evaluate(() => localStorage.getItem('app-reserve.auth.v1'));
  const pantryBeforeLanguage = await snapshot();
  await page.getByRole('button', { name: 'Réglages', exact: true }).click();
  await page.getByLabel('Langue', { exact: true }).selectOption('en');
  await page.getByRole('heading', { name: 'Pantry backup' }).waitFor();
  await closeSettings();
  await page.reload();
  await stock();
  assert.equal(
    await page.evaluate(() => localStorage.getItem('app-reserve.auth.v1')),
    authBeforeLanguage,
  );
  assert.deepEqual(await snapshot(), pantryBeforeLanguage);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Language', { exact: true }).selectOption('fr');
  await closeSettings();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() =>
    Object.keys(localStorage).some(
      (k) => k.startsWith('app-reserve.private.v1:') && !k.endsWith(':owner'),
    ),
  );
  await settings();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter la réserve JSON', exact: true }).click();
  const download = await downloadPromise;
  const original = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.deepEqual(Object.keys(original), [
    'format',
    'version',
    'exportedAt',
    'products',
    'shopping',
  ]);
  assert.equal(original.products[0].quantity, 0);
  assert.equal(original.products[0].barcode, '00123456');
  await page.getByText('Export terminé.', { exact: true }).waitFor();
  await closeSettings();
  // Cached shell + private read after complete navigation with no network.
  await context.setOffline(true);
  await page.reload();
  await stock();
  await page.locator('.pill[data-kind=offline]:visible').waitFor();
  assert.equal(
    await page.getByRole('button', { name: 'Ajouter un Riz fictif', exact: true }).isDisabled(),
    true,
  );
  await page
    .getByRole('navigation', { name: 'Navigation principale' })
    .getByRole('button', { name: /^Courses/ })
    .click();
  await page.getByRole('heading', { name: 'Courses', exact: true }).waitFor();
  assert.equal(
    await page.getByRole('checkbox', { name: 'Cocher Riz fictif', exact: true }).isDisabled(),
    true,
  );
  // An expired token must still permit cached consultation during an outage.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k === 'app-reserve.auth.v1');
    const session = JSON.parse(localStorage.getItem(key));
    session.expires_at = 1;
    localStorage.setItem(key, JSON.stringify(session));
  });
  await page.reload();
  await stock();
  // Let Auth finish its actual network retries: an unavailable refresh is not logout.
  await page.waitForTimeout(32_000);
  // Auth may remount the app (back on the scanner): the private copy stays consultable.
  await page.locator('.pill[data-kind=offline]:visible').waitFor();
  await stock();
  assert.equal(
    await page.getByRole('heading', { name: 'Stock', exact: true }).isVisible(),
    true,
    'Expired offline session remains consultable after Auth retries',
  );
  await context.setOffline(false);
  // The locked SDK keeps a failed refresh in a 60s cooldown. Keep the copy
  // visible throughout, then require a real successful authenticated refresh.
  // Back online and writable: the status pill disappears (nothing shown when all is well).
  await page.waitForFunction(() => !document.querySelector('.pill'), null, { timeout: 75_000 });
  // A second open page must drop private memory when logout is broadcast.
  const second = await context.newPage();
  await second.goto(origin);
  await stock(second);
  await settings();
  await page.getByLabel('Langue', { exact: true }).selectOption('en');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  await second.getByRole('button', { name: 'Se connecter', exact: true }).waitFor();
  assert.equal(
    await page.evaluate(
      () => Object.keys(localStorage).filter((k) => k.startsWith('app-reserve.private.v1:')).length,
    ),
    0,
  );
  assert.equal(
    await page.evaluate(() => localStorage.getItem('app-reserve.language.v1')),
    'en',
    'Signout retains the display preference',
  );
  await second.close();
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Language', { exact: true }).selectOption('fr');
  await page.getByRole('button', { name: 'Fermer', exact: true }).click();
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await login(other);
  assert.equal(await page.getByText('Riz fictif', { exact: true }).count(), 0);
  await context.setOffline(true);
  await page.reload();
  await stock();
  assert.equal(await page.getByText('Riz fictif', { exact: true }).count(), 0);
  await settings();
  const offlineLogoutReload = page.waitForEvent('framenavigated', {
    predicate: (frame) => frame === page.mainFrame(),
  });
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click();
  // ReserveAuth deliberately reloads after failed remote logout to clear SDK memory.
  await offlineLogoutReload;
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('button', { name: 'Se connecter', exact: true }).waitFor();
  assert.equal(
    await page.evaluate(
      () => Object.keys(localStorage).filter((k) => k.startsWith('app-reserve.private.v1:')).length,
    ),
    0,
  );
  // No private API response or backup is stored by the service worker.
  const cachedUrls = await page.evaluate(async () => {
    const urls = [];
    for (const name of await caches.keys())
      for (const req of await (await caches.open(name)).keys()) urls.push(req.url);
    return urls;
  });
  assert.equal(
    cachedUrls.some((url) => new URL(url).origin !== origin),
    false,
  );
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  await mkdir('test-results/phase5', { recursive: true });
  await page.screenshot({ path: 'test-results/phase5/logged-out.png', fullPage: true });
  console.log(
    'Phase 5 navigateur : export JSON, changement de langue, PWA hors ligne/expiration, reconnexion, deux comptes et déconnexion multi-onglets réussis ; aucune requête externe.',
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  if (users.length) {
    await admin.query('delete from public.reserves where owner_id=any($1::uuid[])', [users]);
    await admin.query('delete from private.requests where actor_id=any($1::uuid[])', [users]);
    await admin.query('delete from auth.users where id=any($1::uuid[])', [users]);
  }
  await admin.end();
}
