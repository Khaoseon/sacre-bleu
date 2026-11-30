import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { readFileSync } from 'node:fs';

// Deliberately local-only; no environment URL can redirect these destructive
// test fixtures toward a hosted project. This is the CLI's local test password.
const configPort = readFileSync('supabase/config.toml', 'utf8').match(
  /\[db\]\s*\nport\s*=\s*(\d+)/,
)?.[1];
if (!configPort) throw new Error('Missing local PostgreSQL port in supabase/config.toml');
const connection = {
  host: '127.0.0.1',
  port: Number(configPort),
  database: 'postgres',
  user: 'postgres',
  password: 'postgres',
  connectionTimeoutMillis: 5000,
};
async function connect(actor) {
  const client = new pg.Client(connection);
  await client.connect();
  await client.query("set statement_timeout='15s'");
  if (actor) {
    await client.query('set role authenticated');
    await client.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: actor, role: 'authenticated' }),
    ]);
  }
  return client;
}
async function rpc(client, reserve, action, payload, request = randomUUID()) {
  return (
    await client.query('select public.mutate_reserve($1,$2,$3,$4::jsonb) as result', [
      request,
      reserve,
      action,
      JSON.stringify(payload),
    ])
  ).rows[0].result;
}
async function fixture(callback) {
  const admin = await connect();
  const owner = randomUUID(),
    member = randomUUID();
  let reserve;
  const clients = [];
  try {
    await admin.query(
      'insert into auth.users(id,email,email_confirmed_at,is_anonymous) values ($1,$2,now(),false),($3,$4,now(),false)',
      [owner, `${owner}@example.test`, member, `${member}@example.test`],
    );
    const a = await connect(owner),
      b = await connect(member);
    clients.push(a, b);
    reserve = (
      await a.query('select public.create_reserve($1,$2) as result', [
        randomUUID(),
        'Concurrency fixture',
      ])
    ).rows[0].result.reserve_id;
    // Members are added by the project owner (SQL), never through a client RPC.
    const accept = (client = admin, email = `${member}@example.test`) =>
      client.query('select private.add_member($1,$2)', [reserve, email]);
    await callback({ admin, a, b, owner, member, reserve, clients, accept });
  } finally {
    for (const client of clients) {
      await client.query('rollback').catch(() => {});
      await client.end();
    }
    if (reserve) await admin.query('delete from public.reserves where id=$1', [reserve]);
    await admin.query('delete from private.requests where actor_id=any($1::uuid[])', [
      [owner, member],
    ]);
    await admin.query('delete from auth.users where id=any($1::uuid[])', [[owner, member]]);
    await admin.end();
  }
}
async function waitForLock(admin, client) {
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    const waiting = (
      await admin.query(
        "select wait_event_type='Lock' as waiting from pg_stat_activity where pid=$1",
        [client.processID],
      )
    ).rows[0]?.waiting;
    if (waiting) return;
    await delay(10);
  }
  throw new Error('Second connection did not reach a concurrent PostgreSQL lock');
}
test('two accounts atomically share the detailed OFF slot, including legacy claims', async () => {
  await fixture(async ({ admin, a, b, reserve, accept }) => {
    await accept();
    await admin.query(
      "update private.product_lookup_gate set next_allowed_at='-infinity',blocked_reason='cooldown'",
    );
    const results = await Promise.all([
      a.query('select public.claim_product_lookup_slot() as slot'),
      b.query('select public.claim_product_lookup_slot() as slot'),
    ]);
    const slots = results.map((r) => r.rows[0].slot);
    assert.equal(slots.filter((s) => s.allowed).length, 1);
    assert.equal(slots.filter((s) => !s.allowed).length, 1);
    for (const slot of slots) {
      assert.equal(slot.reason, 'cooldown');
      assert.ok(slot.retry_after_seconds >= 1 && slot.retry_after_seconds <= 6);
    }
    const deferred = (await a.query('select public.claim_product_lookup_slot(17) as slot')).rows[0]
      .slot;
    assert.equal(deferred.reason, 'rate-limit');
    assert.equal(deferred.allowed, false);
    assert.equal(
      (await b.query('select public.claim_product_lookup() as allowed')).rows[0].allowed,
      false,
    );
    assert.equal(
      (await b.query('select public.claim_product_lookup_slot() as slot')).rows[0].slot.reason,
      'rate-limit',
    );
    await admin.query(
      "update private.product_lookup_gate set next_allowed_at=clock_timestamp()-interval '1 second'",
    );
    assert.equal(
      (await b.query('select public.claim_product_lookup_slot() as slot')).rows[0].slot.allowed,
      true,
    );
    assert.ok(reserve);
  });
});
async function blockedPair(admin, first, second, runFirst, runSecond) {
  await first.query('begin');
  const a = await runFirst();
  // Attach rejection handling immediately while the second transaction waits.
  const pending = runSecond().then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await waitForLock(admin, second);
  await first.query('commit');
  return { a, b: await pending };
}
async function product(ctx, quantity = 0) {
  await ctx.accept();
  return (
    await rpc(ctx.a, ctx.reserve, 'create_product', {
      name: 'Concurrency product',
      initial_quantity: quantity,
    })
  ).product_id;
}
test('durable OFF budget serializes concurrent callers across Edge instances', async () =>
  fixture(async (ctx) => {
    await ctx.accept();
    await ctx.admin.query(
      "update private.product_lookup_gate set next_allowed_at='-infinity' where singleton",
    );
    const claim = async (client) =>
      (await client.query('select public.claim_product_lookup() as allowed')).rows[0].allowed;
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      ctx.b,
      () => claim(ctx.a),
      () => claim(ctx.b),
    );
    assert.equal(result.a, true);
    assert.equal(result.b.value, false);
    await ctx.admin.query(
      "update private.product_lookup_gate set next_allowed_at='-infinity' where singleton",
    );
  }));

