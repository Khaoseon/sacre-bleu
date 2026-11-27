import { expect, it } from 'vitest';
import { diagnosticReport } from './diagnostics';

it('writes one « label: value » line per row, without a doubled colon', () => {
  const text = diagnosticReport(
    [
      ['Display', 'PWA'],
      ['Last synchronized:', 'jamais'],
      ['Dernière synchronisation :', '27/11/2026'],
    ],
    [{ at: Date.UTC(2026, 10, 27, 16, 44, 17, 852), kind: 'read', detail: '9002859053566' }],
    new Date(Date.UTC(2026, 10, 27, 16, 45)),
  );
  expect(text.split('\n')).toEqual([
    'Sacré bleu · diagnostic',
    '2026-11-27T16:45:00.000Z',
    'Display: PWA',
    'Last synchronized: jamais',
    'Dernière synchronisation: 27/11/2026',
    '',
    '16:44:17.852 read 9002859053566',
  ]);
});
