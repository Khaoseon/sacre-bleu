import { expect, it, vi } from 'vitest';
import { SESSION_REQUIRED, sessionGuardedFetch } from './sessionFetch';

const key = 'sb_publishable_fixture';
const ok = () => vi.fn<typeof fetch>().mockResolvedValue(new Response('1'));

it('stops a data request that would leave without an account session', async () => {
  const base = ok();
  const guarded = sessionGuardedFetch(key, base);
  for (const headers of [{ Authorization: `Bearer ${key}` }, {}] as HeadersInit[])
    await expect(
      guarded('http://127.0.0.1:55321/rest/v1/rpc/get_reserve_revision', {
        method: 'POST',
        headers,
      }),
    ).rejects.toMatchObject({ name: SESSION_REQUIRED });
  expect(base).not.toHaveBeenCalled();
});
it('lets account requests, Auth and functions through with a bounded signal', async () => {
  const base = ok();
  const guarded = sessionGuardedFetch(key, base);
  await guarded('http://127.0.0.1:55321/rest/v1/rpc/mutate_reserve', {
    headers: new Headers({ Authorization: 'Bearer user-jwt' }),
  });
  await guarded('http://127.0.0.1:55321/auth/v1/token', {
    headers: { Authorization: `Bearer ${key}` },
  });
  await guarded('http://127.0.0.1:55321/functions/v1/product-lookup', {});
  expect(base).toHaveBeenCalledTimes(3);
  expect(base.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
});
