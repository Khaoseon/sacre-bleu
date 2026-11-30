import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Plus, ShoppingBasket, Trash2, X } from 'lucide-react';
import { t, message, number, productName } from '../i18n';
import {
  MAX_QUANTITY,
  id as newId,
  productCodes,
  units,
  type Product,
  type State,
  type Unit,
} from '../model';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { Modal, ProductAttribution, ProductImage, Quantity, packageLabel } from '../components';
import { CategoryGrid, OptionalStepper, QuantityPad } from '../ui/ProductControls';
import { preparePhoto } from '../photos';
import { label } from '../i18n';

const THRESHOLD_QUIET_MS = 700;
type Status = { kind: 'idle' } | { kind: 'sending' } | { kind: 'error'; text: string };

/**
 * The single product sheet (N9): stock, threshold and target act at once (quiet writes,
 * « Envoi… » until the receipt); name, brand and package are saved by « Enregistrer », shown
 * only when they changed. Never takes the focus. Codes, list, photo and deletion at the end.
 */
export function ProductSheet({
  product,
  state,
  view,
  store,
  close,
  notify,
}: {
  product: Product;
  state: State;
  view: SharedView;
  store: SharedPantryStore;
  close: () => void;
  notify: (text: string, options?: { error?: boolean }) => void;
}) {
  const locked = !store.writable;
  const waiting = !!view.rows[product.id];
  const [fields, setFields] = useState(() => editable(product));
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [fixing, setFixing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [code, setCode] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  // A write already sent when the sheet closes still reports its refusal (global message).
  const open = useRef(true);
  useEffect(
    () => () => {
      open.current = false;
    },
    [],
  );
  const settle = (outcome: { status: string; message?: string }) => {
    if (open.current)
      setStatus(
        outcome.status === 'done'
          ? { kind: 'idle' }
          : { kind: 'error', text: outcome.message ?? '' },
      );
    else if (outcome.status !== 'done' && outcome.message) notify(outcome.message, { error: true });
  };
  // Threshold and target: a local draft, sent after a short pause, then the confirmed value.
  const [draft, setDraft] = useState<{ minimum: number | null; target: number | null } | null>(
    null,
  );
  const minimum = draft ? draft.minimum : (product.minimum ?? null);
  const target = draft ? draft.target : (product.target ?? null);
  // A change not sent yet when the sheet closes is sent at once, not lost; out of the sheet
  // it is not quiet, so a refusal still reaches the user (global message).
  const unsent = useRef<typeof draft>(null);
  useEffect(() => {
    unsent.current = draft;
  }, [draft]);
  useEffect(
    () => () => {
      const last = unsent.current;
      if (last) store.submitThresholds(product.id, last.minimum, last.target, false);
    },
    [product.id, store],
  );
  useEffect(() => {
    if (!draft) return;
    const timer = setTimeout(async () => {
      unsent.current = null;
      const submitted = store.submitThresholds(product.id, draft.minimum, draft.target);
      if (!submitted) {
        setDraft(null);
        setStatus({ kind: 'error', text: 'Actualisez la réserve avant de la modifier.' });
        return;
      }
      setStatus({ kind: 'sending' });
      const outcome = await submitted.settled;
      if (open.current) setDraft(null);
      settle(outcome);
    }, THRESHOLD_QUIET_MS);
    return () => clearTimeout(timer);
  }, [draft, product.id, store]);
  const dirty = JSON.stringify(fields) !== JSON.stringify(editable(product));
  const sending = status.kind === 'sending';
  const listed = state.shopping.find((i) => i.productId === product.id && !i.checked);

  async function quiet(write: () => ReturnType<SharedPantryStore['submitProductUpdate']>) {
    const submitted = write();
    if (!submitted) {
      setStatus({ kind: 'error', text: 'Actualisez la réserve avant de la modifier.' });
      return false;
    }
    setStatus({ kind: 'sending' });
    const outcome = await submitted.settled;
    settle(outcome);
    return outcome.status === 'done';
  }
  const size = fields.size.trim() ? Number(fields.size.replace(',', '.')) : null;
  const sizeValid = size === null || (Number.isFinite(size) && size > 0 && size <= 99999);

  return (
    <Modal title={productName(product)} close={close}>
      <div className="sheet-head">
        <ProductImage product={product} describe />
        <div>
          <p className="sheet-meta">
            {[product.brand, packageLabel(product)].filter(Boolean).join(' · ') || ' '}
          </p>
          <Quantity
            name={productName(product)}
            value={product.quantity}
            locked={locked}
            pending={view.stock[product.id]}
            refused={!!view.refused[product.id]}
            onChange={(delta) => store.changeStock(product, delta)}
            onValueClick={() => setFixing(true)}
          />
        </div>
      </div>
      <div className="sheet-status" role="status" aria-live="polite">
        {sending || waiting ? (
          <span className="pending-text">
            <span className="spin" aria-hidden="true" /> {t('Envoi…')}
          </span>
        ) : status.kind === 'error' ? (
          <span className="form-error">{message(status.text)}</span>
        ) : null}
      </div>
      <div className="sheet-pair">
        <fieldset disabled={locked || sending}>
          <legend>{t('Seuil d’alerte')}</legend>
          <OptionalStepper
            value={minimum}
            floor={1}
            none={t('Ne pas surveiller')}
            text={(n) => t('Alerter sous {0}', { 0: number(n) })}
            lower={t('Seuil plus bas')}
            higher={t('Seuil plus haut')}
            onChange={(next) =>
              setDraft({
                minimum: next,
                target: next === null || (target !== null && target < next) ? null : target,
              })
            }
          />
        </fieldset>
        <fieldset disabled={locked || sending || minimum === null}>
          <legend>{t('Cible')}</legend>
          <OptionalStepper
            value={target}
            floor={Math.max(1, minimum ?? 1)}
            none={minimum === null ? t('Sans seuil, pas de cible') : t('Racheter jusqu’au seuil')}
            text={(n) => t('Racheter jusqu’à {0}', { 0: number(n) })}
            lower={t('Cible plus basse')}
            higher={t('Cible plus haute')}
            onChange={(next) => setDraft({ minimum, target: next })}
          />
        </fieldset>
      </div>
      <fieldset className="sheet-section" disabled={locked || sending}>
        <legend>{t('Catégorie')}</legend>
        <CategoryGrid
          categories={state.categories}
          value={product.category?.id ?? null}
          onChange={(category) =>
            void quiet(() => store.submitProductUpdate(product.id, { category_id: category }))
          }
        />
      </fieldset>
      <fieldset className="sheet-section sheet-fields" disabled={locked || sending}>
        <legend>{t('Description')}</legend>
        <label>
          {t('Nom')}
          <input
            value={fields.name}
            maxLength={120}
            onChange={(e) => setFields({ ...fields, name: e.target.value })}
          />
        </label>
        <label>
          {t('Marque')}
          <input
            value={fields.brand}
            maxLength={80}
            onChange={(e) => setFields({ ...fields, brand: e.target.value })}
          />
        </label>
        <div className="field-row">
          <label>
            {t('Contenance')}
            <input
              value={fields.size}
              inputMode="decimal"
              maxLength={8}
              onChange={(e) => setFields({ ...fields, size: e.target.value })}
            />
          </label>
          <label>
            {t('Unité')}
            <select
              value={fields.unit}
              onChange={(e) => setFields({ ...fields, unit: e.target.value as Unit })}
            >
              {units.map((u) => (
                <option key={u} value={u}>
                  {label(u)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {dirty && (
          <button
            className="btn"
            data-block
            disabled={!fields.name.trim() || !sizeValid}
            onClick={async () => {
              const saved = await quiet(() =>
                store.submitProductUpdate(product.id, {
                  name: fields.name.trim(),
                  brand: fields.brand.trim() || null,
                  size,
                  unit: size === null ? null : fields.unit,
                }),
              );
              if (saved) notify(t('Produit enregistré.'));
            }}
          >
            <Check size={18} aria-hidden="true" /> {t('Enregistrer')}
          </button>
        )}
      </fieldset>
      <fieldset className="sheet-section" disabled={locked || sending}>
        <legend>{t('Codes-barres')}</legend>
        <ul className="code-list">
          {productCodes(product).map((c, index) => (
            <li key={c}>
              <span className="scan-code">{c}</span>
              {index === 0 && productCodes(product).length > 1 && <small>{t('principal')}</small>}
              <button
                className="text-button"
                aria-label={
                  removing === c
                    ? t('Confirmer le retrait du code {0}', { 0: c })
                    : t('Retirer le code {0}', { 0: c })
                }
                onClick={async () => {
                  if (removing !== c) return setRemoving(c);
                  setRemoving(null);
                  await store.removeBarcode(product.id, c);
                }}
              >
                {removing === c ? t('Confirmer') : <X size={17} aria-hidden="true" />}
              </button>
            </li>
          ))}
          {!productCodes(product).length && (
            <li className="form-note">{t('Aucun code-barres.')}</li>
          )}
        </ul>
        <form
          className="code-add"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await store.addBarcode(product.id, code.trim())) setCode('');
          }}
        >
          <label className="sr-only" htmlFor={`code-${product.id}`}>
            {t('Ajouter un code-barres')}
          </label>
          <input
            id={`code-${product.id}`}
            value={code}
            inputMode="numeric"
            pattern="[0-9]{4,32}"
            maxLength={32}
            placeholder={t('Ajouter un code (autre emballage)')}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button
            className="icon-button"
            type="submit"
            disabled={!/^\d{4,32}$/.test(code)}
            aria-label={t('Ajouter ce code')}
          >
            <Plus size={19} aria-hidden="true" />
          </button>
        </form>
      </fieldset>
      <div className="sheet-actions">
        <button
          className="btn"
          data-variant="secondary"
          disabled={locked}
          onClick={async () => {
            if (await store.addShopping(product.name, 1, product.id))
              notify(t('« {0} » ajouté à la liste de courses.', { 0: productName(product) }));
          }}
        >
          <ShoppingBasket size={18} aria-hidden="true" />
          {listed
            ? t('Un de plus dans la liste (×{0})', { 0: number(listed.quantity) })
            : t('Ajouter à la liste')}
        </button>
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
              if (!(await store.savePhoto(product, data)))
                setStatus({ kind: 'error', text: store.getSnapshot().error });
            } catch (e) {
              setStatus({ kind: 'error', text: (e as Error).message });
            }
          }}
        />
        <button
          className="btn"
          data-variant="secondary"
          disabled={locked}
          onClick={() => photo.current?.click()}
        >
          <Camera size={18} aria-hidden="true" />{' '}
          {product.privatePhotoPath ? t('Changer la photo') : t('Prendre une photo')}
        </button>
        {product.privatePhotoPath && (
          <button
            className="btn"
            data-variant="quiet"
            disabled={locked}
            onClick={() => void store.removePhoto(product)}
          >
            {t('Retirer la photo')}
          </button>
        )}
      </div>
      {product.external && (
        <details className="image-attribution">
          <summary>{t('Source et crédits')}</summary>
          <ProductAttribution
            barcode={product.external.barcode}
            image={!product.privatePhotoPath && !!product.external.imageUrl}
          />
        </details>
      )}
      <button
        className="text-button danger-text"
        disabled={locked}
        onClick={async () => {
          if (!confirmDelete) return setConfirmDelete(true);
          if (await store.deleteProduct(product.id)) close();
        }}
      >
        <Trash2 size={17} aria-hidden="true" />{' '}
        {confirmDelete ? t('Confirmer la suppression') : t('Supprimer ce produit')}
      </button>
      {confirmDelete && (
        <p className="form-note">
          {t(
            'La fiche et son stock seront supprimés ; ses articles de courses resteront comme articles libres.',
          )}
        </p>
      )}
      {fixing && (
        <QuantityPad
          name={productName(product)}
          current={product.quantity}
          close={() => setFixing(false)}
          submit={(value) => {
            if (store.setStock(product, value)) setFixing(false);
          }}
        />
      )}
    </Modal>
  );
}