test('two simultaneous additions serialize without losing either delta', async () =>
  fixture(async (ctx) => {
    const id = await product(ctx);
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      ctx.b,
      () => rpc(ctx.a, ctx.reserve, 'stock', { product_id: id, delta: 1 }),
      () => rpc(ctx.b, ctx.reserve, 'stock', { product_id: id, delta: 1 }),
    );
    assert.equal(result.b.error, undefined);
    assert.equal(result.a.stock, 1);
    assert.equal(result.b.value.stock, 2);
    assert.equal(
      (await ctx.admin.query('select quantity from public.product_stock where product_id=$1', [id]))
        .rows[0].quantity,
      2,
    );
  }));
test('concurrent withdrawals from one unit yield one success and no negative stock', async () =>
  fixture(async (ctx) => {
    const id = await product(ctx, 1);
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      ctx.b,
      () => rpc(ctx.a, ctx.reserve, 'stock', { product_id: id, delta: -1 }),
      () => rpc(ctx.b, ctx.reserve, 'stock', { product_id: id, delta: -1 }),
    );
    assert.equal(result.a.stock, 0);
    assert.equal(result.b.error?.code, '23514');
    assert.equal(
      (await ctx.admin.query('select quantity from public.product_stock where product_id=$1', [id]))
        .rows[0].quantity,
      0,
    );
  }));
test('same actor and same idempotency key concurrently apply only once', async () =>
  fixture(async (ctx) => {
    const id = await product(ctx),
      key = randomUUID();
    const other = await connect(ctx.owner);
    ctx.clients.push(other);
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      other,
      () => rpc(ctx.a, ctx.reserve, 'scan', { product_id: id, delta: 1 }, key),
      () => rpc(other, ctx.reserve, 'scan', { product_id: id, delta: 1 }, key),
    );
    assert.equal(result.b.error, undefined);
    assert.deepEqual(result.b.value, result.a);
    assert.equal(
      (await ctx.admin.query('select quantity from public.product_stock where product_id=$1', [id]))
        .rows[0].quantity,
      1,
    );
  }));
test('same key racing with different parameters rejects the second payload', async () =>
  fixture(async (ctx) => {
    const id = await product(ctx),
      key = randomUUID();
    const other = await connect(ctx.owner);
    ctx.clients.push(other);
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      other,
      () => rpc(ctx.a, ctx.reserve, 'stock', { product_id: id, delta: 1 }, key),
      () => rpc(other, ctx.reserve, 'stock', { product_id: id, delta: 2 }, key),
    );
    assert.equal(result.b.error?.code, '22023');
    assert.equal(
      (await ctx.admin.query('select quantity from public.product_stock where product_id=$1', [id]))
        .rows[0].quantity,
      1,
    );
  }));
test('concurrent member additions never exceed two members', async () =>
  fixture(async (ctx) => {
    const third = randomUUID();
    await ctx.admin.query(
      'insert into auth.users(id,email,email_confirmed_at,is_anonymous) values ($1,$2,now(),false)',
      [third, `${third}@example.test`],
    );
    const first = await connect(),
      second = await connect();
    ctx.clients.push(first, second);
    try {
      const result = await blockedPair(
        ctx.admin,
        first,
        second,
        () => ctx.accept(first),
        () => ctx.accept(second, `${third}@example.test`),
      );
      assert.ok(result.a);
      assert.equal(result.b.error?.code, '23514');
      assert.equal(result.b.error?.message, 'member_limit');
      assert.equal(
        (
          await ctx.admin.query(
            'select count(*)::int as n from public.reserve_members where reserve_id=$1',
            [ctx.reserve],
          )
        ).rows[0].n,
        2,
      );
    } finally {
      await ctx.admin.query('delete from auth.users where id=$1', [third]);
    }
  }));
