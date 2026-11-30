import { useEffect, useState } from 'react';
import { CloudOff, RefreshCw, TriangleAlert, Clock } from 'lucide-react';
import { t, message, number, locale } from '../i18n';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { Modal } from '../components';

/** A write left waiting this long shows "N en attente" (quick writes never flicker). */
const PENDING_VISIBLE_MS = 2000;
type Kind = 'offline' | 'stale' | 'uncertain' | 'pending' | 'problem';

export function pillState(
  view: SharedView,
  writable: boolean,
  pendingSince: number | null,
  now: number,
): Kind | null {
  if (view.uncertain) return 'uncertain';
  if (view.status === 'offline') return 'offline';
  if (view.status !== 'ready') return 'stale';
  // A readable reserve that refuses writes: the local journal cannot be trusted.
  if (view.cacheError || !writable) return 'problem';
  if (view.queue.length && pendingSince !== null && now - pendingSince >= PENDING_VISIBLE_MS)
    return 'pending';
  return null;
}

/** The only sync indicator: nothing when all is well. A tap explains and offers the action. */
export function StatusPill({ view, store }: { view: SharedView; store: SharedPantryStore }) {
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const busy = view.queue.length > 0;
  useEffect(() => {
    if (!busy) {
      setSince(null);
      return;
    }
    const start = Date.now();
    setSince(start);
    const timer = setTimeout(() => setNow(Date.now()), PENDING_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [busy]);
  const kind = pillState(view, store.writable, since, Math.max(now, since ?? 0));
  if (!kind) return null;
  const labels: Record<Kind, string> = {
    offline: t('Hors ligne · consultation'),
    stale: t('Copie à actualiser'),
    uncertain: t('{0} à vérifier', { 0: number(1) }),
    pending: t('{0} en attente', { 0: number(view.queue.length) }),
    problem: t('À vérifier'),
  };
  const Icon =
    kind === 'offline'
      ? CloudOff
      : kind === 'pending'
        ? Clock
        : kind === 'stale'
          ? RefreshCw
          : TriangleAlert;
  return (
    <>
      <button className="pill" data-kind={kind} onClick={() => setOpen(true)}>
        <Icon size={16} aria-hidden="true" />
        <span>{labels[kind]}</span>
      </button>
      {open && (
        <Modal title={labels[kind]} close={() => setOpen(false)}>
          <p>
            {kind === 'offline'
              ? t(
                  'Le dernier stock connu reste consultable. Les modifications reprennent avec le réseau.',
                )
              : kind === 'stale'
                ? t(
                    'La copie affichée n’a pas pu être actualisée. Rien n’est modifiable avant une actualisation réussie.',
                  )
                : kind === 'uncertain'
                  ? t(
                      'Une demande est partie sans réponse. Elle est reprise automatiquement avec la même clé : elle ne sera jamais comptée deux fois.',
                    )
                  : kind === 'pending'
                    ? t(
                        'Des modifications attendent la réponse du serveur. Elles ne sont pas encore enregistrées.',
                      )
                    : message(view.cacheError || view.error)}
          </p>
          {view.syncedAt && (
            <p className="form-note">
              {t('Dernière synchronisation :')} {new Date(view.syncedAt).toLocaleString(locale())}
            </p>
          )}
          <button
            className="btn"
            data-block
            disabled={view.writing && kind !== 'uncertain'}
            onClick={() => {
              void (kind === 'uncertain' ? store.resume() : store.refresh());
              setOpen(false);
            }}
          >
            {kind === 'uncertain' ? t('Reprendre la demande') : t('Actualiser')}
          </button>
        </Modal>
      )}
    </>
  );
}
