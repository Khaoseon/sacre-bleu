// Audit walkthrough: local-only Supabase + Vite dev, mobile emulation, fixture decoder.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Run from the repository root: node docs/refonte/parcours-playwright.mjs (local stack + Vite on 5173).
const ROOT = process.cwd().split('\\').join('/');
process.chdir(ROOT);
const require = createRequire(ROOT + '/package.json');
const { chromium, devices } = require('playwright');
const pg = require('pg');

const OUT = ROOT + '/docs/refonte/captures';
mkdirSync(OUT, { recursive: true });
const notes = [];
const note = (step, data = {}) => {
  notes.push({ step, ...data });
  console.log('NOTE', step, JSON.stringify(data));
};

const cli = JSON.parse(readFileSync('node_modules/supabase/package.json', 'utf8'));
const status = JSON.parse(
  execFileSync(
    process.execPath,
    [resolve('node_modules/supabase', cli.bin.supabase), 'status', '-o', 'json'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ),
);
const api = new URL(status.API_URL);
if (api.hostname !== '127.0.0.1') throw new Error('Local-only');
const key = status.PUBLISHABLE_KEY;
const origin = process.env.ORIGIN ?? 'http://127.0.0.1:5173';
const admin = new pg.Client({
  host: '127.0.0.1',
  port: 55322,
  user: 'postgres',
  password: 'postgres',
  database: 'postgres',
});
await admin.connect();

async function req(path, body, token) {
  const r = await fetch(new URL(path, api), {
    method: 'POST',
    headers: {
      apikey: key,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return r.json();
}
async function account(label) {
  const email = `${label}-${randomUUID().slice(0, 8)}@example.test`;
  const password = `Aa1!${randomBytes(18).toString('base64url')}`;
  const s = await req('/auth/v1/signup', { email, password });
  const id = (s.user ?? s).id;
  await admin.query('update auth.users set email_confirmed_at=now() where id=$1', [id]);
  return { id, email, password };
}
const A = await account('android');
const B = await account('iphone');
note('accounts', { a: A.email, b: B.email });

const browser = await chromium.launch({
  headless: true,
  channel: 'chrome',
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
  ],
});
const errors = [];
const external = new Set();
const rpcCounts = { A: {}, B: {} };
const rpcBytes = { A: 0, B: 0 };
let latencyMs = 0;

function descriptor(name) {
  const d = { ...devices[name] };
  delete d.defaultBrowserType;
  return d;
}
async function context(who, deviceName) {
  const ctx = await browser.newContext({
    ...descriptor(deviceName),
    permissions: ['camera'],
    locale: 'fr-FR',
  });
  await ctx.addInitScript(() => {
    window.fixtureBarcode = null;
    window.fixtureReads = 0;
  });
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === '/src/scanner/decoder.ts') {
      return route.fulfill({
        contentType: 'application/javascript',
        body: 'export function createDecoder(){return {read(){window.fixtureReads++;return window.fixtureBarcode},dispose(){}}}',
      });
    }
    if (url.origin === api.origin && url.pathname.startsWith('/functions/v1/product-lookup')) {
      // Simulate OFF "not found" quickly; no external call is made.
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info',
        },
        body: JSON.stringify({ status: 'missing', budget: { allowed: true } }),
      });
    }
    if (![origin, api.origin].includes(url.origin)) {
      external.add(url.origin);
      return route.abort();
    }
    if (url.origin === api.origin && url.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = url.pathname.split('/').pop();
      rpcCounts[who][fn] = (rpcCounts[who][fn] ?? 0) + 1;
      if (latencyMs) await new Promise((d) => setTimeout(d, latencyMs));
      const response = await route.fetch();
      const body = await response.body();
      rpcBytes[who] += body.length;
      return route.fulfill({ response, body });
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${who} console: ${m.text().slice(0, 200)}`);
  });
  return { ctx, page };
}
let shot = 0;
async function snap(page, name, full = false) {
  const file = `${String(++shot).padStart(2, '0')}-${name}.jpg`;
  await page.screenshot({ path: `${OUT}/${file}`, type: 'jpeg', quality: 72, fullPage: full });
  return file;
}
async function step(name, fn) {
  try {
    await fn();
  } catch (e) {
    note(`FAILED ${name}`, {
      error: String(e.message)
        .split('\n')
        .filter(
          (l, i) => i === 0 || /intercept|subtree|not stable|not visible|disabled|outside/.test(l),
        )
        .slice(0, 5)
        .join(' | '),
    });
    const pages = [globalThis.pa, globalThis.pb].filter(Boolean);
    for (const [i, p] of pages.entries())
      await snap(p, `echec-${name.replace(/\W+/g, '-')}-${i}`).catch(() => {});
  }
}
const nav = (page, label) =>
  page
    .getByRole('navigation', { name: 'Navigation mobile' })
    .getByRole('button', { name: new RegExp('^' + label) })
    .click();
const activeInfo = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el
      ? `${el.tagName.toLowerCase()}${el.getAttribute('name') ? '[name=' + el.getAttribute('name') + ']' : ''}${el.id ? '#' + el.id : ''}`
      : null;
  });
const box = async (loc) => {
  const b = await loc.boundingBox();
  return b && { w: Math.round(b.width), h: Math.round(b.height), y: Math.round(b.y) };
};

const a = await context('A', 'Pixel 7');
const b = await context('B', 'iPhone 15');
const pa = a.page,
  pb = b.page;
globalThis.pa = pa;
globalThis.pb = pb;

// ---------- Auth ----------
await step('auth screens', async () => {
  await pa.goto(origin);
  await pa.locator('input[type=email]').waitFor();
  note('auth-android', { file: await snap(pa, 'android-connexion') });
  await pb.goto(origin);
  await pb.locator('input[type=email]').waitFor();
  note('auth-iphone', { file: await snap(pb, 'iphone-connexion') });
});
async function login(page, user) {
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill(user.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
}
await step('login A + create reserve', async () => {
  await login(pa, A);
  await pa.waitForTimeout(1500);
  note('after-login-A', {
    file: await snap(pa, 'android-premiere-connexion'),
    text: (await pa.locator('main, body').first().innerText()).slice(0, 400),
  });
  const create = pa.getByRole('button', { name: /Créer/ }).first();
  await create.click();
  await pa.getByRole('navigation', { name: 'Navigation mobile' }).waitFor({ timeout: 10000 });
  note('stock-empty', { file: await snap(pa, 'android-stock-vide') });
});

// ---------- Invitation ----------
let link = '';
await step('invite B', async () => {
  await pa.getByRole('button', { name: 'Réglages' }).click();
  await pa.getByText('Compte et réserve').click();
  note('settings', { file: await snap(pa, 'android-reglages', false) });
  await pa.getByLabel('Email du destinataire').fill(B.email);
  await pa.getByRole('button', { name: 'Générer un lien d’invitation' }).click();
  const field = pa.getByLabel('Lien temporaire');
  await field.waitFor();
  link = await field.inputValue();
  note('invite-link', {
    hasFragment: link.includes('#'),
    file: await snap(pa, 'android-invitation'),
  });
  await pa.keyboard.press('Escape');
  await pa.waitForTimeout(400);
});
await step('B accepts', async () => {
  await pb.goto(link);
  await pb.waitForTimeout(800);
  note('invite-landing', {
    file: await snap(pb, 'iphone-lien-invitation'),
    url: pb.url().replace(/#.*/, '#…'),
  });
  await login(pb, B);
  await pb.waitForTimeout(2000);
  note('invite-after-login', {
    file: await snap(pb, 'iphone-apres-connexion'),
    text: (await pb.locator('body').innerText()).slice(0, 300),
  });
  const accept = pb.getByRole('button', { name: /Rejoindre|Accepter/ });
  if (await accept.count()) await accept.first().click();
  await pb.getByRole('navigation', { name: 'Navigation mobile' }).waitFor({ timeout: 10000 });
  note('B-joined', { file: await snap(pb, 'iphone-stock-vide') });
});

// ---------- Manual product creation ----------
async function createProduct(page, name, qty, { minimum, barcode, category } = {}) {
  await nav(page, 'Stock');
  await page.getByRole('button', { name: 'Ajouter un produit' }).first().click();
  const dialog = page.locator('dialog[open]');
  await dialog.waitFor();
  const focused = await activeInfo(page);
  await dialog.getByLabel('Nom du produit').fill(name);
  await dialog.getByLabel('Quantité en stock').fill(String(qty));
  if (barcode) await dialog.getByLabel(/Code-barres/).fill(barcode);
  if (minimum !== undefined || category) {
    await dialog.getByText('Informations produit').click();
    if (category) await dialog.getByLabel('Catégorie').selectOption(category);
    if (minimum !== undefined) {
      await dialog.getByLabel('Me signaler un stock bas').check();
      await dialog.getByLabel('Seuil minimum (emballages)').fill(String(minimum));
    }
  }
  const t0 = Date.now();
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  return { focused, saveMs: Date.now() - t0 };
}
await step('create products', async () => {
  const r1 = await createProduct(pa, 'Penne rigate', 3, {
    barcode: '8076802085738',
    minimum: 2,
    category: 'Féculents',
  });
  note('form-open-focus', r1);
  await createProduct(pa, 'Thon au naturel', 1, {
    barcode: '3019081234560',
    minimum: 3,
    category: 'Conserves',
  });
  await createProduct(pa, 'Lentilles vertes', 2, {
    barcode: '3560070048755',
    category: 'Légumineuses',
  });
  await createProduct(pa, 'Lait demi-écrémé', 0, {
    barcode: '3428272950014',
    minimum: 4,
    category: 'Autres',
  });
  note('stock-filled', { file: await snap(pa, 'android-stock-rempli', true) });
});
await step('form screenshot', async () => {
  await pa.getByRole('button', { name: 'Ajouter un produit' }).first().click();
  await pa.locator('dialog[open]').waitFor();
  await pa.waitForTimeout(400);
  note('form', { focus: await activeInfo(pa), file: await snap(pa, 'android-formulaire-produit') });
  await pa.keyboard.press('Escape');
  await pa.waitForTimeout(500);
});

// ---------- Shopping auto-fill check ----------
await step('shopping after thresholds', async () => {
  await nav(pa, 'À acheter');
  await pa.waitForTimeout(600);
  const rows = await pa.locator('.shopping-list .shopping-row').count();
  note('shopping-autofill', {
    rowsWithProductsUnderMinimum: rows,
    file: await snap(pa, 'android-courses-vide-malgre-seuils', true),
  });
  await pa.getByRole('button', { name: 'À réapprovisionner' }).click();
  await pa.locator('dialog[open]').waitFor();
  note('replenish', { file: await snap(pa, 'android-reapprovisionner') });
  await pa
    .locator('dialog[open]')
    .getByRole('button', { name: /^Ajouter/ })
    .first()
    .click();
  await pa.waitForTimeout(1500);
  await pa.keyboard.press('Escape');
  await pa.waitForTimeout(400);
  await pa.locator('#shopping-entry').fill('Papier toilette');
  await pa.locator('#shopping-entry').press('Enter');
  await pa.waitForTimeout(1500);
  await pa.locator('#shopping-entry').fill('Pen');
  await pa.waitForTimeout(300);
  note('shopping-search', { file: await snap(pa, 'android-courses-recherche') });
  await pa.locator('#shopping-entry').fill('');
  note('shopping-list', {
    focus: await activeInfo(pa),
    file: await snap(pa, 'android-courses-liste', true),
  });
});

// ---------- Rapid stock taps (shared serialization) ----------
await step('rapid taps', async () => {
  await nav(pa, 'Stock');
  await pa.waitForTimeout(500);
  const plus = pa.getByRole('button', { name: 'Ajouter un Lentilles vertes' });
  const before = await admin.query(
    "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Lentilles vertes'",
  );
  const t0 = Date.now();
  const results = [];
  for (let i = 0; i < 4; i++) {
    const disabled = await plus.isDisabled();
    results.push(disabled ? 'disabled' : 'tap');
    if (!disabled) await plus.click({ timeout: 300 }).catch(() => results.push('click-failed'));
    await pa.waitForTimeout(120);
  }
  const midFile = await snap(pa, 'android-stock-taps-rapides');
  await pa.waitForTimeout(2500);
  const after = await admin.query(
    "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Lentilles vertes'",
  );
  note('rapid-taps', {
    intended: 4,
    results,
    before: before.rows[0].quantity,
    after: after.rows[0].quantity,
    ms: Date.now() - t0,
    file: midFile,
  });
});

await step('rapid taps with latency', async () => {
  latencyMs = 250;
  const plus = pa.getByRole('button', { name: 'Ajouter un Lentilles vertes' });
  const q = async () =>
    (
      await admin.query(
        "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Lentilles vertes'",
      )
    ).rows[0].quantity;
  const before = await q();
  const results = [];
  const t0 = Date.now();
  for (let i = 0; i < 4; i++) {
    const disabled = await plus.isDisabled();
    results.push(disabled ? 'disabled' : 'tap');
    if (!disabled)
      await plus.click({ timeout: 200, force: true }).catch(() => results.push('click-failed'));
    await pa.waitForTimeout(150);
  }
  const file = await snap(pa, 'android-stock-taps-latence');
  await pa.waitForTimeout(3000);
  note('rapid-taps-250ms', {
    intended: 4,
    results,
    before,
    after: await q(),
    ms: Date.now() - t0,
    file,
  });
  latencyMs = 0;
});
// ---------- Scanner ----------
let videoBefore, videoAfter;
await step('scanner start', async () => {
  await nav(pa, 'Scanner');
  await pa.waitForTimeout(500);
  note('scanner-idle', { file: await snap(pa, 'android-scanner-repos') });
  await pa.getByRole('button', { name: 'Activer la caméra' }).click();
  await pa.locator('.camera-scanner[data-status=running]').waitFor();
  await pa.waitForTimeout(400);
  videoBefore = await box(pa.locator('.camera-preview'));
  note('scanner-running', {
    video: videoBefore,
    viewport: pa.viewportSize(),
    file: await snap(pa, 'android-scanner-camera'),
  });
});
const present = async (page, code, ms = 700) => {
  await page.evaluate((c) => (window.fixtureBarcode = c), code);
  await page.waitForTimeout(ms);
};
const remove = async (page, ms = 1300) => {
  await page.evaluate(() => (window.fixtureBarcode = null));
  await page.waitForTimeout(ms);
};
await step('scan known', async () => {
  const t0 = Date.now();
  await present(pa, '8076802085738', 400);
  await pa.locator('.last-product').waitFor({ timeout: 6000 });
  const ms = Date.now() - t0;
  videoAfter = await box(pa.locator('.camera-preview'));
  await pa.waitForTimeout(1000);
  note('scan-known-settled', { file: await snap(pa, 'android-scan-resultat-stable') });
  note('scan-known', {
    msToResult: ms,
    videoBefore,
    videoAfter,
    focus: await activeInfo(pa),
    file: await snap(pa, 'android-scan-resultat'),
  });
  await remove(pa);
  // Present another product without pressing "Continuer": is it read?
  const q0 = await admin.query(
    "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Thon au naturel'",
  );
  await present(pa, '3019081234560', 1500);
  const q1 = await admin.query(
    "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Thon au naturel'",
  );
  note('chain-without-continue', {
    thonBefore: q0.rows[0].quantity,
    thonAfter: q1.rows[0].quantity,
    status: await pa
      .locator('.camera-status')
      .innerText()
      .catch(() => null),
    file: await snap(pa, 'android-scan-enchainement-bloque'),
  });
  await remove(pa);
  await pa.getByRole('button', { name: 'Continuer à scanner' }).click();
  await present(pa, '3019081234560', 400);
  await pa.locator('.last-product').waitFor({ timeout: 6000 });
  const q2 = await admin.query(
    "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Thon au naturel'",
  );
  note('chain-after-continue', { thonAfter: q2.rows[0].quantity });
  await remove(pa);
  // Same product twice in a row (two identical packages)
  await pa.getByRole('button', { name: 'Continuer à scanner' }).click();
  await present(pa, '3019081234560', 1500);
  const q3 = await admin.query(
    "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Thon au naturel'",
  );
  note('same-product-again', {
    thonAfter: q3.rows[0].quantity,
    shopping: (await admin.query('select name,quantity,checked from public.shopping_items')).rows,
  });
  await remove(pa);
});
await step('scan unknown', async () => {
  const cont = pa.getByRole('button', { name: 'Continuer à scanner' });
  if (await cont.count()) await cont.click();
  await present(pa, '4006381333931', 600);
  const dialog = pa.locator('dialog[open]');
  await dialog.waitFor({ timeout: 6000 });
  await pa.waitForTimeout(800);
  const focus = await activeInfo(pa);
  const vv = await pa.evaluate(() => ({ h: innerHeight, scrollY }));
  note('scan-unknown-form', { focus, vv, file: await snap(pa, 'android-scan-inconnu-formulaire') });
  await dialog.getByLabel('Nom du produit').fill('Surligneur');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  await pa.waitForTimeout(600);
  note('scan-unknown-after', {
    video: await box(pa.locator('.camera-preview')),
    file: await snap(pa, 'android-scan-inconnu-apres', true),
  });
  await remove(pa);
});
await step('scan remove mode', async () => {
  const cont = pa.getByRole('button', { name: 'Continuer à scanner' });
  if (await cont.count()) await cont.click();
  await pa.getByRole('button', { name: 'Retirer', exact: true }).click();
  await present(pa, '3560070048755', 500);
  await pa.locator('.last-product').waitFor({ timeout: 6000 });
  note('scan-retirer', { file: await snap(pa, 'android-scan-retrait') });
  await remove(pa);
  await nav(pa, 'Stock');
  await pa.waitForTimeout(300);
  await nav(pa, 'Scanner');
  await pa.waitForTimeout(500);
  note('scanner-after-nav', {
    modeAfterNavigation: await pa
      .getByRole('button', { name: 'Retirer', exact: true })
      .getAttribute('aria-pressed'),
    cameraStatus: await pa.locator('.camera-scanner').getAttribute('data-status'),
    file: await snap(pa, 'android-scanner-retour-navigation'),
  });
});

// ---------- B sees changes / concurrent ----------
await step('B sync', async () => {
  await pb.reload();
  await pb.getByRole('navigation', { name: 'Navigation mobile' }).waitFor();
  await pb.waitForTimeout(1000);
  note('B-stock', { file: await snap(pb, 'iphone-stock', true) });
  await nav(pb, 'À acheter');
  await pb.waitForTimeout(500);
  note('B-shopping', { file: await snap(pb, 'iphone-courses', true) });
  // Check an item on B; A should see it within polling
  const firstCheck = pb.locator('.shopping-check').first();
  await firstCheck.click();
  const t0 = Date.now();
  await nav(pa, 'À acheter');
  await pa.locator('.shopping-check[aria-checked=true]').first().waitFor({ timeout: 12000 });
  note('propagation-ms', { ms: Date.now() - t0 });
  note('B-checked', { file: await snap(pb, 'iphone-courses-cochee', true) });
  const stock = (
    await admin.query(
      'select p.name,s.quantity from public.product_stock s join public.products p on p.id=s.product_id order by 1',
    )
  ).rows;
  note('stock-after-check', { stock });
});
await step('B scanner layout', async () => {
  await nav(pb, 'Scanner');
  await pb.getByRole('button', { name: 'Activer la caméra' }).click();
  await pb.locator('.camera-scanner[data-status=running]').waitFor();
  await present(pb, '8076802085738', 500);
  await pb.locator('.last-product').waitFor({ timeout: 6000 });
  note('B-scan', {
    video: await box(pb.locator('.camera-preview')),
    file: await snap(pb, 'iphone-scan-resultat'),
  });
  await remove(pb);
});
await step('B concurrent busy', async () => {
  // While A writes, B tries to write: both are serialized.
  await nav(pa, 'Stock');
  await nav(pb, 'Stock');
  await pa.waitForTimeout(500);
  const pA = pa.getByRole('button', { name: 'Ajouter un Penne rigate' });
  const pB = pb.getByRole('button', { name: 'Ajouter un Penne rigate' });
  await Promise.all([pA.click(), pB.click()]);
  await pa.waitForTimeout(2500);
  note('concurrent', {
    penne: (
      await admin.query(
        "select s.quantity from public.product_stock s join public.products p on p.id=s.product_id where p.name='Penne rigate'",
      )
    ).rows[0].quantity,
  });
});

// ---------- Idle polling cost ----------
await step('idle polling', async () => {
  const c0 = { ...rpcCounts.A };
  const b0 = rpcBytes.A;
  await pa.waitForTimeout(30000);
  note('idle-30s', {
    snapshotCalls: (rpcCounts.A.get_reserve_snapshot ?? 0) - (c0.get_reserve_snapshot ?? 0),
    bytes: rpcBytes.A - b0,
  });
});

// ---------- Offline ----------
await step('offline', async () => {
  await a.ctx.setOffline(true);
  await pa.evaluate(() => window.dispatchEvent(new Event('offline')));
  await pa.waitForTimeout(800);
  note('offline', {
    plusDisabled: await pa.getByRole('button', { name: 'Ajouter un Penne rigate' }).isDisabled(),
    file: await snap(pa, 'android-hors-ligne'),
  });
  await nav(pa, 'À acheter');
  await pa.waitForTimeout(300);
  note('offline-shopping', {
    checkDisabled: await pa.locator('.shopping-check').first().isDisabled(),
    file: await snap(pa, 'android-hors-ligne-courses'),
  });
  await a.ctx.setOffline(false);
  await pa.evaluate(() => window.dispatchEvent(new Event('online')));
  await pa.waitForTimeout(2000);
});

// ---------- i18n ----------
await step('english', async () => {
  await pa.getByRole('button', { name: 'Réglages' }).click();
  await pa.locator('dialog[open]').waitFor();
  await pa.waitForTimeout(700);
  note('preferences', { file: await snap(pa, 'android-preferences', false) });
  await pa.locator('dialog[open]').getByRole('combobox').first().selectOption({ label: 'English' });
  await pa.keyboard.press('Escape');
  await pa.waitForTimeout(500);
  const frWords =
    /\b(Ajouter|Retirer|Réserve|réserve|Épuisé|Courses|courses|Produit|produit|Quantité|Enregistr|Annuler|Scanner à|Continuer|Lecture|Prêt)\b/;
  const found = [];
  for (const p of ['Stock', 'Scanner', 'Shopping']) {
    await nav(pa, p);
    await pa.waitForTimeout(400);
    const text = await pa.locator('section.page-pane:not([aria-hidden=true])').innerText();
    for (const line of text.split('\n')) if (frWords.test(line)) found.push(`${p}: ${line.trim()}`);
    note(`en-${p}`, { file: await snap(pa, `android-en-${p.toLowerCase()}`) });
  }
  // aria-labels
  const labels = await pa.evaluate(() =>
    [...document.querySelectorAll('[aria-label]')]
      .map((e) => e.getAttribute('aria-label'))
      .filter((l) => /[éèàç]|Ajouter|Retirer|Détails/.test(l)),
  );
  note('en-leaks', {
    visible: [...new Set(found)].slice(0, 30),
    ariaLabels: [...new Set(labels)].slice(0, 30),
  });
});

// ---------- Accessibility quick checks ----------
await step('a11y', async () => {
  const res = await pa.evaluate(() => {
    const out = { small: [], unnamed: [] };
    for (const el of document.querySelectorAll(
      'button, a[href], input, select, summary, [role=checkbox]',
    )) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (el.closest('[inert],[aria-hidden=true]')) continue;
      const name =
        el.getAttribute('aria-label') ||
        el.textContent.trim() ||
        el.getAttribute('title') ||
        (el.labels && el.labels[0]?.textContent);
      if (!name) out.unnamed.push(el.outerHTML.slice(0, 120));
      if (r.width < 44 || r.height < 44)
        out.small.push(
          `${Math.round(r.width)}x${Math.round(r.height)} ${(name || '').slice(0, 40)}`,
        );
    }
    return out;
  });
  note('a11y-stock-en', res);
});

// ---------- Narrow widths ----------
await step('320px', async () => {
  const ctx = await browser.newContext({
    ...descriptor('Galaxy S9+'),
    viewport: { width: 320, height: 640 },
    locale: 'fr-FR',
  });
  const p = await ctx.newPage();
  await p.goto(origin);
  await login(p, A);
  await p.getByRole('navigation', { name: 'Navigation mobile' }).waitFor();
  await p.waitForTimeout(800);
  for (const name of ['Stock', 'Scanner', 'À acheter']) {
    await nav(p, name);
    await p.waitForTimeout(400);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    note(`320-${name}`, {
      overflow,
      file: await snap(p, `320-${name.replace('À ', 'a-').toLowerCase()}`),
    });
  }
  await ctx.close();
});

// ---------- Logout ----------
await step('logout', async () => {
  await pb.getByRole('button', { name: 'Réglages' }).click();
  await pb.getByText('Compte et réserve').click();
  await pb.getByRole('button', { name: 'Se déconnecter' }).click();
  await pb.waitForTimeout(800);
  const keys = await pb.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }));
  note('after-logout', keys);
});

note('rpc', { counts: rpcCounts, bytes: rpcBytes });
note('errors', { errors: errors.slice(0, 30), external: [...external] });
writeFileSync(process.env.WALK_JSON ?? 'walk-notes.json', JSON.stringify(notes, null, 2));
await browser.close();
// cleanup fixture users
await admin
  .query('delete from private.requests where actor_id = any($1::uuid[])', [[A.id, B.id]])
  .catch((e) => console.log('cleanup requests', e.message));
await admin
  .query('delete from public.reserves where owner_id = any($1::uuid[])', [[A.id, B.id]])
  .catch((e) => console.log('cleanup reserves', e.message));
await admin
  .query('delete from auth.users where id = any($1::uuid[])', [[A.id, B.id]])
  .catch((e) => console.log('cleanup users', e.message));
await admin.end();