test('another member’s committed change prevents stale scan adjustment and compensation', async () =>
  fixture(async (ctx) => {
    const id = await product(ctx);
    await rpc(ctx.a, ctx.reserve, 'add_shopping', { product_id: id, quantity: 5 });
    const scan = await rpc(ctx.a, ctx.reserve, 'scan', { product_id: id, delta: 1 });
    const result = await blockedPair(
      ctx.admin,
      ctx.b,
      ctx.a,
      () => rpc(ctx.b, ctx.reserve, 'stock', { product_id: id, delta: 1 }),
      () => rpc(ctx.a, ctx.reserve, 'undo_scan', { scan_id: scan.scan_id, expected_version: 1 }),
    );
    assert.equal(result.b.error?.code, 'PGRST');
    assert.equal(JSON.parse(result.b.error.message).code, '40001');
    assert.equal(JSON.parse(result.b.error.detail).status, 409);
    await assert.rejects(
      rpc(ctx.a, ctx.reserve, 'adjust_scan', {
        scan_id: scan.scan_id,
        expected_version: 1,
        quantity: 3,
      }),
      (error) => error.code === 'PGRST' && JSON.parse(error.message).code === '40001',
    );
    assert.equal(
      (await ctx.admin.query('select quantity from public.product_stock where product_id=$1', [id]))
        .rows[0].quantity,
      2,
    );
    assert.equal(
      (
        await ctx.admin.query('select quantity from public.shopping_items where product_id=$1', [
          id,
        ])
      ).rows[0].quantity,
      5,
      'Scans never change manual shopping',
    );
  }));
test('put-away racing with a scan applies both movements in two serialized revisions', async () =>
  fixture(async (ctx) => {
    const id = await product(ctx, 1);
    await rpc(ctx.a, ctx.reserve, 'update_product', { product_id: id, minimum: 4 });
    await rpc(ctx.a, ctx.reserve, 'mark_shopping', { product_id: id, checked: true });
    const before = Number(
      (await ctx.admin.query('select revision from public.reserves where id=$1', [ctx.reserve]))
        .rows[0].revision,
    );
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      ctx.b,
      () =>
        rpc(ctx.a, ctx.reserve, 'put_away', {
          entries: [{ product_id: id, quantity: 3 }],
          marks: [id],
        }),
      () => rpc(ctx.b, ctx.reserve, 'scan', { product_id: id, delta: 1 }),
    );
    assert.equal(result.a.revision, before + 1);
    assert.equal(result.b.value?.revision, before + 2, 'The scan waited and came second');
    assert.equal(result.b.value.stock, 5);
    const state = (
      await ctx.admin.query(
        'select s.quantity, (select count(*)::int from public.shopping_marks m where m.product_id=s.product_id) as marks from public.product_stock s where s.product_id=$1',
        [id],
      )
    ).rows[0];
    assert.deepEqual(state, { quantity: 5, marks: 0 });
  }));
test('the same code given to two products at once is refused for the second one', async () =>
  fixture(async (ctx) => {
    const first = await product(ctx, 1);
    const second = (
      await rpc(ctx.a, ctx.reserve, 'create_product', {
        name: 'Other product',
        initial_quantity: 0,
      })
    ).product_id;
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      ctx.b,
      () => rpc(ctx.a, ctx.reserve, 'add_barcode', { product_id: first, barcode: '8076809513753' }),
      () =>
        rpc(ctx.b, ctx.reserve, 'add_barcode', { product_id: second, barcode: '8076809513753' }),
    );
    assert.equal(result.a.product_id, first);
    assert.equal(
      result.b.error?.message,
      'barcode_taken',
      'The second writer waited, then saw the code taken',
    );
    const owners = (
      await ctx.admin.query(
        `select product_id from public.product_barcodes where barcode = '8076809513753'
         union all select id from public.products where barcode = '8076809513753'`,
      )
    ).rows;
    assert.deepEqual(owners, [{ product_id: first }]);
  }));
test('two phones putting the same checked line away at once enter its stock once', async () =>
  fixture(async (ctx) => {
    const id = await product(ctx, 1);
    await rpc(ctx.a, ctx.reserve, 'update_product', { product_id: id, minimum: 4 });
    await rpc(ctx.a, ctx.reserve, 'mark_shopping', { product_id: id, checked: true });
    const payload = { entries: [{ product_id: id, quantity: 3 }], marks: [id] };
    const result = await blockedPair(
      ctx.admin,
      ctx.a,
      ctx.b,
      () => rpc(ctx.a, ctx.reserve, 'put_away', payload),
      () => rpc(ctx.b, ctx.reserve, 'put_away', payload),
    );
    assert.ok(result.a.revision);
    assert.equal(result.b.error?.code, 'PGRST');
    assert.equal(JSON.parse(result.b.error.message).message, 'list_changed');
    const stock = (
      await ctx.admin.query('select quantity from public.product_stock where product_id=$1', [id])
    ).rows[0].quantity;
    assert.equal(stock, 4, 'Entered once: 1 + 3');
  }));
