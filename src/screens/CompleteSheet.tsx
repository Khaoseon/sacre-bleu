import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Minus, Plus, Search, Trash2 } from 'lucide-react';
import { t, message, number, categoryLabel, productName } from '../i18n';
import { MAX_QUANTITY, type Product, type State } from '../model';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { Modal, ProductImage, categoryIcon, packageLabel } from '../components';
import { preparePhoto } from '../photos';
import type { ProductProvider } from '../productInfo';

/**
 * Completing a product created by a scan. Nothing takes the focus: the keyboard only opens
 * if the name field is touched. Category by icon, threshold by stepper, an optional photo,
 * and « C'est un produit que j'ai déjà » to merge a new code into an existing product.
 */
export function CompleteSheet({
  product,
  state,
  view,
  store,
  provider,
  close,
}: {
  product: Product;
  state: State;
  view: SharedView;
  store: SharedPantryStore;
  provider?: ProductProvider;
  close: () => void;
}) {
  const [name, setName] = useState(product.name);
  const [category, setCategory] = useState(product.category?.id ?? null);
  const [minimum, setMinimum] = useState<number | null>(product.minimum ?? null);
  const [merging, setMerging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [lookup, setLookup] = useState<'idle' | 'loading' | 'missing'>('idle');
  const locked = !store.writable || busy || !!view.rows[product.id];
  const photo = useRef<HTMLInputElement>(null);
  // A nameless product asks Open Food Facts once more (the scan may have hit its 6 s slot).
  useEffect(() => {
    if (product.name || !product.barcode || !provider) return;
    const controller = new AbortController();
    setLookup('loading');
    void provider
      .lookup(product.barcode, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.status === 'found' && result.product.name) {
          setName((current) => current || result.product.name!);
          const key = result.product.categoryKey;
          const proposed = state.categories.find((c) => c.key === key);
          if (proposed) setCategory((current) => current ?? proposed.id);
          setLookup('idle');
        } else setLookup('missing');
      })
      .catch(() => setLookup('missing'));
    return () => controller.abort();
  }, [product.id]);
  async function run(write: () => Promise<boolean>) {
    setBusy(true);
    setError('');
    try {
      if (await write()) close();
      else setError(store.getSnapshot().error || 'Impossible d’enregistrer le produit.');
    } finally {
      setBusy(false);
    }
  }
  const candidates = state.products
    .filter((p) => p.id !== product.id && !p.incompleteSince)
    .sort(
      (a, b) =>
        Number(b.category?.id === category) - Number(a.category?.id === category) ||
        a.name.localeCompare(b.name, 'fr'),
    );
  if (merging)
    return (
      <Modal title={t('C’est un produit que j’ai déjà')} close={() => setMerging(false)}>
        <p className="form-note">
          {t(
            'Le code {0} et le stock ({1}) passent sur le produit choisi, qui garde aussi son code actuel.',
            {
              0: product.barcode ?? '',
              1: number(product.quantity),
            },
          )}
        </p>
        <ul className="merge-list">
          {candidates.map((p) => (
            <li key={p.id}>
              <button
                className="merge-item"
                disabled={locked}
                onClick={() => void run(() => store.mergeProduct(product.id, p.id))}
              >
                <ProductImage product={p} />
                <span>
                  <strong>{productName(p)}</strong>
                  <small>
                    {[
                      p.category && categoryLabel(p.category),
                      packageLabel(p),
                      t('stock {0}', { 0: number(p.quantity) }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {!candidates.length && <p>{t('Aucun autre produit dans la réserve.')}</p>}
        {error && (
          <p className="form-error" role="alert">
            {message(error)}
          </p>
        )}
      </Modal>
    );
  return (
    <Modal title={productName({ name: name || product.name })} close={close}>
      <div className="complete-head">
        <ProductImage product={product} />
        <p>
          <span className="scan-code">{product.barcode}</span>
          <br />
          {t('stock {0}', { 0: number(product.quantity) })}
          {product.external && ' · Open Food Facts'}
        </p>
      </div>
      <fieldset className="complete-step" disabled={locked}>
        <legend>{t('Catégorie')}</legend>
        <div className="category-grid">
          {state.categories.map((c) => {
            const Icon = categoryIcon(c);
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={category === c.id}
                style={{ background: c.key ? `var(--t-${c.key})` : 'var(--t-none)' }}
                onClick={() => setCategory(category === c.id ? null : c.id)}
              >
                <Icon size={22} aria-hidden="true" />
                <span>{categoryLabel(c)}</span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="complete-step" disabled={locked}>
        <legend>{t('Seuil d’alerte')}</legend>
        <div className="threshold">
          <button
            type="button"
            className="quantity-button"
            aria-label={t('Seuil plus bas')}
            disabled={minimum === null}
            onClick={() => setMinimum(minimum && minimum > 1 ? minimum - 1 : null)}
          >
            <Minus size={18} />
          </button>
          <output aria-live="polite">
            {minimum === null
              ? t('Ne pas surveiller')
              : t('Alerter sous {0}', { 0: number(minimum) })}
          </output>
          <button
            type="button"
            className="quantity-button"
            aria-label={t('Seuil plus haut')}
            disabled={(minimum ?? 0) >= MAX_QUANTITY}
            onClick={() => setMinimum((minimum ?? 0) + 1)}
          >
            <Plus size={18} />
          </button>
        </div>
      </fieldset>
      <label className="complete-step">
        {t('Nom')}
        <input
          value={name}
          maxLength={120}
          disabled={locked}
          onChange={(event) => setName(event.target.value)}
          placeholder={lookup === 'loading' ? t('Recherche du produit…') : t('Nom du produit')}
        />
        {lookup === 'missing' && !name && (
          <small className="form-note">
            <Search size={14} aria-hidden="true" />{' '}
            {t('Produit absent d’Open Food Facts. Donnez-lui un nom.')}
          </small>
        )}
      </label>
      <div className="complete-actions">
        <input
          ref={photo}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            try {
              const data = await preparePhoto(file);
              setBusy(true);
              if (!(await store.savePhoto(product, data))) setError(store.getSnapshot().error);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        />
        <button
          className="btn"
          data-variant="secondary"
          disabled={locked}
          onClick={() => photo.current?.click()}
        >
          <Camera size={18} aria-hidden="true" /> {t('Prendre une photo')}
        </button>
        <button
          className="btn"
          data-variant="secondary"
          disabled={locked}
          onClick={() => setMerging(true)}
        >
          {t('C’est un produit que j’ai déjà')}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {message(error)}
        </p>
      )}
      <button
        className="btn"
        data-size="lg"
        data-block
        disabled={locked || !name.trim()}
        onClick={() =>
          void run(() =>
            store.completeProduct({
              product_id: product.id,
              name: name.trim(),
              category_id: category,
              minimum,
            }),
          )
        }
      >
        <Check size={20} aria-hidden="true" /> {busy ? t('Enregistrement…') : t('C’est bon')}
      </button>
      <button
        className="text-button danger-text"
        disabled={locked}
        onClick={() =>
          confirmDelete ? void run(() => store.deleteProduct(product.id)) : setConfirmDelete(true)
        }
      >
        <Trash2 size={17} aria-hidden="true" />{' '}
        {confirmDelete ? t('Confirmer la suppression') : t('Supprimer ce produit')}
      </button>
    </Modal>
  );
}
