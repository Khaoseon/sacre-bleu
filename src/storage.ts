import type { ReserveSnapshot } from './backend/contracts';
import { BACKUP_MAX_BYTES, parseBackup, validateBackup, type UserBackup } from './model';

/** Portable export of the inventory domain. Household photos are not part of it. */
export function backupSnapshot(snapshot: ReserveSnapshot): UserBackup {
  return snapshotDomain(snapshot);
}

// The offline copy validates the same inventory domain and keeps opaque photo
// references in its scoped snapshot.
function snapshotDomain(snapshot: ReserveSnapshot): UserBackup {
  const categories = new Map((snapshot.categories ?? []).map((c) => [c.id, c]));
  const category = (id: string | null) => {
    const c = id ? categories.get(id) : undefined;
    return c ? (c.name ?? c.key) : null;
  };
  return validateBackup({
    format: 'sacre-bleu',
    version: 2,
    exportedAt: new Date().toISOString(),
    products: snapshot.products.map((p) => ({
      id: p.id,
      // A product still to complete may have no name yet: its barcode stands in.
      name: p.name ?? p.barcode ?? '',
      barcode: p.barcode,
      brand: p.brand,
      size: p.size,
      unit: p.unit,
      category: category(p.category_id),
      quantity: p.quantity,
      minimum: p.minimum,
      target: p.target ?? null,
      off_barcode: p.off_barcode,
      off_image_url: p.off_image_url,
      updatedAt: new Date(p.updated_at).toISOString(),
    })),
    shopping: snapshot.shopping.map((s) => ({
      id: s.id,
      product_id: s.product_id,
      name: s.name,
      quantity: s.quantity,
      checked: s.checked,
    })),
  });
}
export function downloadBackup(backup: UserBackup) {
  const content = JSON.stringify(backup, null, 2);
  if (new TextEncoder().encode(content).length > BACKUP_MAX_BYTES)
    throw new Error(
      'Export trop volumineux (2 Mo maximum). Utilisez la sauvegarde administrative.',
    );
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `sacre-bleu-${backup.exportedAt.replace(/[:.]/g, '-')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface CachedReserve {
  snapshot: ReserveSnapshot;
  syncedAt: number;
}
export class PrivateReserveCache {
  private prefix: string;
  constructor(
    private providedStorage: Storage | (() => Storage),
    scope: string,
  ) {
    this.prefix = `app-reserve.private.v1:${scope}:`;
  }
  private get storage() {
    return typeof this.providedStorage === 'function'
      ? this.providedStorage()
      : this.providedStorage;
  }
  clear() {
    // Remove the owner first so an old store cannot repopulate this cache.
    this.storage.removeItem(this.prefix + 'owner');
    for (const key of Object.keys(this.storage))
      if (key.startsWith(this.prefix)) this.storage.removeItem(key);
  }
  activate(userId: string) {
    if (this.storage.getItem(this.prefix + 'owner') !== userId) {
      this.clear();
      this.storage.setItem(this.prefix + 'owner', userId);
    }
  }
  read(userId: string, reserveId?: string): CachedReserve | null {
    try {
      if (this.storage.getItem(this.prefix + 'owner') !== userId) return null;
      const value = JSON.parse(this.storage.getItem(this.prefix + userId) ?? 'null');
      if (
        !value ||
        value.version !== 1 ||
        !Number.isSafeInteger(value.syncedAt) ||
        value.syncedAt <= 0 ||
        value.syncedAt > Date.now() + 60000 ||
        typeof value.snapshot.reserve.id !== 'string' ||
        typeof value.snapshot.reserve.name !== 'string' ||
        typeof value.snapshot.reserve.owner_id !== 'string' ||
        !Number.isSafeInteger(value.snapshot.reserve.revision) ||
        value.snapshot.reserve.revision < 0 ||
        value.snapshot.reserve.id !== (reserveId ?? value.snapshot.reserve.id) ||
        !value.snapshot.members.some((m: { user_id: string }) => m.user_id === userId) ||
        [...value.snapshot.products, ...value.snapshot.shopping, ...value.snapshot.members].some(
          (row: { reserve_id: string }) => row.reserve_id !== value.snapshot.reserve.id,
        )
      )
        return null;
      // Validate the portable domain and its links before displaying local bytes.
      parseBackup(JSON.stringify(snapshotDomain(value.snapshot)));
      return { snapshot: value.snapshot, syncedAt: value.syncedAt };
    } catch {
      return null;
    }
  }
  write(userId: string, snapshot: ReserveSnapshot, syncedAt: number) {
    if (this.storage.getItem(this.prefix + 'owner') !== userId) return;
    // Detect an unreadable/unsupported copy before claiming it was saved.
    parseBackup(JSON.stringify(snapshotDomain(snapshot)));
    const previous = this.read(userId, snapshot.reserve.id);
    if (previous && previous.snapshot.reserve.revision > snapshot.reserve.revision) return;
    this.storage.setItem(this.prefix + userId, JSON.stringify({ version: 1, snapshot, syncedAt }));
  }
}
