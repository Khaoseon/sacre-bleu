import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { assetPath, options, proxied } from './phone-serve.mjs';
import { phoneDir } from './phone-dir.mjs';

test('aucune écoute publique ou implicite, seulement des IPv4 privées explicites', () => {
  const args = [
    '--host',
    '192.168.1.10',
    '--cert',
    'cert.pem',
    '--key',
    'key.pem',
    '--allow',
    '192.168.1.11',
  ];
  assert.equal(options(args).host, '192.168.1.10');
  assert.throws(() => options([]));
  for (const address of ['0.0.0.0', '127.0.0.1', '8.8.8.8', '192.168.1.999', '172.32.0.1', '::'])
    assert.throws(() => options(args.map((value) => (value === '192.168.1.10' ? address : value))));
  assert.throws(() => options(args.slice(0, -2)));
  assert.throws(() => options([...args, '--unknown', 'yes']));
  assert.equal(options([...args, '--allow', '192.168.1.12']).allowed.length, 2);
});
test('le serveur ne peut servir ni secrets, ni sources, ni chemins hors du build', () => {
  const root = resolve('dist-phone');
  assert.equal(assetPath(root, '/assets/app.js'), resolve(root, 'assets/app.js'));
  for (const path of [
    '/.env',
    '/%2eenv',
    '/%2e%2e%2fsecret.pem',
    '/%5c..%5c.env',
    '/%00',
    '/%zz',
    '/.git/config',
  ])
    assert.equal(assetPath(root, path), null);
});
test('seules les routes Supabase partent vers la pile locale', () => {
  for (const path of [
    '/auth/v1/token?grant_type=password',
    '/rest/v1/rpc/mutate_reserve',
    '/functions/v1/product-lookup',
  ])
    assert.equal(proxied(path), true, path);
  for (const path of [
    '/',
    '/index.html',
    '/assets/app.js',
    '/auth',
    '/rest/v1/../../etc',
    '/pg/query',
  ])
    assert.equal(proxied(path), false, path);
  assert.equal(
    options(['--host', '192.168.1.10', '--allow', '192.168.1.11']).cert,
    resolve(phoneDir(), 'server.crt'),
  );
});
test('le dossier de recette (clé privée de l’autorité) est toujours hors du dépôt', () => {
  const repository = resolve('.');
  assert.throws(() => phoneDir({ SACRE_BLEU_RECETTE: resolve('.phone') }, repository));
  assert.throws(() => phoneDir({ SACRE_BLEU_RECETTE: repository }, repository));
  assert.doesNotThrow(() =>
    phoneDir({ SACRE_BLEU_RECETTE: resolve('..', 'ailleurs') }, repository),
  );
});
