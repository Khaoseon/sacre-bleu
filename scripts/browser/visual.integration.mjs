// Phase 3b visual system: both palettes in light and dark, at 320 px. Every visible text
// meets WCAG AA against its effective background, every control is at least 44 px, nothing
// overflows horizontally, no console error. Captures go to test-results/phase3b.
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

const port = engine === 'webkit' ? 5199 : 5198;
const out = resolve('test-results/phase3b');
await mkdir(out, { recursive: true });
const { server, origin } = await startVite(spawn, resolve, port);
const log = (...args) => console.log(`[${engine}]`, ...args);

/** Runs in the page: returns contrast, target and overflow problems of what is visible. */
function audit() {
  const problems = [];
  let texts = 0;
  let targets = 0;
  const parse = (color) => {
    const m = color.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1]
      .split(/[ ,/]+/)
      .filter(Boolean)
      .map(Number);
    return { r, g, b, a };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (top, under) => ({
    r: top.r * top.a + under.r * (1 - top.a),
    g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a),
    a: 1,
  });
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.opacity === '0') return false;
    if (el.closest('[hidden],[inert],.sr-only,[aria-hidden="true"]')) return false;
    return r.bottom > 0 && r.top < innerHeight;
  };
  // Effective background: the first opaque layer up the tree (null over the camera image).
  const background = (el) => {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      if (node.tagName === 'VIDEO') return null;
      const s = getComputedStyle(node);
      if (node.classList?.contains('cam') && !layers.some((l) => l.a === 1)) return null;
      const c = parse(s.backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a === 1) break;
      }
    }
    if (!layers.length || layers.at(-1).a < 1)
      layers.push(parse(getComputedStyle(document.body).backgroundColor));
    return layers.reduceRight((under, top) => blend(top, under));
  };
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (own) {
      const s = getComputedStyle(el);
      const fg = parse(s.color);
      const bg = background(el);
      if (fg && bg) {
        texts++;
        const color = blend(fg, bg);
        const [hi, lo] = [lum(color), lum(bg)].sort((a, b) => b - a);
        const ratio = (hi + 0.05) / (lo + 0.05);
        const size = parseFloat(s.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 600);
        const disabled = el.closest(':disabled,[aria-disabled="true"]');
        if (!disabled && ratio < (large ? 3 : 4.5))
          problems.push(`contrast ${ratio.toFixed(2)} "${el.textContent.trim().slice(0, 40)}"`);
      }
    }
    const interactive = el.matches(
      'button, a[href], select, summary, input:not([type=checkbox]):not([type=radio]):not([type=file]), [role=checkbox], label:has(> input[type=checkbox]), label:has(> input[type=radio])',
    );
    // Links inside running text are exempt (WCAG 2.5.8 inline exception).
    if (interactive && !el.matches('p a, small a, li a')) {
      targets++;
      const r = el.getBoundingClientRect();
      if (Math.min(r.width, r.height) < 43.5)
        problems.push(
          `target ${Math.round(r.width)}×${Math.round(r.height)} ${el.tagName} "${(el.getAttribute('aria-label') || el.textContent).trim().slice(0, 30)}"`,
        );
    }
  }
  if (document.documentElement.scrollWidth > innerWidth)
    problems.push(`overflow ${document.documentElement.scrollWidth} > ${innerWidth}`);
  const sheet = document.querySelector('dialog[open]');
  if (sheet && sheet.scrollWidth > sheet.clientWidth + 1)
    problems.push(`sheet overflow ${sheet.scrollWidth} > ${sheet.clientWidth}`);
  return { problems, texts, targets };
}

