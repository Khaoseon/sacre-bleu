// Domain port shared by the typed Supabase adapter and isolated tests.
import type { Database, Tables } from './database.generated';
export type UUID = string;
export type RequestId = UUID; // Generate once per user intent; reuse for network retries.
export type ReserveRow = Tables<'reserves'>;
export type MemberRow = Omit<Tables<'reserve_members'>, 'role' | 'display_name'> & {
  role: 'owner' | 'member';
  /** First name chosen by the member (phase 4); absent from older offline snapshots. */
  display_name?: string | null;
};
export type CatalogRow = Omit<Tables<'products'>, 'unit' | 'photo_version' | 'incomplete_since'> & {
  photo_version?: number; // Older servers / offline snapshots omit this additive field.
  /** Set while the product waits in « À compléter » (its name may then be null). Additive. */
  incomplete_since?: string | null;
  unit: 'g' | 'kg' | 'ml' | 'L' | 'pièce' | null;
};
export type CategoryRow = Tables<'categories'>;
export type StockRow = Tables<'product_stock'>;
export type ShoppingRow = Omit<Tables<'shopping_items'>, 'created_by'> & {
  /** Author of a manual line; absent from offline snapshots written before phase 3b. */
  created_by?: string | null;
};
export type MarkRow = Tables<'shopping_marks'>;
export interface ReserveSnapshot {
  reserve: ReserveRow;
  members: MemberRow[];
  categories: CategoryRow[];
  products: (CatalogRow &
    Pick<StockRow, 'quantity' | 'minimum' | 'target'> & {
      stock_version: number;
      /** Extra barcodes (old and new packaging), oldest first. Absent before phase 4. */
      barcodes?: string[];
    })[];
  /** State of automatic lines; the lines themselves are computed (model.shoppingLines). */
  marks: MarkRow[];
  shopping: ShoppingRow[];
}
export type ProductFields = Pick<
  CatalogRow,
  | 'name'
  | 'barcode'
  | 'brand'
  | 'size'
  | 'unit'
  | 'category_id'
  | 'photo_path'
  | 'off_barcode'
  | 'off_image_url'
> & { minimum: number | null; target?: number | null };
export type ReserveCommand =
  | {
      action: 'photo';
      payload: {
        product_id: UUID;
        expected_path: string | null;
        expected_version: number;
        hash: string | null;
      };
    }
  | {
      action: 'create_product';
      payload: { id?: UUID; name: string; initial_quantity?: number } & Partial<
        Omit<ProductFields, 'name'>
      >;
    }
  | { action: 'update_product'; payload: { product_id: UUID } & Partial<ProductFields> }
  | { action: 'delete_product'; payload: { product_id: UUID } }
  | {
      action: 'add_shopping';
      payload: {
        id?: UUID;
        product_id?: UUID | null;
        name?: string;
        quantity: number;
        category_id?: UUID | null;
      };
    }
  | {
      action: 'update_shopping';
      payload: {
        shopping_id: UUID;
        name?: string;
        quantity?: number;
        checked?: boolean;
        category_id?: UUID | null;
      };
    }
  | { action: 'delete_shopping'; payload: { shopping_id: UUID } }
  | {
      action: 'mark_shopping';
      payload: { product_id: UUID; checked?: boolean; dismissed?: boolean; quantity?: number };
    }
  | { action: 'clear_checked'; payload: Record<string, never> }
  | { action: 'stock_batch'; payload: { deltas: { product_id: UUID; delta: number }[] } }
  | {
      action: 'put_away';
      payload: {
        entries?: { product_id: UUID; quantity: number }[];
        /** Manual lines and automatic lines (by product) leaving the list. */
        items?: UUID[];
        marks?: UUID[];
        /** « Pas trouvé »: lines staying in the list, unchecked. */
        unchecked_items?: UUID[];
        unchecked_marks?: UUID[];
      };
    }
  | { action: 'add_barcode' | 'remove_barcode'; payload: { product_id: UUID; barcode: string } }
  | { action: 'set_member_name'; payload: { name: string | null } }
  | { action: 'create_category'; payload: { id?: UUID; name: string; icon?: string } }
  | {
      action: 'update_category';
      payload: { category_id: UUID; name?: string | null; icon?: string };
    }
  | { action: 'reorder_categories'; payload: { order: UUID[] } }
  | { action: 'delete_category'; payload: { category_id: UUID; replacement_id?: UUID | null } }
  | {
      action: 'create_incomplete';
      payload: {
        id?: UUID;
        barcode: string;
        name?: string | null;
        quantity?: number;
      } & Partial<
        Pick<
          CatalogRow,
          'brand' | 'size' | 'unit' | 'category_id' | 'off_barcode' | 'off_image_url'
        >
      >;
    }
  | {
      action: 'complete_product';
      payload: {
        product_id: UUID;
        name?: string;
        category_id?: UUID | null;
        minimum?: number | null;
        target?: number | null;
      };
    }
  | { action: 'merge_product'; payload: { product_id: UUID; into_id: UUID } }
  | { action: 'stock' | 'scan'; payload: { product_id: UUID; delta: number } }
  | {
      action: 'adjust_scan';
      payload: { scan_id: UUID; expected_version: number; quantity: number };
    }
  | { action: 'undo_scan'; payload: { scan_id: UUID; expected_version: number } };
/** Rows a write changed, in snapshot shape: enough to patch revision N into N+1. */
export interface ReceiptChanges {
  products: ReserveSnapshot['products'];
  shopping: ShoppingRow[];
  categories?: CategoryRow[];
  /** For every product in products: its mark, or no entry when it has none any more. */
  marks?: MarkRow[];
  /** Every member row when an action changed one (set_member_name), none otherwise. */
  members?: MemberRow[];
  removed: { products: UUID[]; shopping: UUID[]; categories?: UUID[] };
}
export interface MutationReceipt {
  revision: number;
  /** Absent from receipts written before phase 1 and from the photo processor. */
  changes?: ReceiptChanges;
  product_id?: UUID;
  shopping_id?: UUID;
  category_id?: UUID;
  stock?: number;
  stock_version?: number;
  scan_id?: UUID;
  scan_version?: number;
  processed?: number;
  cancelled?: boolean;
  deleted?: boolean;
  /** merge_product: the incomplete product merged away. */
  merged?: UUID;
}
export interface ReserveBackend {
  createReserve(
    requestId: RequestId,
    name: string,
  ): Promise<{ reserve_id: UUID; revision: number }>;
  getSnapshot(reserveId: UUID): Promise<ReserveSnapshot | null>;
  /** The revision alone, for light polling; null when the caller is not a member. */
  getRevision(reserveId: UUID): Promise<number | null>;
  execute(requestId: RequestId, reserveId: UUID, command: ReserveCommand): Promise<MutationReceipt>;
}
export const backendRpcNames = {
  createReserve: 'create_reserve',
  getSnapshot: 'get_reserve_snapshot',
  getRevision: 'get_reserve_revision',
  execute: 'mutate_reserve',
} as const satisfies Record<keyof ReserveBackend, keyof Database['public']['Functions']>;
