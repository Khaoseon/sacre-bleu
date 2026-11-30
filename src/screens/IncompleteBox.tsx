import { ChevronRight, Inbox } from 'lucide-react';
import { t, number, plural, productName } from '../i18n';
import type { State } from '../model';
import { ProductImage } from '../components';

/** Products created by a scan and not reviewed yet, newest first. Hidden when empty. */
export function IncompleteBox({
  state,
  rows,
  open,
}: {
  state: State;
  rows: Record<string, true>;
  open: (id: string) => void;
}) {
  const items = state.products
    .filter((p) => p.incompleteSince)
    .sort((a, b) => b.incompleteSince!.localeCompare(a.incompleteSince!));
  if (!items.length) return null;
  return (
    <section className="incomplete-box" aria-labelledby="incomplete-title">
      <h2 id="incomplete-title">
        <Inbox size={20} aria-hidden="true" /> {plural('incomplete', items.length)}
      </h2>
      <p className="form-note">{t('Créés au scan. Un appui pour les compléter, au calme.')}</p>
      {items.map((p) => (
        <button
          key={p.id}
          className="incomplete-item"
          onClick={() => open(p.id)}
          aria-busy={rows[p.id] || undefined}
        >
          <ProductImage product={p} />
          <span className="incomplete-text">
            <strong>{productName(p)}</strong>
            <small>
              {[
                p.name ? t('Catégorie et seuil à choisir') : p.barcode,
                t('stock {0}', { 0: number(p.quantity) }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </span>
          <span className="incomplete-go">
            {t('Compléter')} <ChevronRight size={18} aria-hidden="true" />
          </span>
        </button>
      ))}
    </section>
  );
}