let browser;
try {
  browser = await launch({ args: cameraLaunchArgs });
  const all = [];
  const counted = { texts: 0, targets: 0 };
  for (const palette of ['terracotta', 'bleu'])
    for (const scheme of ['light', 'dark']) {
      const name = `${palette}-${scheme}`;
      const context = await browser.newContext({
        viewport: { width: 320, height: 640 },
        colorScheme: scheme,
        reducedMotion: 'reduce',
        ...cameraContextOptions,
      });
      await context.addInitScript(
        (value) => localStorage.setItem('app-reserve.palette.v1', value),
        palette,
      );
      await installCamera(context, origin);
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.goto(origin + '/scripts/browser/core-mobile-harness.html');
      const check = async (screen) => {
        await page.waitForTimeout(150);
        const { problems, texts, targets } = await page.evaluate(audit);
        counted.texts += texts;
        counted.targets += targets;
        for (const p of problems) all.push(`${name} ${screen}: ${p}`);
      };
      // Scanner, with a confirmed toast and the ×N chooser.
      await page.locator('.cam-hint').waitFor();
      await page.evaluate(() => (window.fixtureBarcode = '8076802085738'));
      await page
        .getByTestId('scan-toast')
        .getByText(/Ajouté · stock/)
        .waitFor();
      await page.evaluate(() => (window.fixtureBarcode = null));
      await check('scanner');
      await page.screenshot({ path: `${out}/scanner-${name}-${engine}.png` });
      await page.getByRole('button', { name: /Quantité de ce scan/ }).click();
      await check('scanner ×N');
      await page.getByRole('button', { name: 'Retrait', exact: true }).click();
      await page.evaluate(() => (window.fixtureBarcode = '5011157880105'));
      await page
        .getByTestId('scan-toast')
        .getByText(/Retiré · stock/)
        .waitFor();
      await page.evaluate(() => (window.fixtureBarcode = null));
      await check('scanner retrait');
      await page.screenshot({ path: `${out}/scanner-retrait-${name}-${engine}.png` });
      await page.evaluate(() => (window.fixtureBarcode = '3760123450010'));
      await page
        .getByTestId('scan-toast')
        .getByText('Code inconnu · rien n’a été retiré')
        .waitFor();
      await page.evaluate(() => (window.fixtureBarcode = null));
      await check('scanner inconnu');
      await page.getByTestId('scan-toast').getByRole('button', { name: 'À compléter' }).click();
      await page.getByRole('button', { name: /Récapitulatif de la session/ }).click();
      await check('récapitulatif');
      await page.locator('dialog[open]').getByRole('button', { name: 'Reprendre le scan' }).click();
      const nav = page.getByRole('navigation', { name: 'Navigation principale' });
      await nav.getByRole('button', { name: /^Stock/ }).click();
      await page.locator('.incomplete-item').first().waitFor();
      await check('stock');
      await page.screenshot({ path: `${out}/stock-${name}-${engine}.png` });
      await page.locator('.incomplete-item').first().click();
      await check('à compléter');
      await page.screenshot({ path: `${out}/complete-${name}-${engine}.png`, fullPage: true });
      await page.keyboard.press('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      await nav.getByRole('button', { name: /^Courses/ }).click();
      await check('courses');
      // Phase 4: a checked line, the line editor, store mode, « Ranger les courses ».
      await page.getByRole('checkbox', { name: 'Cocher Riz basmati' }).click();
      await page.getByRole('checkbox', { name: 'Décocher Riz basmati' }).waitFor();
      await page.getByRole('button', { name: /^Quantité de Pois chiches/ }).click();
      await check('courses cochée et éditeur');
      await page.screenshot({ path: `${out}/courses-${name}-${engine}.png` });
      await page.getByRole('button', { name: /Mode magasin/ }).click();
      await check('mode magasin');
      await page.getByRole('button', { name: /Mode magasin/ }).click();
      await page.getByRole('button', { name: /Ranger les courses/ }).click();
      await page.getByRole('heading', { name: 'Ranger les courses' }).waitFor();
      await check('ranger');
      await page.screenshot({ path: `${out}/ranger-${name}-${engine}.png` });
      await page.getByRole('button', { name: 'Pas trouvé' }).click();
      await check('ranger pas trouvé');
      await page.getByRole('button', { name: 'Courses', exact: true }).first().click();
      await nav.getByRole('button', { name: /^Stock/ }).click();
      await page.getByRole('button', { name: 'Fiche de Riz basmati' }).click();
      await page.locator('dialog[open]').waitFor();
      await check('fiche produit');
      await page.screenshot({ path: `${out}/fiche-${name}-${engine}.png`, fullPage: true });
      await page.keyboard.press('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      await page.getByRole('button', { name: /Fixer la quantité de Riz basmati/ }).click();
      await check('fixer à N');
      await page.keyboard.press('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      await page.getByRole('button', { name: /^Sous le seuil/ }).click();
      await check('stock sous le seuil');
      await page.getByRole('button', { name: /^Sous le seuil/ }).click();
      await page
        .getByRole('searchbox')
        .or(page.getByRole('textbox', { name: 'Rechercher un produit' }))
        .fill('Citrons');
      await check('recherche qui crée');
      await page.getByRole('textbox', { name: 'Rechercher un produit' }).fill('');
      await page.getByRole('button', { name: 'Réglages' }).click();
      await check('réglages');
      await page.getByRole('button', { name: /Diagnostic/ }).click();
      await check('diagnostic');
      if (errors.length) all.push(`${name}: console ${errors.join(' | ')}`);
      log(name, 'audited');
      await context.close();
    }
  assert.deepEqual(all, [], all.join('\n'));
  assert(counted.texts > 300 && counted.targets > 200, JSON.stringify(counted));
  log(`checked ${counted.texts} texts and ${counted.targets} controls`);
  log(
    'PASS: two palettes × light/dark at 320 px — AA contrast, 44 px targets, no overflow, no console error',
  );
} finally {
  await browser?.close();
  server.kill();
}
