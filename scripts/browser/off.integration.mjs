import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { launch } from './engine.mjs';
const require = createRequire(
  process.env.PLAYWRIGHT_PACKAGE ? resolve(process.env.PLAYWRIGHT_PACKAGE) : import.meta.url,
);

const server = spawn(
  process.execPath,
  [
    resolve('node_modules/vite/bin/vite.js'),
    '--host',
    '127.0.0.1',
    '--port',
    '5188',
    '--strictPort',
  ],
  { stdio: 'pipe', windowsHide: true },
);
try {
  for (let i = 0; ; i++) {
    try {
      const response = await fetch('http://127.0.0.1:5188/scripts/browser/off-harness.html');
      if (response.ok) break;
    } catch {}
    if (i > 50 || server.exitCode !== null) throw new Error('Local test server did not start');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://images.openfoodfacts.org/**', (route) =>
    route.fulfill({ status: 404, body: '' }),
  );
  try {
    await page.goto('http://127.0.0.1:5188/scripts/browser/off-harness.html');
    const state = () => page.evaluate(() => window.fixture.state());
    const toast = page.getByTestId('scan-toast');
    const type = async (code) => {
      await page.getByRole('button', { name: 'Saisir un code', exact: true }).click();
      await page.getByRole('textbox', { name: 'Code-barres' }).fill(code);
      await page.getByRole('button', { name: 'Valider', exact: true }).click();
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
    };
    // A known code never asks Open Food Facts.
    await type('4006381333931');
    await toast.getByText('Ajouté · stock 3').waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    // An unknown code asks OFF; the session goes on while it answers.
    await type('3017620422003');
    await toast.getByText('Recherche sur Open Food Facts…').waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls), ['3017620422003']);
    await type('4006381333931');
    await toast.getByText('Ajouté · stock 4').waitFor();
    await page.evaluate(() => window.finishLookup());
    await page.waitForFunction(() =>
      window.fixture.state().products.some((p) => p.barcode === '3017620422003'),
    );
    const named = (await state()).products.find((p) => p.barcode === '3017620422003');
    assert.equal(named.name, 'Nom proposé');
    assert.equal(named.brand, 'Marque proposée');
    assert.equal(named.size, 750);
    assert.equal(named.quantity, 1);
    assert(named.incompleteSince);
    assert.match(named.external.imageUrl, /images\.openfoodfacts\.org/);
    // Missing from OFF: created without a name, the sheet asks OFF again and allows typing.
    await type('3270190008217');
    await page.evaluate(() => window.finishLookup('missing'));
    await page.waitForFunction(() =>
      window.fixture.state().products.some((p) => p.barcode === '3270190008217'),
    );
    assert.equal((await state()).products.find((p) => p.barcode === '3270190008217').name, '');
    await page
      .getByRole('navigation')
      .getByRole('button', { name: /^Stock/ })
      .click();
    await page.locator('.incomplete-item').filter({ hasText: '3270190008217' }).click();
    await page.waitForFunction(() => window.calls.length === 3);
    await page.evaluate(() => window.finishLookup('missing'));
    await page.getByText('Produit absent d’Open Food Facts. Donnez-lui un nom.').waitFor();
    await page.getByRole('textbox', { name: 'Nom' }).fill('Saisie pendant panne');
    assert.equal(
      await page.getByRole('textbox', { name: 'Nom' }).inputValue(),
      'Saisie pendant panne',
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.setViewportSize({ width: 320, height: 740 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );

    assert.deepEqual(errors, []);
    console.log(
      'PASS browser: catalogue codes never reach OFF; an unknown code is named from OFF while the session goes on; missing codes created without name, asked again in the completion sheet; 390/320px.',
    );
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
}
