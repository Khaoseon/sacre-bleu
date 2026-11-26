// Phone recipe: two accounts sharing one reserve, on the LOCAL Supabase stack only.
// Synthetic e-mail addresses; the passwords are written to comptes.txt in the recipe folder
// (outside the repository, scripts/phone-dir.mjs) and printed once. Running it again keeps the accounts and resets their passwords.
//   npm run phone:accounts
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { phoneDir } from './phone-dir.mjs';
import pg from 'pg';

const run = spawnSync(
  process.execPath,
  ['node_modules/supabase/dist/supabase.js', 'status', '-o', 'json'],
  {
    encoding: 'utf8',
  },
);
if (run.status !== 0) throw new Error('Pile Supabase locale indisponible : npm run db:start.');
const status = JSON.parse(run.stdout);
const api = new URL(status.API_URL);
const db = new URL(status.DB_URL);
if (
  !['127.0.0.1', 'localhost'].includes(api.hostname) ||
  !['127.0.0.1', 'localhost'].includes(db.hostname)
)
  throw new Error('Comptes de recette : pile locale uniquement.');
const admin = createClient(api.href, status.SECRET_KEY ?? status.SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const accounts = ['telephone-a@recette.test', 'telephone-b@recette.test'].map((email) => ({
  email,
  password: `Recette-${randomBytes(9).toString('base64url')}1a`,
}));
const { data: listed, error: listError } = await admin.auth.admin.listUsers({ perPage: 200 });
if (listError) throw new Error('Lecture des comptes locaux impossible.');
for (const account of accounts) {
  const existing = listed.users.find((user) => user.email === account.email);
  const result = existing
    ? await admin.auth.admin.updateUserById(existing.id, { password: account.password })
    : await admin.auth.admin.createUser({
        email: account.email,
        password: account.password,
        email_confirm: true,
      });
  if (result.error) throw new Error(`Compte ${account.email} : ${result.error.message}`);
  account.id = result.data.user.id;
}
const sql = new pg.Client({ connectionString: status.DB_URL });
await sql.connect();
try {
  let reserve = (
    await sql.query('select reserve_id from public.reserve_members where user_id = $1 limit 1', [
      accounts[0].id,
    ])
  ).rows[0]?.reserve_id;
  if (!reserve) {
    const client = createClient(api.href, status.PUBLISHABLE_KEY ?? status.ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signed = await client.auth.signInWithPassword(accounts[0]);
    if (signed.error) throw new Error('Connexion du compte A impossible.');
    const created = await client.rpc('create_reserve', {
      p_request_id: crypto.randomUUID(),
      p_name: 'Réserve de recette',
    });
    if (created.error) throw new Error('Création de la réserve impossible.');
    reserve = created.data.reserve_id;
    await client.auth.signOut();
  }
  const member = await sql.query(
    'select 1 from public.reserve_members where reserve_id = $1 and user_id = $2',
    [reserve, accounts[1].id],
  );
  if (!member.rowCount)
    await sql.query('select private.add_member($1, $2)', [reserve, accounts[1].email]);
} finally {
  await sql.end();
}
const dir = phoneDir();
mkdirSync(dir, { recursive: true });
const text = accounts.map((a) => `${a.email}  ${a.password}`).join('\n') + '\n';
writeFileSync(resolve(dir, 'comptes.txt'), text);
console.log(
  `Comptes de recette (pile locale, aussi dans ${resolve(dir, 'comptes.txt')}) :\n` + text,
);
