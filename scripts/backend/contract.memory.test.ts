// Contract scenarios against the in-memory backend used by the browser fixtures.
import { describe, it } from 'vitest';
import { memoryBackend, snapshotFromState } from '../browser/memory-backend';
import { defaultCategories } from '../../src/model';
import { context, scenarios, type Refusal } from './contract.scenarios';

const normalize = (error: unknown): Refusal => ({
  code: String((error as { code?: unknown }).code),
  reason: String((error as Error).message),
});

describe('mutate_reserve contract — in-memory backend', () => {
  for (const [name, scenario] of Object.entries(scenarios))
    it(name, async () => {
      const rules = memoryBackend(
        snapshotFromState({
          version: 1,
          revision: 0,
          sort: 'name',
          categories: defaultCategories(),
          products: [],
          shopping: [],
        }),
      );
      await scenario(
        context(
          {
            execute: async (requestId, command) => rules.execute(requestId, command),
            snapshot: async () => rules.snapshot(),
            revision: async () => rules.revision(),
            expire: async (requestId) => rules.expire(requestId),
          },
          normalize,
        ),
      );
    });
});
