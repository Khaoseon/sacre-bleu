import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  Check,
  EyeOff,
  MoreHorizontal,
  Plus,
  ShoppingBasket,
  Sun,
  Trash2,
} from 'lucide-react';
import { t, number, categoryLabel, productName } from '../i18n';
import {
  MAX_QUANTITY,
  initial,
  inAlert,
  normalize,
  shoppingGroups,
  stockGroups,
  type ShoppingItem,
  type State,
} from '../model';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { Modal, Quantity, categoryIcon, packageLabel } from '../components';
import { SwipeRow } from '../ui/SwipeRow';
import { useShoppingMotion } from '../ui/useShoppingMotion';
import { readStoreMode, useWakeLock, writeStoreMode } from '../ui/useWakeLock';

export type Notify = (text: string, options?: { error?: boolean; undo?: () => void }) => void;

/**
 * Courses: the list computed from thresholds plus manual lines, by category. Checking never
 * changes stock; a line waits (aria-busy) until its receipt. Store mode keeps the screen on.
 */
export function CoursesScreen({
  state,
  view,
  store,
  locked,
  pill,
  active,
  draft,
  setDraft,
  notify,
  putAway,
}: {
  state: State;
  view: SharedView;
  store: SharedPantryStore;
  locked: boolean;
  pill: ReactNode;
  active: boolean;
  draft: string;
  setDraft: (value: string) => void;
  notify: Notify;
  putAway: () => void;
}) {
  const [storeMode, setStoreMode] = useState(readStoreMode);
  const wake = useWakeLock(active && storeMode);
  const [editing, setEditing] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const groups = shoppingGroups(state);
  const remaining = state.shopping.filter((i) => !i.checked).length;
  const checked = state.shopping.filter((i) => i.checked).length;
  const order = JSON.stringify(groups.map((g) => g.items.map((i) => i.id)));
  const listRef = useShoppingMotion(order, active);
  const members = view.snapshot?.members ?? [];
  const me = store.userId;
  useEffect(() => {
    if (editing && !state.shopping.some((i) => i.id === editing)) setEditing(null);
  }, [editing, state.shopping]);

  const author = (item: ShoppingItem) => {
    if (!item.createdBy) return null;
    const member = members.find((m) => m.user_id === item.createdBy);
    const name = member?.display_name ?? null;
    const mine = item.createdBy === me;
    return {
      letter: initial(name) || (mine ? t('V') : '?'),
      text: name
        ? t('ajouté par {0}', { 0: name })
        : mine
          ? t('ajouté par vous')
          : t('ajouté par l’autre membre'),
      mine,
    };
  };
  const send = async (
    item: ShoppingItem,
    patch: { checked?: boolean; quantity?: number; category_id?: string | null },
  ) => {
    const submitted = store.submitShopping(item.id, patch);
    if (!submitted) {
      notify(
        view.uncertain
          ? t('Reprenez la demande en attente avant une nouvelle action.')
          : t('Actualisez la réserve avant de la modifier.'),
        { error: true },
      );
      return;
    }
    const outcome = await submitted.settled;
    if (outcome.status !== 'done') notify(outcome.message, { error: true });
  };
  const remove = async (item: ShoppingItem) => {
    setRevealed(null);
    setEditing(null);
    const product = item.productId
      ? state.products.find((p) => p.id === item.productId)
      : undefined;
    const ok = await store.deleteShopping(item.id);
    if (!ok) return;
    notify(item.automatic ? t('Ignoré jusqu’au réassort.') : t('Article supprimé.'), {
      undo: () =>
        void store.addShopping(
          product ? product.name || item.name : item.name,
          Math.max(1, item.quantity),
          product?.id,
        ),
    });
  };
  const toggleStore = () => {
    const next = !storeMode;
    setStoreMode(next);
    writeStoreMode(next);
  };

  return (
    <div className="page courses-page" data-store-mode={storeMode || undefined}>
      <header className="page-heading">
        <img src="/logo.png" width="36" height="36" alt="" />
        <div className="heading-text">
          <h1>{t('Courses')}</h1>
          <p className="sub">
            {t('{0} à acheter', { 0: number(remaining) })}
            {checked > 0 && ` · ${t('{0} dans le caddie', { 0: number(checked) })}`}
          </p>
        </div>
        {pill}
        <button
          className="icon-button"
          aria-label={t('Options de la liste')}
          aria-expanded={menu}
          onClick={() => setMenu(true)}
        >
          <MoreHorizontal size={21} aria-hidden="true" />
        </button>
      </header>
      <button
        className="store-mode"
        aria-pressed={storeMode}
        onClick={toggleStore}
        data-wake={storeMode ? wake : undefined}
      >
        <Sun size={18} aria-hidden="true" />
        <span>
          <b>{t('Mode magasin')}</b>
          <small>
            {!storeMode
              ? t('Écran allumé et lignes plus hautes pendant les courses')
              : wake === 'on'
                ? t('Écran allumé tant que la liste est affichée')
                : wake === 'unsupported'
                  ? t('Lignes plus hautes ; ce navigateur ne peut pas garder l’écran allumé')
                  : wake === 'refused'
                    ? t('Lignes plus hautes ; le téléphone refuse de garder l’écran allumé')
                    : t('Lignes plus hautes')}
          </small>
        </span>
        <span className="switch" aria-hidden="true" />
      </button>
      <AddLine
        state={state}
        locked={locked}
        draft={draft}
        setDraft={setDraft}
        input={input}
        busy={adding}
        add={async (name, productId) => {
          if (locked || adding) return;
          setAdding(true);
          try {
            if (await store.addShopping(name, 1, productId)) {
              setDraft('');
              requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
            }
          } finally {
            setAdding(false);
          }
        }}
      />
      <section ref={listRef} className="list-groups" aria-label={t('Liste de courses')}>
        {groups.map((group) => {
          const Icon = categoryIcon(group.category);
          const key = group.category?.key ?? 'none';
          return (
            <section
              key={group.category?.id ?? 'none'}
              className="group"
              data-motion-id={`group:${group.category?.id ?? 'none'}`}
              aria-label={categoryLabel(group.category)}
            >
              <div className="group-head">
                <span
                  className="group-icon"
                  style={{ background: `var(--t-${key}, var(--t-none))` }}
                >
                  <Icon size={17} aria-hidden="true" />
                </span>
                <h2>{categoryLabel(group.category)}</h2>
                <span className="group-count">
                  {number(group.items.filter((i) => !i.checked).length)}
                </span>
              </div>
              <div className="card">
                {group.items.map((item) => {
                  const product = item.productId
                    ? state.products.find((p) => p.id === item.productId)
                    : undefined;
                  const waiting = !!view.rows[item.id];
                  const who = item.automatic ? null : author(item);
                  const name = product ? productName(product) : item.name;
                  const open = editing === item.id;
                  return (
                    <SwipeRow
                      key={item.id}
                      motionId={item.id}
                      locked={locked || waiting}
                      active={active}
                      open={revealed === item.id}
                      reveal={(value) => setRevealed(value ? item.id : null)}
                      remove={() => void remove(item)}
                      actionText={item.automatic ? t('Ignorer') : t('Supprimer')}
                      actionLabel={
                        item.automatic
                          ? t('Ignorer {0} jusqu’au réassort', { 0: name })
                          : t('Supprimer {0} des courses', { 0: name })
                      }
                      icon={item.automatic ? EyeOff : Trash2}
                    >
                      <article
                        className="line"
                        data-checked={item.checked || undefined}
                        aria-busy={waiting || undefined}
                      >
                        <button
                          className="line-check"
                          role="checkbox"
                          aria-checked={item.checked}
                          aria-label={`${item.checked ? t('Décocher') : t('Cocher')} ${name}`}
                          disabled={locked || waiting}
                          onClick={() => void send(item, { checked: !item.checked })}
                        >
                          <span className="box" aria-hidden="true">
                            {waiting ? (
                              <span className="spin" />
                            ) : (
                              item.checked && <Check size={18} />
                            )}
                          </span>
                          <span className="line-text">
                            <strong>{name}</strong>
                            <small>
                              {item.automatic && product ? (
                                <>
                                  <span className="tag">{t('auto')}</span>{' '}
                                  {[
                                    t('stock {0}', { 0: number(product.quantity) }),
                                    product.minimum !== undefined &&
                                      t('seuil {0}', { 0: number(product.minimum) }),
                                    product.target !== undefined &&
                                      t('cible {0}', { 0: number(product.target) }),
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </>
                              ) : (
                                <>
                                  {who && (
                                    <span
                                      className="avatar"
                                      data-mine={who.mine || undefined}
                                      aria-hidden="true"
                                    >
                                      {who.letter}
                                    </span>
                                  )}{' '}
                                  {[
                                    who?.text,
                                    product
                                      ? [product.brand, packageLabel(product)]
                                          .filter(Boolean)
                                          .join(' · ')
                                      : t('article libre'),
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </>
                              )}
                            </small>
                          </span>
                        </button>
                        <button
                          className="line-qty"
                          aria-expanded={open}
                          aria-label={t('Quantité de {0} : {1}. Modifier', {
                            0: name,
                            1: number(item.quantity),
                          })}
                          onClick={() => setEditing(open ? null : item.id)}
                        >
                          ×{number(item.quantity)}
                        </button>
                      </article>
                      {open && (
                        <div className="line-editor">
                          <Quantity
                            name={name}
                            value={item.quantity}
                            zeroAllowed={false}
                            max={MAX_QUANTITY}
                            locked={locked || waiting}
                            increaseLabel={t('Un {0} de plus à acheter', { 0: name })}
                            decreaseLabel={t('Un {0} de moins à acheter', { 0: name })}
                            onChange={(delta) =>
                              void send(item, { quantity: Math.max(1, item.quantity + delta) })
                            }
                          />
                          {!item.productId && (
                            <label className="line-category">
                              <span className="sr-only">{t('Catégorie de {0}', { 0: name })}</span>
                              <select
                                value={item.category?.id ?? ''}
                                disabled={locked || waiting}
                                onChange={(event) =>
                                  void send(item, { category_id: event.target.value || null })
                                }
                              >
                                <option value="">{categoryLabel(undefined)}</option>
                                {state.categories.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {categoryLabel(c)}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                          <button
                            className="btn"
                            data-variant="quiet"
                            disabled={locked || waiting}
                            onClick={() => void remove(item)}
                          >
                            {item.automatic ? (
                              <EyeOff size={17} aria-hidden="true" />
                            ) : (
                              <Trash2 size={17} aria-hidden="true" />
                            )}
                            {item.automatic ? t('Ignorer jusqu’au réassort') : t('Supprimer')}
                          </button>
                        </div>
                      )}
                    </SwipeRow>
                  );
                })}
              </div>
            </section>
          );
        })}
        {!state.shopping.length && (
          <div className="empty-state">
            <ShoppingBasket size={34} aria-hidden="true" />
            <h2>{t('Rien à acheter')}</h2>
            <p>
              {t(
                'Les produits passés sous leur seuil apparaissent ici tout seuls. Ajoutez le reste à la main.',
              )}
            </p>
          </div>
        )}
      </section>
      {checked > 0 && (
        <div className="dock">
          <button
            className="btn"
            data-size="lg"
            data-block
            onClick={putAway}
            disabled={!view.snapshot}
          >
            <Archive size={20} aria-hidden="true" />
            {t('Ranger les courses')} <small>· {number(checked)}</small>
          </button>
          <p>{t('Cocher ne change pas le stock.')}</p>
        </div>
      )}
      {menu && (
        <Modal title={t('Options de la liste')} close={() => setMenu(false)}>
          <div className="sheet-actions">
            <button
              className="btn"
              data-variant="secondary"
              data-block
              disabled={locked || !checked}
              onClick={async () => {
                if (await store.clearChecked()) setMenu(false);
              }}
            >
              <Trash2 size={18} aria-hidden="true" />
              {t('Retirer les articles cochés sans les ranger ({0})', { 0: number(checked) })}
            </button>
            <p className="form-note">
              {t(
                'Ils quittent la liste ; le stock ne change pas. Pour les mettre en réserve, utilisez « Ranger les courses ».',
              )}
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** One field: catalogue suggestions first (a linked line), else a free item. */
function AddLine({
  state,
  locked,
  draft,
  setDraft,
  input,
  busy,
  add,
}: {
  state: State;
  locked: boolean;
  draft: string;
  setDraft: (value: string) => void;
  input: React.RefObject<HTMLInputElement | null>;
  busy: boolean;
  add: (name: string, productId?: string) => void;
}) {
  const query = draft.trim();
  const matches = useMemo(
    () =>
      query
        ? stockGroups(state, { query })
            .flatMap((g) => g.items)
            .slice(0, 5)
        : [],
    [state, query],
  );
  const exact = matches.some((p) => normalize(p.name) === normalize(query));
  return (
    <div className="add-line">
      <form
        className="search-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (!query) return;
          if (matches.length === 1 && exact) add(matches[0].name, matches[0].id);
          else add(query);
        }}
      >
        <ShoppingBasket size={19} aria-hidden="true" />
        <label className="sr-only" htmlFor="shopping-entry">
          {t('Ajouter un article')}
        </label>
        <input
          id="shopping-entry"
          ref={input}
          value={draft}
          maxLength={120}
          autoComplete="off"
          enterKeyHint="done"
          placeholder={t('Ajouter un article')}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          className="add-button"
          type="submit"
          disabled={locked || busy || !query}
          aria-label={t('Ajouter « {0} »', { 0: query })}
        >
          {busy ? <span className="spin" /> : <Plus size={20} aria-hidden="true" />}
        </button>
      </form>
      {query && (
        <div className="suggestions" aria-label={t('Suggestions du catalogue')}>
          {matches.map((product) => {
            const listed = state.shopping.find((i) => i.productId === product.id && !i.checked);
            const Icon = categoryIcon(product.category);
            return (
              <button
                key={product.id}
                className="suggestion"
                disabled={locked || busy}
                onClick={() => add(product.name, product.id)}
              >
                <Icon size={18} aria-hidden="true" />
                <span>
                  <strong>{productName(product)}</strong>
                  <small>
                    {[
                      t('stock {0}', { 0: number(product.quantity) }),
                      inAlert(product) && t('sous le seuil'),
                      listed && t('déjà dans la liste · +1'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                <Plus size={18} aria-hidden="true" />
              </button>
            );
          })}
          {/* Always offered: a free item never merges with a product by its name. */}
          <button className="suggestion free" disabled={locked || busy} onClick={() => add(query)}>
            <Plus size={18} aria-hidden="true" />
            <span>
              <strong>{t('Ajouter « {0} »', { 0: query })}</strong>
              <small>{t('article libre, sans stock')}</small>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
