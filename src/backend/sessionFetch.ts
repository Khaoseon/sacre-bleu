/** Name of the error a data request gets when no account session would authenticate it. */
export const SESSION_REQUIRED = 'SessionRequired';
/**
 * Global fetch of the client: bounded in time, and a data request (/rest/v1/) that would
 * leave with the public key as bearer (no account session) is stopped before sending. The
 * server would otherwise answer 42501, indistinguishable from a revoked membership. This
 * replaces a getSession() call before every RPC.
 */
export function sessionGuardedFetch(key: string, base: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const bearer = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    ).get('Authorization');
    if (url.pathname.startsWith('/rest/v1/') && (!bearer || bearer === `Bearer ${key}`)) {
      const error = new Error('No account session for a data request');
      error.name = SESSION_REQUIRED;
      return Promise.reject(error);
    }
    return base(input, {
      ...init,
      signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(8000)]),
    });
  };
}
