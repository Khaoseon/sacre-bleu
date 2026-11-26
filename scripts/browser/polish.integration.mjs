import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = 'http://127.0.0.1:5191';
const output = 'test-results/polish';
const server = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5191', '--strictPort'],
  { stdio: 'pipe', windowsHide: true },
);
let browser;
try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(origin)).ok) break;
    } catch {}
    assert(i < 80 && server.exitCode === null, 'Local Vite starts');
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await mkdir(output, { recursive: true });
  {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const nav = page.locator('.tabbar');
    const shopping = page.locator('.app-main > div.page');
    const dialog = page.locator('dialog[open]');
    const row = (name) =>
      shopping.locator('.shopping-row').filter({ has: page.getByText(name, { exact: true }) });
    const data = () => page.evaluate(() => window.fixture.state());
    const selected = () => nav.locator('[aria-current=page] > span:not(.badge)').innerText();
    const shot = (name) => page.screenshot({ path: `${output}/${name}.png` });
    const cdp = await context.newCDPSession(page);
    async function swipe(x, endX, y, endY = y, cancel = false, multiple = false) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y, id: 1 }],
      });
      for (let i = 1; i <= 8; i++) {
        const points = [{ x: x + ((endX - x) * i) / 8, y: y + ((endY - y) * i) / 8, id: 1 }];
        if (multiple) points.push({ x: points[0].x + 10, y: points[0].y + 10, id: 2 });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points });
      }
      await cdp.send('Input.dispatchTouchEvent', {
        type: cancel ? 'touchCancel' : 'touchEnd',
        touchPoints: [],
      });
      // Wait for the native gesture and React reveal state to settle on slower runners.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    }
    await page.goto(`${origin}/scripts/browser/polish-harness.html`);
    await nav.locator('button').nth(2).click();
    const tuna = row('Thon au naturel');
    await tuna.getByRole('checkbox').click();
    assert.equal((await data()).shopping.find((i) => i.id === 's-thon').checked, true);
    assert.equal(await tuna.getByRole('checkbox').getAttribute('aria-checked'), 'true');
    assert.equal(
      await tuna.locator('.check-item').evaluate((el) => getComputedStyle(el, '::before').content),
      'none',
    );
    const box = await tuna.boundingBox();
    const y = box.y + 35;
    await swipe(250, 234, y); // Short gesture cannot reveal or mutate.
    assert.equal(await shopping.locator('.revealed').count(), 0);
    await swipe(250, 170, y, y + 100); // Vertical scroll remains native.
    assert.equal(await shopping.locator('.revealed').count(), 0);
    await swipe(250, 130, y, y, true); // Cancellation restores the closed row.
    assert.equal(await shopping.locator('.revealed').count(), 0);
    await swipe(250, 130, y, y, false, true);
    assert.equal(await shopping.locator('.revealed').count(), 0);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await page.evaluate(() => window.scrollTo(0, 0));
    // Start the deliberate reveal in a fresh fixture, outside scroll/pinch arbitration.
    await page.reload();
    await nav.locator('button').nth(2).click();
    await tuna.getByRole('checkbox').click();
    const currentBox = await tuna.boundingBox();
    await swipe(250, 130, currentBox.y + 35);
    assert.equal(await selected(), 'Courses');
    await shopping.locator('.revealed').waitFor();
    assert.equal(await shopping.locator('.revealed').count(), 1);
    assert.equal((await data()).shopping.length, 2, 'Swipe alone never deletes');
    await shot('shopping-revealed-375');
    await shopping.locator('.revealed .swipe-delete').click();
    await page.locator('.shopping-undo').waitFor();
    assert.equal((await data()).shopping.length, 1);
    await shot('shopping-undo-375');
    await page
      .locator('.shopping-undo')
      .getByRole('button', { name: 'Annuler', exact: true })
      .click();
    assert.equal((await data()).shopping.find((i) => i.productId === 'thon').checked, false);
    assert.equal((await data()).shopping.find((i) => i.productId === 'thon').quantity, 2);
    // Keyboard-only alternative: options, delete, focus moves to Undo, then restores.
    await tuna.locator('summary').focus();
    await page.keyboard.press('Enter');
    const deleteButton = tuna.getByRole('button', {
      name: 'Supprimer Thon au naturel des courses',
    });
    await deleteButton.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Annuler', exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: 'Annuler', exact: true })
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await page.keyboard.press('Enter');
    await tuna.getByRole('checkbox').click();
    assert.equal((await data()).shopping.find((i) => i.productId === 'thon').checked, true);
    await tuna.getByRole('checkbox').click();
    assert.equal((await data()).shopping.find((i) => i.productId === 'thon').checked, false);
    // Scans never change manual shopping (phase 1 of the redesign).
    await nav.locator('button').nth(1).click();
    await page.getByRole('button', { name: 'Saisir un code', exact: true }).click();
    await page.getByRole('textbox', { name: 'Code-barres' }).fill('3019081234560');
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await page.getByTestId('scan-toast').getByText('Ajouté · stock 1').waitFor();
    assert.equal((await data()).shopping.find((i) => i.productId === 'thon').quantity, 2);
    assert.equal((await data()).products.find((p) => p.id === 'thon').quantity, 1);
    await nav.locator('button').nth(2).click();
    await page.clock.install();
    await row('Éponges').locator('summary').click();
    await row('Éponges').getByRole('button', { name: 'Supprimer Éponges des courses' }).click();
    await page.locator('.shopping-undo').waitFor();
    await page.clock.fastForward(9000);
    assert.equal(await page.locator('.shopping-undo').count(), 1, 'Keyboard focus pauses expiry');
    await page.locator('.shopping-entry input').focus();
    await page.mouse.move(0, 0);
    await page.clock.fastForward(9000);
    assert.equal(await page.locator('.shopping-undo').count(), 0, 'Unfocused Undo expires');
    await page.reload();
    // Real store with isolated synthetic transport: no successful UI before writes.
    await page.evaluate(() => localStorage.removeItem('app-reserve.language.v1'));
    await page.goto(`${origin}/scripts/browser/polish-harness.html?shared`);
    // Nothing about sync while all is well.
    assert.equal(await page.locator('.pill').count(), 0);
    await nav.locator('button').nth(0).click();
    await page.getByRole('button', { name: 'Détails de Penne rigate' }).click();
    assert.equal(
      await dialog.locator('.sync-message').count(),
      0,
      'No success recovery banner in details',
    );
    await shot('shared-detail-375');
    await dialog.getByRole('button', { name: 'Fermer', exact: true }).click();
    await page.evaluate(() => window.polish.online(false));
    await page.locator('.pill[data-kind=offline]:visible').waitFor();
    await shot('shared-offline-375');
    await page.evaluate(() => window.polish.online(true));
    await nav.locator('button').nth(2).click();
    await page.evaluate(() => window.polish.hold());
    await tuna.getByRole('checkbox').click();
    assert.equal(await tuna.getByRole('checkbox').getAttribute('aria-checked'), 'false');
    await page.evaluate(() => window.polish.finish());
    await page.waitForFunction(() => document.querySelector('.shopping-row.checked'));
    await tuna.locator('summary').click();
    await page.evaluate(() => window.polish.hold());
    await tuna.getByRole('button', { name: 'Supprimer Thon au naturel des courses' }).click();
    assert.equal(await tuna.count(), 1);
    assert.equal(await page.locator('.shopping-undo').count(), 0);
    await page.evaluate(() => window.polish.finish());
    await page.locator('.shopping-undo').waitFor();
    assert(
      await page
        .getByText('Annuler remet l’article dans la liste à acheter.', { exact: true })
        .isVisible(),
    );
    assert.equal(await tuna.count(), 0);
    // An addition after deletion must accumulate, never be overwritten by Undo.
    await page.evaluate(() => window.polish.store.addShopping('Thon au naturel', 3, 'thon'));
    await page.getByRole('button', { name: 'Annuler', exact: true }).click();
    await page.waitForFunction(() =>
      window.polish.snapshot().shopping.some((i) => i.name === 'Thon au naturel' && !i.checked),
    );
    const restored = await page.evaluate(() =>
      window.polish.snapshot().shopping.find((i) => i.name === 'Thon au naturel'),
    );
    assert.equal(restored.quantity, 5);
    assert.equal(restored.product_id, 'thon');
    // Definite rejection retains the row; uncertain deletion exposes the exact retry.
    await page.evaluate(() => window.polish.fail('rejected'));
    await tuna.locator('summary').click();
    await tuna.getByRole('button', { name: 'Supprimer Thon au naturel des courses' }).click();
    await page.locator('.toast.error').waitFor();
    assert.equal(await tuna.count(), 1);
    await page.evaluate(() => window.polish.fail('uncertain'));
    await tuna.getByRole('button', { name: 'Supprimer Thon au naturel des courses' }).click();
    await page.locator('.pill[data-kind=uncertain]:visible').click();
    await dialog.getByRole('button', { name: 'Reprendre la demande', exact: true }).waitFor();
    assert.equal(await tuna.count(), 1);
    await shot('shared-recovery-375');
    await page.evaluate(() => window.polish.fail('none'));
    await dialog.getByRole('button', { name: 'Reprendre la demande', exact: true }).click();
    await tuna.waitFor({ state: 'detached' });
    for (const [width, height] of [
      [320, 568],
      [430, 932],
      [812, 375],
      [900, 932],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(`${origin}/scripts/browser/polish-harness.html`);
      for (const index of [0, 2, 1]) {
        await nav.locator('button').nth(index).click();
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          `${width} no horizontal overflow`,
        );
      }
      // Chrome's fake permission UI may let the scanner open the camera by itself.
      await page.locator('.cam-target, .cam-placeholder button').first().waitFor();
      if (!(await page.locator('.cam-target').count()))
        await page.locator('.cam-placeholder button').click();
      await page.locator('.cam-target').waitFor();
      const camera = await page.locator('.cam').boundingBox();
      assert(camera.height >= (height < 650 ? 150 : 200));
      await shot(`camera-active-${width}`);
    }
    assert.deepEqual(errors, []);
    console.log(
      'PASS polish: shopping row touch arbitration/cancel/multitouch/scroll, confirmed delete and linked unchecked re-add, concurrent accumulation, scans never touch manual lines, Undo expiry/focus, confirmed writes, pill for offline and uncertain recovery, camera window at 320/430/landscape/desktop.',
    );
  }
} finally {
  await browser?.close();
  server.kill();
}
