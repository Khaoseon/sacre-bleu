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
  await page.goto(origin + '/scripts/browser/core-mobile-harness.html?page=courses');
  const nav = page.getByRole('navigation', { name: /^(Navigation principale|Main navigation)$/ });
  const shopping = page.locator('.screen-courses');
  const state = () => page.evaluate(() => window.fixture.state());
  const fits = async () =>
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const line = (name, nth = 0) =>
    shopping
      .locator('.line')
      .filter({ has: page.locator('.line-text strong', { hasText: name }) })
      .nth(nth);
  const settled = () =>
    page.waitForFunction(() => !document.querySelector('.screen-courses [aria-busy="true"]'));
  const entry = shopping.getByRole('textbox', { name: 'Ajouter un article' });
  // One field: catalogue suggestions first (linked line), accumulation on the same line.
  await entry.fill('barilla');
  await shopping.locator('.suggestion').filter({ hasText: 'Penne rigate' }).click();
  await page.waitForFunction(() =>
    window.fixture.state().shopping.some((i) => i.productId === 'pates'),
  );
  assert.equal(await entry.inputValue(), '', 'The field empties after a confirmed addition');
  await entry.fill('8076802085738');
  await shopping.locator('.suggestion').filter({ hasText: 'déjà dans la liste · +1' }).click();
  await page.waitForFunction(
    () => window.fixture.state().shopping.find((i) => i.productId === 'pates')?.quantity === 2,
  );
  assert.equal((await state()).shopping.filter((i) => i.productId === 'pates').length, 1);
  // The same words as a free item stay a separate, free line.
  await entry.fill('Penne rigate');
  await shopping.locator('.suggestion.free').click();
  await page.waitForFunction(
    () => window.fixture.state().shopping.filter((i) => i.name === 'Penne rigate').length === 2,
  );
  // Checking never changes quantities; the editor changes them.
  await line('Penne rigate').getByRole('checkbox', { name: 'Cocher Penne rigate' }).click();
  await settled();
  assert.equal((await state()).shopping.find((i) => i.productId === 'pates').quantity, 2);
  await line('Penne rigate').getByRole('checkbox', { name: 'Décocher Penne rigate' }).click();
  await settled();
  const linked = shopping.locator('.line').filter({ hasText: 'Barilla · 500 g' });
  await linked.getByRole('button', { name: /^Quantité de Penne rigate/ }).click();
  await shopping.getByRole('button', { name: 'Un Penne rigate de plus à acheter' }).click();
  await page.waitForFunction(
    () => window.fixture.state().shopping.find((i) => i.productId === 'pates')?.quantity === 3,
  );
  await settled();
  await shopping.getByRole('button', { name: 'Un Penne rigate de moins à acheter' }).click();
  await page.waitForFunction(
    () => window.fixture.state().shopping.find((i) => i.productId === 'pates')?.quantity === 2,
  );
  await linked.getByRole('button', { name: /^Quantité de Penne rigate/ }).click();
  // A refused write never checks a row nor erases the draft.
  await page.evaluate(() => window.fixture.fail('rejected'));
  await linked.getByRole('checkbox').click();
  await page.locator('.toast.error').waitFor();
  assert.equal((await state()).shopping.find((i) => i.productId === 'pates').checked, false);
  assert.equal(await linked.getByRole('checkbox').getAttribute('aria-checked'), 'false');
  await entry.fill('Échec conservé');
  await shopping.locator('.suggestion.free').click();
  await page.locator('.toast.error').waitFor();
  assert.equal(await entry.inputValue(), 'Échec conservé');
  await page.evaluate(() => window.fixture.fail('none'));
  await entry.fill('');
  // « Retirer les articles cochés » lives in the screen menu; the stock never moves.
  const stockBefore = (await state()).products.map((p) => p.quantity);
  await linked.getByRole('checkbox').click();
  await settled();
  await shopping.getByRole('button', { name: 'Options de la liste' }).click();
  await page
    .locator('dialog[open]')
    .getByRole('button', { name: /Retirer les articles cochés sans les ranger \(1\)/ })
    .click();
  await page.waitForFunction(
    () => !window.fixture.state().shopping.some((i) => i.productId === 'pates'),
  );
  assert.deepEqual(
    (await state()).products.map((p) => p.quantity),
    stockBefore,
  );
  // A free line is deleted; an automatic line is ignored until restocked, then re-added.
  await line('Éponges')
    .getByRole('button', { name: /^Quantité de Éponges/ })
    .click();
  await shopping.locator('.line-editor').getByRole('button', { name: 'Supprimer' }).click();
  await page.waitForFunction(
    () => !window.fixture.state().shopping.some((i) => i.name === 'Éponges'),
  );
  assert.equal(
    (await state()).shopping.filter((i) => i.productId === 'riz' && i.automatic).length,
    1,
  );
  await line('Riz basmati')
    .getByRole('button', { name: /^Quantité de Riz basmati/ })
    .click();
  await shopping
    .locator('.line-editor')
    .getByRole('button', { name: 'Ignorer jusqu’au réassort' })
    .click();
  await page.waitForFunction(
    () => !window.fixture.state().shopping.some((i) => i.productId === 'riz'),
  );
  await entry.fill('riz');
  await shopping.locator('.suggestion').filter({ hasText: 'sous le seuil' }).click();
  await page.waitForFunction(
    () => window.fixture.state().shopping.filter((i) => i.productId === 'riz').length === 1,
  );
  await fits();
  // The shopping draft survives a language switch made in Settings (EN labels after).
  await entry.fill('draft');
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await page.getByRole('button', { name: 'Réglages', exact: true }).click();
  await page.getByRole('combobox', { name: 'Langue' }).selectOption('en');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await nav.getByRole('button', { name: /^Shopping/ }).click();
  assert.equal(await shopping.getByRole('textbox', { name: 'Add an item' }).inputValue(), 'draft');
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
  // With Chrome's fake permission UI the scanner may try the camera by itself: an automatic
  // refusal leaves the button without an error; a tap then explains how to allow it.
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
    'PASS shopping: one field with catalogue links and free text, accumulation, check/quantities/delete/ignore and re-add, menu clear without stock change, refused writes keep the row and the draft, 320 px, draft kept across a language switch; camera refusal keeps manual entry without any write.',
  );
} finally {
  await browser?.close();
  server.kill();
}
