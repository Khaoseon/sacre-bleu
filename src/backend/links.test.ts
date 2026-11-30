import { expect, it, vi } from 'vitest';
import { consumeLink, parseLink } from './links';
import { isPublicKey } from './client';
it('treats a retired invitation link as invalid and removes the URL fragment immediately', () => {
  const link = new URL(
    `http://localhost:5173/#invite=${crypto.randomUUID()}.${crypto.randomUUID()}.${'a'.repeat(64)}`,
  );
  const history = { replaceState: vi.fn() };
  expect(consumeLink(link, history).error).toBeTruthy();
  expect(history.replaceState).toHaveBeenCalledWith(null, '', '/');
  expect(parseLink('#invite=broken').error).toBeTruthy();
});
it('supports a confirmation token in the fragment without requiring a PKCE verifier on another browser', () => {
  expect(parseLink('#confirm=' + 'a'.repeat(64))).toEqual({ confirmation: 'a'.repeat(64) });
});
it('refuses secret and service role credentials at the frontend boundary', () => {
  expect(isPublicKey('sb_secret_abc')).toBe(false);
  expect(isPublicKey('sb_publishable_abc')).toBe(true);
  expect(isPublicKey(`x.${btoa(JSON.stringify({ role: 'service_role' }))}.x`)).toBe(false);
  expect(isPublicKey(`x.${btoa(JSON.stringify({ role: 'anon' }))}.x`)).toBe(true);
});
