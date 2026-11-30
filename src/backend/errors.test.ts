import { describe, expect, it } from 'vitest';
import { backendError } from './errors';

describe('server refusal codes', () => {
  it('reads the stable code sent as message and keeps the SQLSTATE class', () => {
    const error = backendError({ code: '23514', message: 'stock_insufficient' });
    expect(error.kind).toBe('rejected');
    expect(error.code).toBe('23514');
    expect(error.reason).toBe('stock_insufficient');
    expect(error.message).toBe('Stock insuffisant pour ce retrait.');
  });
  it('falls back to the SQLSTATE text for codes without a specific text', () => {
    const error = backendError({ code: '22023', message: 'invalid_payload' });
    expect(error.reason).toBe('invalid_payload');
    expect(error.message).toBe('Vérifiez les champs saisis. La demande a été refusée.');
  });
  it('keeps conflict recovery on 40001', () => {
    const error = backendError({ code: '40001', message: 'scan_stale' });
    expect(error.code).toBe('40001');
    expect(error.reason).toBe('scan_stale');
  });
  it('never treats a transport sentence as a code', () => {
    const error = backendError({ message: 'Failed to fetch' }, true);
    expect(error.kind).toBe('uncertain');
    expect(error.reason).toBeUndefined();
  });
});
