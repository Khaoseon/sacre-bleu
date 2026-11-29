// Phase 3b acceptance: the continuous scanning session on the in-memory reserve, with the
// real camera pipeline (CameraSession, ScanRecognition, session, store) and a synthetic
// decoder that reads window.fixtureBarcode (camera-fixture.mjs). Chromium uses its fake
// camera device; WebKit a stub track. Neither is iOS nor a real lens: see RECETTE.md.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { engine, launch } from './engine.mjs';
import {
  cameraContextOptions,
  cameraLaunchArgs,
  installCamera,
  startVite,
} from './camera-fixture.mjs';

const port = engine === 'webkit' ? 5197 : 5196;
const out = resolve('test-results/phase3b');
await mkdir(out, { recursive: true });
const { server, origin } = await startVite(spawn, resolve, port);
const PENNE = '8076802085738';
const RIZ = '5011157880105';
const TOMATES = '8005110170102';
const POIS = '3083680000017';
const HUILE = '3265470001002';
const UNKNOWN = '3760123450010';
const log = (...args) => console.log(`[${engine}]`, ...args);
let browser;
try {
  browser = await launch({ args: cameraLaunchArgs });
  const context = await browser.newContext({
    viewport: { width: 375, height: 740 },
    ...cameraContextOptions,
  });
  await installCamera(context, origin);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(origin + '/scripts/browser/core-mobile-harness.html');
  const state = () => page.evaluate(() => window.fixture.state());
  const stock = async (id) => (await state()).products.find((p) => p.id === id)?.quantity;
  /** Waits until the database holds this stock (the read happens a few frames later). */
  const until = (id, value) =>
    page.waitForFunction(
      ([id, value]) => window.fixture.state().products.find((p) => p.id === id)?.quantity === value,
      [id, value],
    );
  const requests = () => page.evaluate(() => window.fixture.requests.map((r) => r.action));
  const show = (code) => page.evaluate((c) => (window.fixtureBarcode = c), code);
  const wait = (ms) => page.waitForTimeout(ms);
  const toast = page.getByTestId('scan-toast');
  const camera = page.getByTestId('camera-box');
  const nav = page.getByRole('navigation', { name: 'Navigation principale' });
  /** Presents a code for `ms`, then takes it away for `gap` ms (no tap anywhere). */
  async function present(code, ms = 700, gap = 300) {
    await show(code);
    await wait(ms);
    await show(null);
    await wait(gap);
  }

  // Opening on the scanner: the camera starts without a tap (permission already granted).
  await page
    .locator('.cam-hint')
    .waitFor()
    .catch(async (error) => {
      log('camera box says:', await page.getByTestId('camera-box').innerText(), errors);
      log(
        await page.evaluate(async () =>
          JSON.stringify((await import('/src/scanner/diagnostics.ts')).diagnostics.events()),
        ),
      );
      throw error;
    });
  await page.waitForFunction(() => window.fixtureReads > 3);
  const box = await camera.boundingBox();
  log('camera running without a tap; box', Math.round(box.width), '×', Math.round(box.height));

  // 1. Five different codes in a row, no tap: five movements.
  const before = await state();
  for (const code of [PENNE, RIZ, TOMATES, POIS, HUILE]) await present(code, 700, 150);
  await page.waitForFunction(() => window.fixture.store.getSnapshot().queue.length === 0);
  const scans = (await requests()).filter((a) => a === 'scan').length;
  assert.equal(scans, 5, 'five codes give five scans');
  const after = await state();
  for (const id of ['pates', 'riz', 'tomates', 'pois', 'huile'])
    assert.equal(
      after.products.find((p) => p.id === id).quantity,
      before.products.find((p) => p.id === id).quantity + 1,
      id,
    );
  log('1. five codes → five movements', JSON.stringify(await requests()));

  // 2. Same code held 3 s: one movement. Away 1.2 s then back: two, grouped as ×2.
  await wait(10500); // ends the previous group window
  const penne = await stock('pates');
  const sent = (await requests()).length;
  await present(PENNE, 3000, 1200);
  await page.waitForFunction(() => window.fixture.store.getSnapshot().queue.length === 0);
  assert.equal(await stock('pates'), penne + 1, 'held 3 s counts once');
  assert.deepEqual((await requests()).slice(sent), ['scan']);
  await present(PENNE, 700, 300);
  await until('pates', penne + 2);
  await wait(300);
  assert.equal(await stock('pates'), penne + 2, 'presented again after 1.2 s counts twice');
  assert.deepEqual((await requests()).slice(sent), ['scan', 'adjust_scan']);
  await toast.getByRole('button', { name: /Quantité de ce scan : 2/ }).waitFor();
  assert.match(await toast.innerText(), /×2/);
  assert.match(await toast.innerText(), new RegExp(`Ajouté · stock ${penne + 2}`));
  log('2. held 3 s → 1; away 1.2 s → 2 (scan + adjust_scan), toast ×2');

  // 3. The camera box keeps its size through scans and toasts.
  const later = await camera.boundingBox();
  assert(Math.abs(later.width - box.width) <= 2 && Math.abs(later.height - box.height) <= 2);
  log('3. camera box', Math.round(later.width), '×', Math.round(later.height), '(unchanged)');
  await page.screenshot({ path: `${out}/scanner-${engine}-toast.png` });

  // 5. No success before the receipt; Undo restores the stock in the database.
  await wait(10500);
  const riz = await stock('riz');
  await page.evaluate(() => window.fixture.hold());
  await present(RIZ, 700, 200);
  await toast.getByText('Envoi…', { exact: true }).first().waitFor();
  const pendingText = await toast.innerText();
  assert(!/Ajouté/.test(pendingText), 'no success text before the receipt: ' + pendingText);
  assert(await toast.getByRole('button', { name: 'Envoi…' }).isDisabled(), 'undo waits');
  await page.screenshot({ path: `${out}/scanner-${engine}-sending.png` });
  await page.evaluate(() => window.fixture.finish());
  await toast.getByText(`Ajouté · stock ${riz + 1}`).waitFor();
  assert.equal(await stock('riz'), riz + 1);
  await toast.getByRole('button', { name: 'Annuler' }).click();
  await toast.getByText(`Annulé · stock ${riz}`).waitFor();
  assert.equal(await stock('riz'), riz, 'undo restored the stock in the database');
  log('5. « Envoi… » until the receipt, then confirmed; Annuler → stock back to', riz);

  // 4. Unknown code: « À compléter », and the session goes on.
  await present(UNKNOWN, 700, 300);
  await present(TOMATES, 700, 300);
  await page.waitForFunction(() => window.fixture.store.getSnapshot().queue.length === 0);
  const created = (await state()).products.find((p) => p.barcode === UNKNOWN);
  assert(created?.incompleteSince, 'unknown code created as incomplete');
  assert.equal(created.quantity, 1);
  assert.match(await toast.innerText(), /Tomates pelées/);
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await page.getByRole('heading', { name: '1 produit à compléter' }).waitFor();
  assert.equal(await nav.locator('.badge').first().innerText(), '1');
  log('4. unknown code → « À compléter » (badge 1), next code still scanned');

  // 6. Remove, then Stock, then Scanner: the mode stays and the camera restarts alone.
  await nav.getByRole('button', { name: 'Scanner' }).click();
  await page.locator('.cam-hint').waitFor();
  await page.getByRole('button', { name: 'Retrait', exact: true }).click();
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await page.waitForTimeout(300);
  const readsAway = await page.evaluate(() => window.fixtureReads);
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.fixtureReads), readsAway, 'camera off away');
  await nav.getByRole('button', { name: 'Scanner' }).click();
  await page.locator('.cam-hint').waitFor();
  assert.equal(
    await page.getByRole('button', { name: 'Retrait', exact: true }).getAttribute('aria-pressed'),
    'true',
  );
  await page.getByText('Retrait · chaque scan retire 1').waitFor();
  const pois = await stock('pois');
  await present(POIS, 700, 300);
  await page.waitForFunction(() => window.fixture.store.getSnapshot().queue.length === 0);
  assert.equal(await stock('pois'), pois - 1, 'remove mode removes');
  // Unknown in remove mode: ignored, then set aside on request.
  await present('3270190008217', 700, 300);
  await toast.getByText('Code inconnu · rien n’a été retiré').waitFor();
  assert(!(await state()).products.some((p) => p.barcode === '3270190008217'));
  await page.screenshot({ path: `${out}/scanner-${engine}-remove.png` });
  await toast.getByRole('button', { name: 'À compléter' }).click();
  await toast.getByText('Mis dans « À compléter » · stock 0').waitFor();
  log(
    '6. Retrait → Stock → Scanner: mode kept, camera restarted alone; unknown ignored then set aside',
  );

  // Session recap from the counter.
  await page.getByRole('button', { name: /Récapitulatif de la session/ }).click();
  const recap = page.locator('dialog[open]');
  await recap.getByRole('heading', { name: 'Session de scan' }).waitFor();
  assert((await recap.locator('.recap li').count()) >= 8);
  await recap.getByRole('button', { name: 'Reprendre le scan' }).click();

  // Completing the unknown product without the keyboard (no field takes the focus).
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await page.locator('.incomplete-item').filter({ hasText: UNKNOWN }).click();
  const sheet = page.locator('dialog[open]');
  await sheet.getByRole('button', { name: /Pâtes, riz et féculents/ }).click();
  await sheet.getByRole('button', { name: 'Seuil plus haut' }).click();
  await sheet.getByRole('button', { name: 'Seuil plus haut' }).click();
  assert.equal(await page.evaluate(() => window.textFocus.length), 0);
  await sheet.getByRole('textbox', { name: 'Nom' }).fill('Galettes de riz');
  await sheet.getByRole('button', { name: 'C’est bon' }).click();
  await sheet.waitFor({ state: 'detached' });
  const done = (await state()).products.find((p) => p.barcode === UNKNOWN);
  assert.equal(done.incompleteSince, undefined);
  assert.equal(done.minimum, 2);
  assert.equal(done.category?.key, 'feculents');
  log('completion sheet: category by icon, threshold by stepper, no focus on open');

  // « C'est un produit que j'ai déjà »: the set-aside code joins an existing product.
  const tomatoes = await stock('tomates');
  await page.locator('.incomplete-item').filter({ hasText: '3270190008217' }).click();
  await sheet.getByRole('button', { name: 'C’est un produit que j’ai déjà' }).click();
  await page.locator('dialog[open] .merge-item').filter({ hasText: 'Tomates pelées' }).click();
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  const merged = await state();
  assert(!merged.products.some((p) => p.incompleteSince));
  const target = merged.products.find((p) => p.id === 'tomates');
  // Phase 4: the chosen product keeps its own code and gains the new one.
  assert.equal(target.barcode, '8005110170102');
  assert.deepEqual(target.barcodes, ['3270190008217']);
  assert.equal(target.quantity, tomatoes);
  assert.equal(await page.locator('.incomplete-box').count(), 0);
  log('merge: « Tomates pelées » keeps its code and gains the new one, the box is empty');
  // Both packagings are now recognised as the same product: one group, ×2.
  await nav.getByRole('button', { name: 'Scanner' }).click();
  await page.locator('.cam-hint').waitFor();
  await page.getByRole('button', { name: 'Ajout', exact: true }).click();
  const both = await stock('tomates');
  await present(TOMATES);
  await present('3270190008217');
  await until('tomates', both + 2);
  await toast.getByRole('button', { name: /Quantité de ce scan : 2/ }).waitFor();
  log('old and new codes of « Tomates pelées » counted on the same product (×2)');

  // activeElement was never a text field during the session (the name was typed afterwards).
  const focus = await page.evaluate(() => window.textFocus);
  assert.deepEqual(focus.slice(0, -1), [], 'no text field focused during the session');
  assert.deepEqual(errors, []);
  log('PASS: criteria 1–6 on', engine);
} finally {
  await browser?.close();
  server.kill();
}
