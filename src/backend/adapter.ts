import type { Client } from './client';
import { SESSION_REQUIRED } from './sessionFetch';
import type { Database, Json } from './database.generated';
import type { MutationReceipt, ReserveBackend, ReserveSnapshot } from './contracts';
import { backendError, BackendError } from './errors';
import { units } from '../model';
import { imageUrl, isLookupBarcode } from '../productInfo';
import { photoDraft, clearPhotoDrafts } from '../photos';

function object(value: Json): Record<string, Json | undefined> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BackendError('Réponse serveur illisible.', 'uncertain');
  return value;
}
function base64(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
function membership(value: Json) {
  const row = object(value);
  if (typeof row.reserve_id !== 'string' || typeof row.revision !== 'number')
    throw new BackendError('Réponse serveur incomplète.', 'uncertain');
  return { reserve_id: row.reserve_id, revision: row.revision };
}
export class SupabaseBackend implements ReserveBackend {
  constructor(readonly client: Client) {}
  private async rpc<Name extends keyof Database['public']['Functions']>(
    name: Name,
    args: Database['public']['Functions'][Name]['Args'],
    write = true,
  ): Promise<Json> {
    try {
      const { data, error, status } = await this.client
        .rpc(name, args as never)
        .abortSignal(AbortSignal.timeout(10000));
      // Stopped before sending by the client's fetch: nothing reached the server.
      if (error?.message.startsWith(`${SESSION_REQUIRED}:`))
        throw new BackendError(
          'Reconnexion au compte en cours. La copie reste en lecture seule.',
          'unavailable',
        );
      if (error) throw backendError(error, write && (status === 0 || status >= 500));
      return data;
    } catch (error) {
      throw backendError(error, write);
    }
  }
  async listReserves() {
    try {
      const { data, error } = await this.client
        .from('reserves')
        .select('id,name')
        .order('created_at');
      if (error) throw error;
      return data;
    } catch (error) {
      throw backendError(error);
    }
  }
  async createReserve(requestId: string, name: string) {
    return membership(await this.rpc('create_reserve', { p_request_id: requestId, p_name: name }));
  }
  async getSnapshot(reserveId: string): Promise<ReserveSnapshot | null> {
    const data = await this.rpc('get_reserve_snapshot', { p_reserve_id: reserveId }, false);
    if (data === null) return null;
    const row = object(data);
    const reserve = object(row.reserve ?? null);
    if (
      typeof reserve.id !== 'string' ||
      typeof reserve.revision !== 'number' ||
      !Array.isArray(row.products) ||
      !Array.isArray(row.shopping) ||
      !Array.isArray(row.members) ||
      !Array.isArray(row.categories) ||
      !Array.isArray(row.marks)
    )
      throw new BackendError('Réserve illisible. Actualisez pour réessayer.', 'unavailable');
    const categoryIds = new Set<string>();
    for (const value of row.categories) {
      const c = object(value);
      if (
        typeof c.id !== 'string' ||
        typeof c.icon !== 'string' ||
        !Number.isSafeInteger(c.sort_order) ||
        !(c.key === null || typeof c.key === 'string') ||
        !(c.name === null || typeof c.name === 'string') ||
        (c.key === null && c.name === null)
      )
        throw new BackendError(
          'Contenu de la réserve illisible. Actualisez pour réessayer.',
          'unavailable',
        );
      categoryIds.add(c.id);
    }
    const knownCategory = (value: Json | undefined) =>
      value === null || (typeof value === 'string' && categoryIds.has(value));
    const rows = [...row.products, ...row.shopping];
    const bounded = (value: Json | undefined) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 9999;
    if (
      rows.some((value) => {
        const item = object(value);
        return typeof item.id !== 'string' || !bounded(item.quantity);
      }) ||
      row.shopping.some((value) => typeof object(value).name !== 'string') ||
      row.products.some((value) => {
        const item = object(value);
        return (
          // A product to complete may have no name yet; it then has a code (database check).
          !(
            typeof item.name === 'string' ||
            (item.name === null &&
              typeof item.incomplete_since === 'string' &&
              typeof item.barcode === 'string')
          ) ||
          !(
            item.barcodes === undefined ||
            (Array.isArray(item.barcodes) &&
              item.barcodes.every((code) => typeof code === 'string' && /^\d{4,32}$/.test(code)))
          ) ||
          !knownCategory(item.category_id) ||
          !(item.unit === null || units.includes(item.unit as never)) ||
          (item.off_barcode != null &&
            (typeof item.off_barcode !== 'string' || !isLookupBarcode(item.off_barcode))) ||
          (item.off_image_url != null &&
            (imageUrl(item.off_image_url) !== item.off_image_url || !item.off_barcode))
        );
      }) ||
      row.shopping.some((value) => {
        const item = object(value);
        return typeof item.checked !== 'boolean' || !knownCategory(item.category_id ?? null);
      }) ||
      row.marks.some((value) => {
        const mark = object(value);
        return (
          typeof mark.product_id !== 'string' ||
          typeof mark.checked !== 'boolean' ||
          typeof mark.dismissed !== 'boolean' ||
          !Number.isSafeInteger(mark.quantity_offset)
        );
      }) ||
      row.members.some((value) => {
        const item = object(value);
        return (
          typeof item.user_id !== 'string' ||
          !['owner', 'member'].includes(String(item.role)) ||
          !(item.display_name == null || typeof item.display_name === 'string')
        );
      })
    )
      throw new BackendError(
        'Contenu de la réserve illisible. Actualisez pour réessayer.',
        'unavailable',
      );
    return data as unknown as ReserveSnapshot;
  }
  async getRevision(reserveId: string): Promise<number | null> {
    const data = await this.rpc('get_reserve_revision', { p_reserve_id: reserveId }, false);
    if (data === null) return null;
    if (typeof data !== 'number' || !Number.isSafeInteger(data) || data < 0)
      throw new BackendError('Réponse serveur illisible.', 'unavailable');
    return data;
  }
  async execute(
    requestId: string,
    reserveId: string,
    command: Parameters<ReserveBackend['execute']>[2],
  ): Promise<MutationReceipt> {
    if (command.action === 'photo') {
      const session = (await this.client.auth.getSession()).data.session;
      if (!session) throw new BackendError('Vous n’avez pas accès à cette action.', 'rejected');
      const bytes = command.payload.hash
        ? photoDraft(session.user.id, reserveId, command.payload.hash)
        : undefined;
      // Bytes leave tab memory once: a retry sends the digest alone, which the server
      // answers with the original receipt or fences as aborted.
      clearPhotoDrafts(session.user.id, reserveId);
      const row = object(
        await this.rpc('mutate_reserve', {
          p_request_id: requestId,
          p_reserve_id: reserveId,
          p_action: 'photo',
          p_payload: { ...command.payload, ...(bytes ? { data: base64(bytes) } : {}) },
        }),
      );
      if (row.aborted)
        throw new BackendError('Photo non enregistrée. Sélectionnez-la à nouveau.', 'rejected');
      if (typeof row.revision !== 'number')
        throw new BackendError('Résultat à vérifier par une reprise.', 'uncertain');
      return row as unknown as MutationReceipt;
    }
    const row = object(
      await this.rpc('mutate_reserve', {
        p_request_id: requestId,
        p_reserve_id: reserveId,
        p_action: command.action,
        p_payload: command.payload,
      }),
    );
    if (typeof row.revision !== 'number')
      throw new BackendError('Résultat à vérifier par une reprise.', 'uncertain');
    return row as unknown as MutationReceipt;
  }
}
