// The same contract scenarios against the real SQL of the LOCAL Supabase stack.
import { afterAll, beforeAll, describe, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { MutationReceipt, ReserveSnapshot } from '../../src/backend/contracts';
import { context, scenarios, type Refusal } from './contract.scenarios';

// Local-only by construction: the CLI's local port and password, no environment override.
const port = Number(
  readFileSync('supabase/config.toml', 'utf8').match(/\[db\]\s*\nport\s*=\s*(\d+)/)?.[1],
);
if (!port) throw new Error('Missing local PostgreSQL port in supabase/config.toml');
const connection = {
  host: '127.0.0.1',
  port,
  database: 'postgres',
  user: 'postgres',
  password: 'postgres',
  connectionTimeoutMillis: 5000,
};
const admin = new pg.Client(connection);
const users: string[] = [];
beforeAll(() => admin.connect());
afterAll(async () => {
  if (users.length) {
    await admin.query('delete from public.reserves where owner_id=any($1::uuid[])', [users]);
    await admin.query('delete from auth.users where id=any($1::uuid[])', [users]);
  }
  await admin.end();
});

// PostgREST turns SQLSTATE PGRST into HTTP 409 + JSON code 40001; read it the same way here.
function normalize(error: unknown): Refusal {
  const e = error as { code?: string; message?: string };
  if (e.code === 'PGRST') {
    const body = JSON.parse(e.message ?? '{}');
    return { code: body.code, reason: body.message };
  }
  return { code: String(e.code), reason: String(e.message) };
}

describe('mutate_reserve contract — local SQL', () => {
  for (const [name, scenario] of Object.entries(scenarios))
    it(name, async () => {
      const user = randomUUID();
      users.push(user);
      await admin.query(
        'insert into auth.users(id,email,email_confirmed_at,is_anonymous) values ($1,$2,now(),false)',
        [user, `${user}@example.test`],
      );
      const client = new pg.Client(connection);
      await client.connect();
      try {
        await client.query('set role authenticated');
        await client.query("select set_config('request.jwt.claims',$1,false)", [
          JSON.stringify({ sub: user, role: 'authenticated' }),
        ]);
        const reserve = (
          await client.query('select public.create_reserve($1,$2) as result', [
            randomUUID(),
            'Contrat',
          ])
        ).rows[0].result.reserve_id as string;
        await scenario(
          context(
            {
              async execute(requestId, command) {
                return (
                  await client.query('select public.mutate_reserve($1,$2,$3,$4::jsonb) as result', [
                    requestId,
                    reserve,
                    command.action,
                    JSON.stringify(command.payload),
                  ])
                ).rows[0].result as MutationReceipt;
              },
              async snapshot() {
                return (
                  await client.query('select public.get_reserve_snapshot($1) as result', [reserve])
                ).rows[0].result as ReserveSnapshot;
              },
              async revision() {
                const value = (
                  await client.query('select public.get_reserve_revision($1) as result', [reserve])
                ).rows[0].result;
                return value === null ? null : Number(value);
              },
              async expire(requestId) {
                // What private.finish_request does to a receipt older than 30 days.
                await admin.query(
                  `with old as (delete from private.requests where actor_id = $1 and request_id = $2
                     returning actor_id, request_id)
                   insert into private.request_tombstones(actor_id, request_id) select * from old`,
                  [user, requestId],
                );
              },
            },
            normalize,
          ),
        );
      } finally {
        await client.end();
      }
    });
});
