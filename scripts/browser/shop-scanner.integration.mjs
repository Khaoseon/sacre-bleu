import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
const origin = 'http://127.0.0.1:5194';
const server = spawn(
  process.execPath,
  [
    resolve('node_modules/vite/bin/vite.js'),
    '--host',
    '127.0.0.1',
    '--port',
    '5194',
    '--strictPort',
  ],
  { stdio: 'pipe', windowsHide: true },
);
let browser;
try {
  for (let n = 0; ; n++) {
    try {
      if ((await fetch(origin)).ok) break;
    } catch {}
    if (n > 50 || server.exitCode !== null) throw Error('Local server failed');
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const page = await browser.newPage({
    viewport: { width: 320, height: 568 },
    permissions: ['camera'],
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/src/scanner/decoder.ts')
      return route.fulfill({
        contentType: 'application/javascript',
        body: 'export function createDecoder(){return {read(){window.fixtureReads=(window.fixtureReads||0)+1;return window.fixtureBarcode||null},dispose(){}}}',
      });
    return route.continue();
  });
  await page.goto(origin + '/scripts/browser/core-mobile-harness.html');
  const nav = page.getByRole('navigation', { name: /^(Navigation principale|Main navigation)$/ });
  const shopping = page.locator('.app-main > div').nth(1);
  const state = () => page.evaluate(() => window.fixture.state());
  const fits = async () =>
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const row = (name) =>
    shopping
      .locator('.shopping-row')
      .filter({ has: page.locator('.shopping-item-name strong', { hasText: name }) });
  await nav.getByRole('button', { name: /^Courses/ }).click();
  const entry = shopping.getByRole('textbox', { name: 'Rechercher ou ajouter un article' });
  await entry.fill('barilla');
  await shopping.getByRole('button', { name: /Penne rigate.*Associer ce produit/ }).click();
  await entry.fill('8076802085738');
  await shopping.getByRole('button', { name: /Penne rigate.*Ajouter un exemplaire/ }).click();
  assert.equal((await state()).shopping.filter((i) => i.productId === 'pates').length, 1);
  assert.equal((await state()).shopping.find((i) => i.productId === 'pates').quantity, 2);
  await entry.fill('Penne rigate');
  await shopping.getByRole('button', { name: 'Ajouter comme article libre', exact: true }).click();
  assert.equal((await state()).shopping.filter((i) => i.name === 'Penne rigate').length, 2);
  const linked = shopping
    .locator('.shopping-row')
    .filter({ has: page.getByText('Barilla · 500 g', { exact: true }) });
  await linked.getByRole('checkbox', { name: 'Cocher Penne rigate', exact: true }).click();
  assert.equal((await state()).shopping.find((i) => i.productId === 'pates').quantity, 2);
  await linked.getByRole('checkbox', { name: 'Décocher Penne rigate', exact: true }).click();
  await linked.locator('summary').click();
  await linked.getByRole('button', { name: 'Ajouter un Penne rigate', exact: true }).click();
  assert.equal((await state()).shopping.find((i) => i.productId === 'pates').quantity, 3);
  await linked.getByRole('button', { name: 'Retirer un Penne rigate', exact: true }).click();
  // A refused write must not check a row or erase the input draft.
  await page.evaluate(() => window.fixture.fail('rejected'));
  await linked.getByRole('checkbox', { name: 'Cocher Penne rigate', exact: true }).click();
  assert.equal((await state()).shopping.find((i) => i.productId === 'pates').checked, false);
  await entry.fill('Échec conservé');
  await shopping.getByRole('button', { name: 'Ajouter comme article libre', exact: true }).click();
  assert.equal(await entry.inputValue(), 'Échec conservé');
  await page.evaluate(() => window.fixture.fail('none'));
  await entry.fill('');
  await linked.getByRole('checkbox', { name: 'Cocher Penne rigate', exact: true }).click();
  await shopping.getByRole('button', { name: /Effacer les articles cochés/ }).click();
  assert.equal((await state()).shopping.filter((i) => i.productId === 'pates').length, 0);
  await row('Éponges').locator('summary').click();
  await row('Éponges').getByRole('button', { name: 'Supprimer Éponges des courses' }).click();
  // A product in alert has its own line; dismissing it makes it a suggestion again.
  assert.equal(
    (await state()).shopping.filter((i) => i.productId === 'riz' && i.automatic).length,
    1,
  );
  await row('Riz basmati').locator('summary').click();
  await row('Riz basmati')
    .getByRole('button', { name: 'Supprimer Riz basmati des courses' })
    .click();
  await page.waitForFunction(
    () => !window.fixture.state().shopping.some((i) => i.productId === 'riz'),
  );
  await shopping.getByRole('button', { name: 'À réapprovisionner', exact: true }).click();
  const dialog = page.locator('dialog[open]');
  assert(
    await dialog
      .getByText('Aucune quantité suggérée sans minimum défini.', { exact: true })
      .isVisible(),
  );
  const rice = dialog.locator('.replenishment-row').filter({ hasText: 'Riz basmati' });
  await rice.getByRole('button', { name: 'Ajouter 1', exact: true }).click();
  assert(await rice.getByRole('button', { name: 'Déjà dans les courses' }).isDisabled());
  assert.equal((await state()).shopping.filter((i) => i.productId === 'riz').length, 1);
  await dialog.getByRole('button', { name: 'Fermer', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await fits();
  // The shopping draft survives a language switch made in Settings (EN labels after).
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await page.getByRole('button', { name: 'Réglages', exact: true }).click();
  await page.getByRole('combobox', { name: 'Langue' }).selectOption('en');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await nav.getByRole('button', { name: /^Shopping/ }).click();
  await shopping.getByRole('textbox', { name: 'Search or add an item' }).fill('draft');
  await fits();
  // Permission failures retain manual entry and never create a stock movement.
  const denied = await browser.newPage({ viewport: { width: 320, height: 568 } });
  await denied.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await denied.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException('fixture denial', 'NotAllowedError');
    };
  });
  await denied.goto(origin + '/scripts/browser/core-mobile-harness.html');
  // With Chrome's fake permission UI the scanner may try the camera by itself.
  const start = denied.getByRole('button', { name: /^(Activer|Reprendre) la caméra$/ });
  await start.waitFor();
  if (!(await denied.locator('.cam-error').count())) await start.click();
  await denied
    .locator('.cam-error')
    .getByText(/Caméra refusée/)
    .waitFor();
  await denied.getByRole('button', { name: 'Saisir un code', exact: true }).click();
  assert(await denied.getByRole('textbox', { name: 'Code-barres' }).isVisible());
  assert.equal(await denied.evaluate(() => window.fixture.requests.length), 0);
  await denied.close();
  assert.deepEqual(errors, []);
  console.log(
    'PASS shopping: explicit links and free text, accumulation, check/quantities/delete/clear, failed persistence, replenishment, 320px controls, draft kept across a language switch; camera refusal keeps manual entry without any write. The scanning session itself is the scanner suite.',
  );
} finally {
  await browser?.close();
  server.kill();
}
