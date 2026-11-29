// Phase 4 acceptance on the in-memory reserve (Chromium and WebKit): Courses by category with
// authors, checking without stock, store mode (Wake Lock), « Ranger les courses » with its
// pending, lost-answer and refusal paths, Stock by category with « Fixer à N », thresholds
// and codes from the single product sheet, the search that creates, and the app without a
// camera. Every success asserted on screen is also checked in the fixture's server state.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { engine, launch } from './engine.mjs';
import { startVite } from './camera-fixture.mjs';

const port = engine === 'webkit' ? 5203 : 5202;
const out = resolve('test-results/phase4');
await mkdir(out, { recursive: true });
const { server, origin } = await startVite(spawn, resolve, port);
const log = (...args) => console.log(`[${engine}]`, ...args);
let browser;
try {
  browser = await launch();
  const context = await browser.newContext({
    viewport: { width: 375, height: 740 },
    reducedMotion: 'reduce',
  });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  // A recording Wake Lock: the store mode must request it on Courses and release it elsewhere.
  await context.addInitScript(() => {
    window.wakeLog = [];
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async (type) => {
          window.wakeLog.push('request');
          const sentinel = new EventTarget();
          sentinel.type = type;
          sentinel.released = false;
          sentinel.release = async () => {
            if (sentinel.released) return;
            sentinel.released = true;
            window.wakeLog.push('release');
            sentinel.dispatchEvent(new Event('release'));
          };
          return sentinel;
        },
      },
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const state = () => page.evaluate(() => window.fixture.state());
  const stock = async (id) => (await state()).products.find((p) => p.id === id).quantity;
  const nav = page.getByRole('navigation', { name: 'Navigation principale' });
  const courses = page.locator('.screen-courses');
  const line = (name) =>
    courses.locator('.line').filter({ has: page.locator('.line-text strong', { hasText: name }) });
  const dialog = page.locator('dialog[open]');

  await page.goto(`${origin}/scripts/browser/phase4-harness.html?page=courses`);
  await courses.getByRole('heading', { name: 'Courses', exact: true }).waitFor();

  // 9. Groups in the order of the reserve, « Sans catégorie » last; reasons and authors.
  const groups = await courses.locator('.list-groups > .group .group-head h2').allInnerTexts();
  assert.deepEqual(groups, [
    'Pâtes, riz et féculents',
    'Légumineuses',
    'Conserves et bocaux',
    'Hygiène et beauté',
    'Sans catégorie',
  ]);
  assert.match(await line('Riz basmati').innerText(), /auto\s*stock 2 · seuil 3/);
  const paper = line('Papier toilette');
  assert.equal(await paper.locator('.avatar').innerText(), 'L');
  assert.equal(await paper.locator('.avatar').getAttribute('data-mine'), 'true');
  assert.match(await paper.innerText(), /ajouté par Léa/);
  assert.equal(await line('Citrons').locator('.avatar').innerText(), 'S');
  assert.match(await line('Citrons').innerText(), /ajouté par Sam/);
  assert.equal(
    await line('Thon au naturel').locator('.avatar').count(),
    0,
    'Older line: no author',
  );
  log('courses: groups in reserve order, reasons, author initials');

  // 5, 9. Checking waits for its receipt and never changes stock.
  const before = await state();
  await page.evaluate(() => window.fixture.hold());
  await line('Éponges').getByRole('checkbox').click();
  await page.waitForFunction(() => document.querySelector('.line[aria-busy="true"]'));
  assert.equal(await line('Éponges').getByRole('checkbox').getAttribute('aria-checked'), 'false');
  await page.evaluate(() => window.fixture.finish());
  await line('Éponges').getByRole('checkbox', { checked: true }).waitFor();
  const sans = courses.locator('.group').filter({ hasText: 'Sans catégorie' });
  assert.deepEqual(await sans.locator('.line-text strong').allInnerTexts(), ['Citrons', 'Éponges']);
  await line('Riz basmati').getByRole('checkbox').click();
  await line('Riz basmati').getByRole('checkbox', { checked: true }).waitFor();
  await line('Riz basmati').getByRole('checkbox').click();
  await line('Riz basmati').getByRole('checkbox', { checked: false }).waitFor();
  const after = await state();
  assert.deepEqual(
    after.products.map((p) => [p.id, p.quantity]),
    before.products.map((p) => [p.id, p.quantity]),
    'Checking and unchecking left every stock unchanged',
  );
  log('courses: checking waits for the receipt, sinks the line, never moves stock');

  // Line editor: quantity, free item category, keyboard equivalent of the swipe.
  await line('Citrons')
    .getByRole('button', { name: /^Quantité de Citrons/ })
    .click();
  await courses.getByRole('button', { name: 'Un Citrons de plus à acheter' }).click();
  await page.waitForFunction(
    () => window.fixture.state().shopping.find((i) => i.name === 'Citrons')?.quantity === 4,
  );
  await courses.getByRole('combobox', { name: 'Catégorie de Citrons' }).selectOption({
    label: 'Fruits et légumes',
  });
  await courses.locator('.group').filter({ hasText: 'Fruits et légumes' }).waitFor();
  await line('Papier toilette')
    .getByRole('button', { name: /^Quantité de Papier/ })
    .click();
  await courses.locator('.line-editor').getByRole('button', { name: 'Supprimer' }).click();
  await page.getByRole('status').filter({ hasText: 'Article supprimé.' }).waitFor();
  await page.locator('.toast').getByRole('button', { name: 'Annuler' }).click();
  await line('Papier toilette').waitFor();
  log('courses: quantity, category and deletion with undo from the line editor');

  // 9. Store mode keeps the screen on while the list is shown.
  await courses.getByRole('button', { name: /Mode magasin/ }).click();
  await page.waitForFunction(() => window.wakeLog.join() === 'request');
  assert.match(
    await courses.locator('.store-mode').innerText(),
    /Écran allumé tant que la liste est affichée/,
  );
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await page.waitForFunction(() => window.wakeLog.join() === 'request,release');
  await nav.getByRole('button', { name: /^Courses/ }).click();
  await page.waitForFunction(() => window.wakeLog.join() === 'request,release,request');
  await courses.getByRole('button', { name: /Mode magasin/ }).click();
  await page.waitForFunction(() => window.wakeLog.at(-1) === 'release');
  log('store mode: Wake Lock requested on Courses, released elsewhere and when turned off');

  // 6. « Ranger les courses »: pending until the receipt, then the toast.
  await line('Riz basmati').getByRole('checkbox').click();
  await line('Riz basmati').getByRole('checkbox', { checked: true }).waitFor();
  await line('Tomates pelées').getByRole('checkbox').click();
  await line('Tomates pelées').getByRole('checkbox', { checked: true }).waitFor();
  await page.getByRole('button', { name: /Ranger les courses/ }).click();
  const putaway = page.locator('.putaway-page');
  await putaway.getByRole('heading', { name: 'Ranger les courses' }).waitFor();
  const rizRow = putaway.locator('.putaway-row').filter({ hasText: 'Riz basmati' });
  await rizRow.getByRole('button', { name: 'Un Riz basmati de plus à ranger' }).click();
  assert.match(await rizRow.innerText(), /Stock 2 → 4/);
  const tomatoRow = putaway.locator('.putaway-row').filter({ hasText: 'Tomates pelées' });
  await tomatoRow.getByRole('button', { name: 'Pas trouvé' }).click();
  assert.match(await tomatoRow.innerText(), /Pas trouvé · reste dans la liste/);
  const riz = await stock('riz');
  const tomates = await stock('tomates');
  await page.evaluate(() => window.fixture.hold());
  await putaway.getByRole('button', { name: 'Ranger 1 produit' }).click();
  await putaway.getByRole('button', { name: /Rangement…/ }).waitFor();
  assert(await putaway.getByRole('button', { name: /Rangement…/ }).isDisabled());
  assert.equal(await page.getByText(/produit rangé/).count(), 0, 'No success before the receipt');
  assert.equal(await stock('riz'), riz, 'Nothing written yet');
  await page.screenshot({ path: `${out}/rangement-${engine}.png` });
  await page.evaluate(() => window.fixture.finish());
  await page.getByRole('status').filter({ hasText: '1 produit rangé · stock à jour' }).waitFor();
  const stored = await state();
  assert.equal(stored.products.find((p) => p.id === 'riz').quantity, riz + 2);
  assert.equal(stored.products.find((p) => p.id === 'tomates').quantity, tomates);
  const tomatoLine = stored.shopping.find((i) => i.productId === 'tomates');
  assert.equal(tomatoLine.checked, false, '« Pas trouvé » stays in the list, unchecked');
  assert.equal(
    (await page.evaluate(() => window.fixture.requests)).filter((r) => r.action === 'put_away')
      .length,
    1,
    'One transaction',
  );
  log('put away: « Rangement… », then the toast and the stock at the receipt only');

  // 6. A lost answer stays « à vérifier » and ends with the replayed receipt, never doubled.
  await line('Pois chiches').getByRole('checkbox').click();
  await line('Pois chiches').getByRole('checkbox', { checked: true }).waitFor();
  await page.getByRole('button', { name: /Ranger les courses/ }).click();
  const pois = await stock('pois');
  await page.evaluate(() => window.fixture.fail('uncertain'));
  await putaway.getByRole('button', { name: 'Ranger 1 produit' }).click();
  await putaway
    .getByText('Réponse interrompue : vérification automatique, sans rien doubler.')
    .waitFor();
  assert(await putaway.getByRole('button', { name: /Rangement…/ }).isDisabled());
  assert.equal(await stock('pois'), pois);
  await page.evaluate(() => window.fixture.fail('none'));
  await page.evaluate(() => window.fixture.store.resume());
  await page.getByRole('status').filter({ hasText: '1 produit rangé · stock à jour' }).waitFor();
  assert.equal(await stock('pois'), pois + 2);
  const replays = (await page.evaluate(() => window.fixture.requests)).filter(
    (r) => r.action === 'put_away',
  );
  assert.equal(replays.at(-1).id, replays.at(-2).id, 'Replayed with the same key');
  log('put away: lost answer replayed with the same key, stock entered once');

  // 6. A refusal leaves the screen as it was, quantities kept.
  await line('Thon au naturel').getByRole('checkbox').click();
  await line('Thon au naturel').getByRole('checkbox', { checked: true }).waitFor();
  await page.getByRole('button', { name: /Ranger les courses/ }).click();
  const thonRow = putaway.locator('.putaway-row').filter({ hasText: 'Thon au naturel' });
  await thonRow.getByRole('button', { name: 'Un Thon au naturel de plus à ranger' }).click();
  const thon = await stock('thon');
  await page.evaluate(() => window.fixture.fail('rejected'));
  await putaway.getByRole('button', { name: 'Ranger 1 produit' }).click();
  await putaway.locator('.putaway-error').waitFor();
  assert.match(await thonRow.innerText(), /Stock 0 → 3/, 'Quantity kept after the refusal');
  assert.equal(await stock('thon'), thon);
  await page.evaluate(() => window.fixture.fail('none'));
  await putaway.getByRole('button', { name: 'Ranger 1 produit' }).click();
  await page.getByRole('status').filter({ hasText: '1 produit rangé · stock à jour' }).waitFor();
  assert.equal(await stock('thon'), thon + 3);
  log('put away: a refusal writes nothing and keeps the quantities');

  // 10. Stock: groups, chips that jump, « Sous le seuil ».
  await nav.getByRole('button', { name: /^Stock/ }).click();
  const stockPage = page.locator('.screen-stock');
  await stockPage.getByRole('heading', { name: 'Stock', exact: true }).waitFor();
  await stockPage.locator('.chips').getByRole('button', { name: 'Conserves et bocaux' }).click();
  await page.waitForFunction(() => document.activeElement?.id?.startsWith('stock-title-'));
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent),
    'Conserves et bocaux',
  );
  await stockPage.getByRole('button', { name: /^Sous le seuil/ }).click();
  const low = await stockPage.locator('.stock-row .stock-text strong').allInnerTexts();
  const inAlert = (await state()).products
    .filter((p) => !p.incompleteSince && p.minimum !== undefined && p.quantity < p.minimum)
    .map((p) => p.name);
  assert.deepEqual([...low].sort(), [...inAlert].sort());
  await stockPage.getByRole('button', { name: /^Sous le seuil/ }).click();
  log('stock: chips jump to their group, « Sous le seuil » filters');

  // 7. « Fixer à N »: a delta in the ± batch, pending beside the confirmed value.
  const penne = stockPage.locator('.stock-row').filter({ hasText: 'Penne rigate' });
  const penneStock = await stock('pates');
  await page.evaluate(() => window.fixture.hold());
  await penne.getByRole('button', { name: /Fixer la quantité de Penne rigate/ }).click();
  await dialog.getByRole('button', { name: '7', exact: true }).click();
  await dialog.getByRole('button', { name: 'Fixer à 7' }).click();
  await dialog.waitFor({ state: 'detached' });
  await penne
    .locator('.quantity-state')
    .filter({ hasText: `+${7 - penneStock}` })
    .waitFor();
  assert.equal(
    await penne.locator('.quantity-value > span').first().innerText(),
    String(penneStock),
    'The confirmed value stays until the receipt',
  );
  await page.evaluate(() => window.fixture.finish());
  await page.waitForFunction(
    () => window.fixture.state().products.find((p) => p.id === 'pates').quantity === 7,
  );
  await penne.locator('.quantity-state').waitFor({ state: 'detached' });
  const batch = (await page.evaluate(() => window.fixture.requests)).at(-1);
  assert.deepEqual(batch.payload, { deltas: [{ product_id: 'pates', delta: 7 - penneStock }] });
  log('stock: « Fixer à 7 » sent as one delta, confirmed at the receipt');

  // 8. Threshold from the single sheet: « Envoi… », then the list follows.
  await stockPage.getByRole('button', { name: 'Fiche de Penne rigate' }).click();
  await dialog.getByRole('button', { name: 'Seuil plus haut' }).click();
  for (let i = 0; i < 7; i++) await dialog.getByRole('button', { name: 'Seuil plus haut' }).click();
  await page.evaluate(() => window.fixture.hold());
  await dialog.getByText('Envoi…').waitFor();
  assert.equal((await state()).products.find((p) => p.id === 'pates').minimum, undefined);
  await page.evaluate(() => window.fixture.finish());
  await dialog.getByText('Alerter sous 8').waitFor();
  await page.waitForFunction(
    () => window.fixture.state().products.find((p) => p.id === 'pates').minimum === 8,
  );
  await dialog.getByText('Envoi…').waitFor({ state: 'detached' });
  // Codes: a second code for the other packaging, then removed.
  await dialog.getByRole('textbox', { name: 'Ajouter un code-barres' }).fill('8076809513753');
  await dialog.getByRole('button', { name: 'Ajouter ce code' }).click();
  await dialog.locator('.code-list').getByText('8076809513753').waitFor();
  assert.deepEqual((await state()).products.find((p) => p.id === 'pates').barcodes, [
    '8076809513753',
  ]);
  await dialog.getByRole('button', { name: 'Retirer le code 8076809513753' }).click();
  await dialog.getByRole('button', { name: 'Confirmer le retrait du code 8076809513753' }).click();
  await dialog.locator('.code-list').getByText('8076809513753').waitFor({ state: 'detached' });
  await page.screenshot({ path: `${out}/fiche-${engine}.png` });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await nav.getByRole('button', { name: /^Courses/ }).click();
  await line('Penne rigate').waitFor();
  assert.match(await line('Penne rigate').innerText(), /stock 7 · seuil 8/);
  log('sheet: threshold « Envoi… » then confirmed, the list follows; codes added and removed');
  // A threshold changed just before closing the sheet is sent, never lost.
  await nav.getByRole('button', { name: /^Stock/ }).click();
  await stockPage.getByRole('button', { name: 'Fiche de Lentilles vertes' }).click();
  await dialog.getByRole('button', { name: 'Seuil plus haut' }).click();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.waitForFunction(
    () => window.fixture.state().products.find((p) => p.id === 'lentilles').minimum === 1,
  );
  await nav.getByRole('button', { name: /^Courses/ }).click();
  log('sheet: a threshold changed right before closing is still sent');

  // 10. The search that creates: into the stock, or only onto the list.
  await nav.getByRole('button', { name: /^Stock/ }).click();
  const search = stockPage.getByRole('textbox', { name: 'Rechercher un produit' });
  await search.fill('Pamplemousses');
  await stockPage.getByRole('button', { name: 'Ajouter « Pamplemousses » au stock' }).click();
  await dialog.getByRole('heading', { name: 'Nouveau produit' }).waitFor();
  await dialog.getByRole('button', { name: 'Fruits et légumes' }).click();
  await dialog.getByRole('button', { name: 'Créer le produit' }).click();
  await dialog.getByRole('heading', { name: 'Pamplemousses' }).waitFor();
  const created = (await state()).products.find((p) => p.name === 'Pamplemousses');
  assert.equal(created.quantity, 1);
  assert.equal(created.category?.key, 'fruits-legumes');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await search.fill('Kiwis');
  await stockPage.getByRole('button', { name: 'Ajouter « Kiwis » à la liste' }).click();
  await page.waitForFunction(() =>
    window.fixture.state().shopping.some((i) => i.name === 'Kiwis' && !i.productId),
  );
  assert.equal(await search.inputValue(), '');
  log('search: creates a product, or a free line on the list');

  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  await context.close();

  // 12. Without a camera (refused or absent): manual entry, Stock and Courses all work.
  for (const failure of ['NotAllowedError', 'NotFoundError']) {
    const denied = await browser.newContext({ viewport: { width: 320, height: 640 } });
    await denied.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    await denied.addInitScript((name) => {
      const media = {
        getUserMedia: async () => {
          throw new DOMException('fixture camera', name);
        },
        enumerateDevices: async () => [],
      };
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: media });
      // Remembered grant (iOS PWA): the scanner tries to open the camera by itself.
      localStorage.setItem('app-reserve.camera-granted.v1', '1');
    }, failure);
    const p = await denied.newPage();
    p.setDefaultTimeout(10000);
    const pageErrors = [];
    p.on('pageerror', (e) => pageErrors.push(e.message));
    await p.goto(`${origin}/scripts/browser/phase4-harness.html`);
    await p.getByRole('button', { name: /^(Activer|Reprendre) la caméra$/ }).waitFor();
    if (failure === 'NotAllowedError')
      assert.equal(
        await p.locator('.cam-error').count(),
        0,
        'An automatic refusal is not an error',
      );
    else
      await p
        .locator('.cam-error')
        .getByText(/Aucune caméra/)
        .waitFor();
    await p.getByRole('button', { name: 'Saisir un code à la main' }).click();
    await p.getByRole('textbox', { name: 'Code-barres' }).fill('8076802085738');
    await p.getByRole('button', { name: 'Valider', exact: true }).click();
    await p
      .getByTestId('scan-toast')
      .getByText(/Ajouté · stock 4/)
      .waitFor();
    const pnav = p.getByRole('navigation', { name: 'Navigation principale' });
    await pnav.getByRole('button', { name: /^Courses/ }).click();
    const box = p
      .locator('.screen-courses .line')
      .filter({ hasText: 'Citrons' })
      .getByRole('checkbox');
    await box.click();
    await p
      .locator('.screen-courses .line')
      .filter({ hasText: 'Citrons' })
      .getByRole('checkbox', { checked: true })
      .waitFor();
    await pnav.getByRole('button', { name: /^Stock/ }).click();
    await p.locator('.screen-stock .stock-row').first().waitFor();
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(pageErrors, []);
    await denied.close();
  }
  log('no camera: manual entry, Courses and Stock fully usable (refused and absent)');
  log('PASS: phase 4 acceptance on', engine);
} catch (error) {
  // The screen at the failure, for the report (test-results is ignored by Git).
  await browser
    ?.contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: `${out}/failure-${engine}.png` })
    .catch(() => {});
  throw error;
} finally {
  await browser?.close();
  server.kill();
}
