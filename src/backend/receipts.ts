// Pure application of a mutation receipt to the confirmed snapshot it follows.
// A receipt of revision N+1 carries every row the write changed (BACKEND.md, "Receipts and
// refusals"); applied to the snapshot of revision N it gives the snapshot of revision N+1.
// The contract scenarios check this against both backends.
import type { MutationReceipt, ReserveSnapshot } from './contracts';

/** True when the receipt can turn exactly this snapshot into the next one. */
export function patchable(snapshot: ReserveSnapshot, receipt: MutationReceipt) {
  const changes = receipt.changes;
  return (
    receipt.revision === snapshot.reserve.revision + 1 &&
    !!changes &&
    Array.isArray(changes.products) &&
    Array.isArray(changes.shopping) &&
    Array.isArray(changes.categories) &&
    Array.isArray(changes.marks) &&
    Array.isArray(changes.removed?.products) &&
    Array.isArray(changes.removed?.shopping) &&
    Array.isArray(changes.removed?.categories)
  );
}

function merge<Row>(rows: Row[], changed: Row[], removed: string[], id: (row: Row) => string) {
  const gone = new Set(removed);
  const next = new Map(changed.map((row) => [id(row), row]));
  // Changed rows keep their position; new rows go last (creation order of the snapshot).
  const kept = rows.filter((row) => !gone.has(id(row))).map((row) => next.get(id(row)) ?? row);
  const known = new Set(rows.map(id));
  return [...kept, ...changed.filter((row) => !known.has(id(row)) && !gone.has(id(row)))];
}

export function applyReceipt(snapshot: ReserveSnapshot, receipt: MutationReceipt): ReserveSnapshot {
  if (!patchable(snapshot, receipt)) throw new Error('Receipt does not follow this snapshot');
  const changes = receipt.changes!;
  const byId = (row: { id: string }) => row.id;
  // For every product listed, marks holds exactly its current mark (none when absent).
  const touched = new Set([...changes.products.map((p) => p.id), ...changes.removed.products]);
  return {
    ...snapshot,
    reserve: { ...snapshot.reserve, revision: receipt.revision },
    // Member rows travel all together, only when one changed.
    members: changes.members?.length ? changes.members : snapshot.members,
    categories: merge(
      snapshot.categories,
      changes.categories!,
      changes.removed.categories!,
      byId,
    ).sort((a, b) => a.sort_order - b.sort_order),
    products: merge(snapshot.products, changes.products, changes.removed.products, byId),
    marks: [
      ...snapshot.marks.filter((m) => !touched.has(m.product_id)),
      ...changes.marks!.filter((m) => !changes.removed.products.includes(m.product_id)),
    ].sort((a, b) => (a.product_id < b.product_id ? -1 : a.product_id > b.product_id ? 1 : 0)),
    shopping: merge(snapshot.shopping, changes.shopping, changes.removed.shopping, byId),
  };
}
