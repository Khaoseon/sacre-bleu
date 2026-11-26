import { useState, type ReactNode } from 'react';
import { ArrowRight, ScanLine, Search, Settings, ShoppingCart, X } from 'lucide-react';
import { t, label, number, restock, categoryLabel, productName } from '../i18n';
import { selectProducts, suggestions, type Product, type State } from '../model';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { ProductImage, Quantity, packageLabel } from '../components';
import { IncompleteBox } from './IncompleteBox';

/** Stock as it was before the redesign (phase 4 redraws it), on the new tokens. */
export function StockScreen({
  state,
  view,
  store,
  locked,
  pill,
  openDetail,
  create,
  openIncomplete,
  replenish,
  openSettings,
  openScanner,
}: {
  state: State;
  view: SharedView;
  store: SharedPantryStore;
  locked: boolean;
  pill: ReactNode;
  openDetail: (id: string) => void;
  /** A search without result offers to create the product (N7). */
  create: (name: string) => void;
  openIncomplete: (id: string) => void;
  replenish: () => void;
  openSettings: () => void;
  openScanner: () => void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('Tout');
  const complete = state.products.filter((p) => !p.incompleteSince);
  const visible = selectProducts({ ...state, products: complete }, query, category);
  const active = visible.filter((p) => p.quantity > 0);
  const empty = visible.filter((p) => p.quantity === 0);
  const low = suggestions(state);
  const filtered = !!query || category !== 'Tout';
  const row = (p: Product) => (
    <article className={`product-row ${p.quantity === 0 ? 'out-of-stock' : ''}`} key={p.id}>
      <button
        className="product-edit"
        onClick={() => openDetail(p.id)}
        aria-label={t('Détails de {0}', { 0: productName(p) })}
      >
        <ProductImage product={p} />
        <span className="product-details">
          <strong>{productName(p)}</strong>
          <span>
            {[p.brand, packageLabel(p)].filter(Boolean).join(' · ') ||
              (p.category && categoryLabel(p.category)) ||
              ''}
          </span>
          {p.quantity === 0 && <small>{t('Épuisé')}</small>}
          {p.minimum !== undefined && p.quantity < p.minimum && p.quantity > 0 && (
            <small>
              {t('Stock bas · minimum')} {number(p.minimum)}
            </small>
          )}
        </span>
      </button>
      <Quantity
        name={productName(p)}
        value={p.quantity}
        locked={locked}
        pending={view.stock[p.id]}
        refused={!!view.refused[p.id]}
        onChange={(delta) => store.changeStock(p, delta)}
      />
    </article>
  );
  return (
    <div className="page">
      <header className="page-heading">
        <img src="/logo.png" width="36" height="36" alt="" />
        <h1>{t('Stock')}</h1>
        {pill}
        <button className="icon-button" aria-label={t('Réglages')} onClick={openSettings}>
          <Settings size={21} aria-hidden="true" />
        </button>
      </header>
      <div className="stock-tools">
        <div className="search-input">
          <Search size={19} aria-hidden="true" />
          <input
            aria-label={t('Rechercher un produit')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('Rechercher un produit')}
          />
          {query && (
            <button
              className="clear-search"
              aria-label={t('Effacer la recherche')}
              onClick={() => setQuery('')}
            >
              <X size={17} />
            </button>
          )}
        </div>
      </div>
      <div className="category-tabs" aria-label={t('Filtrer par catégorie')}>
        {[
          { id: 'Tout', text: label('Tout') },
          ...state.categories
            .filter((c) => complete.some((p) => p.category?.id === c.id))
            .map((c) => ({ id: c.id, text: categoryLabel(c) })),
          ...(complete.some((p) => !p.category)
            ? [{ id: 'none', text: categoryLabel(undefined) }]
            : []),
        ].map((c) => (
          <button
            key={c.id}
            aria-pressed={category === c.id}
            className={category === c.id ? 'active' : ''}
            onClick={() => setCategory(c.id)}
          >
            {c.text}
          </button>
        ))}
      </div>
      <IncompleteBox state={state} rows={view.rows} open={openIncomplete} />
      {low.length > 0 && (
        <div className="suggestion-banner">
          <span className="suggestion-icon">
            <ShoppingCart size={19} aria-hidden="true" />
          </span>
          <div>
            <strong>{restock(low.length)}</strong>
            <span>{t('Un petit tour dans la liste de courses ?')}</span>
          </div>
          <button onClick={replenish}>
            {t('Voir')} <ArrowRight size={17} aria-hidden="true" />
          </button>
        </div>
      )}
      <section className="stock-list" aria-label={t('Produits en stock')}>
        <div className="list-heading">
          <span>
            {t('PRODUIT')} <small>{number(visible.length)}</small>
          </span>
          <span>{t('EN STOCK')}</span>
        </div>
        {active.map(row)}
        {empty.length > 0 && (
          <div className="empty-heading">
            {t('Épuisés')} <small>{number(empty.length)}</small>
          </div>
        )}
        {empty.map(row)}
        {visible.length === 0 && (
          <div className="empty-state">
            {filtered ? (
              <Search size={30} aria-hidden="true" />
            ) : (
              <img className="empty-mascot" src="/logo.png" width="80" height="80" alt="" />
            )}
            <h2>{filtered ? t('Aucun produit trouvé') : t('Votre réserve commence ici')}</h2>
            <p>
              {filtered
                ? t('Essayez un autre nom ou une autre catégorie.')
                : t('Scannez votre premier produit pour commencer.')}
            </p>
            {query.trim() && (
              <button className="btn" disabled={locked} onClick={() => create(query.trim())}>
                {t('Ajouter « {0} » au stock', { 0: query.trim() })}
              </button>
            )}
            <button
              className="secondary-button"
              onClick={() => {
                if (filtered) {
                  setQuery('');
                  setCategory('Tout');
                } else openScanner();
              }}
            >
              {filtered ? (
                t('Voir tous les produits')
              ) : (
                <>
                  <ScanLine size={18} aria-hidden="true" /> {t('Ouvrir le scanner')}
                </>
              )}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
