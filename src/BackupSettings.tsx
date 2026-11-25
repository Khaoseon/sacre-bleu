import { t, message } from './i18n';

import { useState, useSyncExternalStore } from 'react';
import { backupSnapshot, downloadBackup } from './storage';
import type { SharedPantryStore } from './backend/store';

/** Portable JSON export. It never refuses because of a photo: photos are excluded and said so. */
export function BackupSettings({ store }: { store: SharedPantryStore }) {
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const snapshot = view.snapshot;
  function exportCurrent() {
    setError('');
    setNotice('');
    try {
      if (!snapshot) return;
      downloadBackup(backupSnapshot(snapshot));
      setNotice(
        snapshot.products.some((p) => p.photo_path !== null)
          ? 'Export terminé. Les photos du foyer n’y sont pas incluses.'
          : 'Export terminé.',
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="account-section backup-settings">
      <h3>{t('Sauvegarde de la réserve')}</h3>
      <p>
        {t(
          'Export privé des produits, quantités, codes et courses. Sans comptes ni secrets. Conservez le fichier hors de Supabase, dans un emplacement personnel protégé : le JSON n’est pas chiffré.',
        )}
      </p>
      <p>
        {t(
          'Les images OFF restent en ligne. Les photos du foyer ne sont pas incluses dans le JSON.',
        )}
      </p>
      <button
        className="secondary-button"
        disabled={!snapshot || view.busy || !!view.pending}
        onClick={exportCurrent}
      >
        {t('Exporter la réserve JSON')}
      </button>
      {view.status !== 'ready' && (
        <p className="form-note">
          {t('Cet export utilise la dernière copie synchronisée, qui peut être ancienne.')}
        </p>
      )}
      {notice && <p role="status">{message(notice)}</p>}
      {error && (
        <p role="alert" className="form-error">
          {message(error)}
        </p>
      )}
    </section>
  );
}