function editable(p: Product) {
  return {
    name: p.name,
    brand: p.brand ?? '',
    size: p.size ? String(p.size) : '',
    unit: (p.unit ?? 'g') as Unit,
  };
}

/** Creating a product from the search (N7): name prefilled, category, stock and threshold. */
export function CreateSheet({
  name,
  state,
  store,
  close,
  created,
}: {
  name: string;
  state: State;
  store: SharedPantryStore;
  close: () => void;
  created: (id: string) => void;
}) {
  const [value, setValue] = useState(name);
  const [category, setCategory] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [minimum, setMinimum] = useState<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [productId] = useState(newId);
  return (
    <Modal title={t('Nouveau produit')} close={close} canClose={() => !busy}>
      <label className="sheet-section">
        {t('Nom')}
        <input value={value} maxLength={120} onChange={(e) => setValue(e.target.value)} />
      </label>
      <fieldset className="sheet-section" disabled={busy}>
        <legend>{t('Catégorie')}</legend>
        <CategoryGrid categories={state.categories} value={category} onChange={setCategory} />
      </fieldset>
      <div className="sheet-pair">
        <fieldset disabled={busy}>
          <legend>{t('En stock')}</legend>
          <Quantity
            name={value}
            value={quantity}
            max={MAX_QUANTITY}
            onChange={(delta) => setQuantity(Math.max(0, quantity + delta))}
          />
        </fieldset>
        <fieldset disabled={busy}>
          <legend>{t('Seuil d’alerte')}</legend>
          <OptionalStepper
            value={minimum}
            floor={1}
            none={t('Ne pas surveiller')}
            text={(n) => t('Alerter sous {0}', { 0: number(n) })}
            lower={t('Seuil plus bas')}
            higher={t('Seuil plus haut')}
            onChange={(next) => {
              setMinimum(next);
              if (next === null || (target !== null && target < next)) setTarget(null);
            }}
          />
        </fieldset>
      </div>
      {minimum !== null && (
        <fieldset className="sheet-section" disabled={busy}>
          <legend>{t('Cible')}</legend>
          <OptionalStepper
            value={target}
            floor={minimum}
            none={t('Racheter jusqu’au seuil')}
            text={(n) => t('Racheter jusqu’à {0}', { 0: number(n) })}
            lower={t('Cible plus basse')}
            higher={t('Cible plus haute')}
            onChange={setTarget}
          />
        </fieldset>
      )}
      {error && (
        <p className="form-error" role="alert">
          {message(error)}
        </p>
      )}
      <button
        className="btn"
        data-size="lg"
        data-block
        disabled={busy || !value.trim() || !store.writable}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const ok = await store.saveProduct(
              {
                id: productId,
                name: value.trim(),
                quantity,
                minimum: minimum ?? undefined,
                target: target ?? undefined,
                category: state.categories.find((c) => c.id === category),
                updatedAt: new Date().toISOString(),
              },
              false,
            );
            if (ok) created(productId);
            else setError(store.getSnapshot().error || 'Impossible d’enregistrer le produit.');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? (
          <span className="spin" aria-hidden="true" />
        ) : (
          <Check size={20} aria-hidden="true" />
        )}
        {busy ? t('Enregistrement…') : t('Créer le produit')}
      </button>
    </Modal>
  );
}
