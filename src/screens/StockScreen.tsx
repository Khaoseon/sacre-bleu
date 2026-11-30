import { useState, type ReactNode } from 'react';
import { AlertTriangle, Plus, ScanLine, Search, Settings, ShoppingBasket, X } from 'lucide-react';
import { t, number, plural, categoryLabel, productName } from '../i18n';
import { inAlert, stockGroups, stockLevel, type Product, type State } from '../model';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { ProductImage, Quantity, categoryIcon, packageLabel } from '../components';
import { QuantityPad } from '../ui/ProductControls';
import { IncompleteBox } from './IncompleteBox';
import type { Notify } from './CoursesScreen';

/**
 * Stock: the screen for looking and adjusting. Groups by category in the order of the
 * reserve, chips that jump to a group, « Sous le seuil », a search that creates. The number
 * opens « Fixer à N », sent as a delta in the same batch as the ± taps.
 */
export function StockScreen({
  state,
  view,
  store,
  locked,
  pill,
  openDetail,
  create,
  openIncomplete,
  openSettings,
  openScanner,
  notify,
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
  openSettings: () => void;
  openScanner: () => void;
  notify: Notify;
}) {
  const [query, setQuery] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [fixing, setFixing] = useState<Product | null>(null);
  const [listing, setListing] = useState(false);
  const groups = stockGroups(state, { query, lowOnly });
  const complete = state.products.filter((p) => !p.incompleteSince);
  const low = complete.filter(inAlert).length;
  const shown = groups.reduce((n, g) => n + g.items.length, 0);
  const term = query.trim();
  const jump = (id: string) => {
    const target = document.getElementById(`stock-group-${id}`);
    if (!target) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    target.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  };
  const row = (p: Product) => {
    const pending = view.stock[p.id];
    const level = stockLevel(p);
    const meta = [p.brand, packageLabel(p)].filter(Boolean).join(' · ');
    return (
      <article
        className="stock-row"
        key={p.id}
        data-zero={p.quantity === 0 || undefined}
        data-low={level.state === 'low' || undefined}
      >
        <button
          className="stock-open"
          onClick={() => openDetail(p.id)}
          aria-label={t('Fiche de {0}', { 0: productName(p) })}
        >
          <ProductImage product={p} />
          <span className="stock-text">
            <strong>{productName(p)}</strong>
            {meta && <small>{meta}</small>}
            <small className="stock-state">
              {level.state === 'low' ? (
                <span className="tag low">
                  {p.quantity === 0
                    ? t('Épuisé · seuil {0}', { 0: number(p.minimum!) })
                    : t('Sous le seuil · {0}', { 0: number(p.minimum!) })}
                </span>
              ) : p.quantity === 0 ? (
                t('Épuisé')
              ) : p.minimum !== undefined ? (
                [
                  t('seuil {0}', { 0: number(p.minimum) }),
                  p.target !== undefined && t('cible {0}', { 0: number(p.target) }),
                ]
                  .filter(Boolean)
                  .join(' · ')
              ) : (
                t('Non surveillé')
              )}
            </small>
            {level.state !== 'untracked' && (
              <span className="gauge" aria-hidden="true" data-state={level.state}>
                <i style={{ width: `${Math.round(level.ratio * 100)}%` }} />
              </span>
            )}
          </span>
        </button>
        <Quantity
          name={productName(p)}
          value={p.quantity}
          locked={locked}
          pending={pending}
          refused={!!view.refused[p.id]}
          onChange={(delta) => store.changeStock(p, delta)}
          onValueClick={() => setFixing(p)}
        />
      </article>
    );
  };
  return (
    <div className="page stock-page">
      <header className="page-heading">
        <img src="/logo.png" width="36" height="36" alt="" />
        <div className="heading-text">
          <h1>{t('Stock')}</h1>
          <p className="sub">
            {plural('productCount', complete.length)}
            {low > 0 && ` · ${t('{0} sous le seuil', { 0: number(low) })}`}
          </p>
        </div>
        {pill}
        <button className="icon-button" aria-label={t('Réglages')} onClick={openSettings}>
          <Settings size={21} aria-hidden="true" />
        </button>
      </header>
      <div className="search-field" role="search">
        <Search size={19} aria-hidden="true" />
        <input
          aria-label={t('Rechercher un produit')}
          value={query}
          enterKeyHint="search"
          autoComplete="off"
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
      <div className="chips" aria-label={t('Aller à une catégorie')}>
        <button
          className="chip low-chip"
          aria-pressed={lowOnly}
          onClick={() => setLowOnly(!lowOnly)}
        >
          <AlertTriangle size={16} aria-hidden="true" />{' '}
          {t('Sous le seuil · {0}', { 0: number(low) })}
        </button>
        {groups.map((g) => {
          const Icon = categoryIcon(g.category);
          return (
            <button
              key={g.category?.id ?? 'none'}
              className="chip"
              onClick={() => jump(g.category?.id ?? 'none')}
            >
              <Icon size={16} aria-hidden="true" /> {categoryLabel(g.category)}
            </button>
          );
        })}
      </div>
      {!lowOnly && !term && <IncompleteBox state={state} rows={view.rows} open={openIncomplete} />}
      {groups.map((g) => {
        const Icon = categoryIcon(g.category);
        const key = g.category?.key ?? 'none';
        const id = g.category?.id ?? 'none';
        return (
          <section
            key={id}
            id={`stock-group-${id}`}
            className="group"
            aria-labelledby={`stock-title-${id}`}
          >
            <div className="group-head sticky">
              <span className="group-icon" style={{ background: `var(--t-${key}, var(--t-none))` }}>
                <Icon size={17} aria-hidden="true" />
              </span>
              <h2 id={`stock-title-${id}`} tabIndex={-1}>
                {categoryLabel(g.category)}
              </h2>
              <span className="group-count">{number(g.items.length)}</span>
            </div>
            <div className="card">{g.items.map(row)}</div>
          </section>
        );
      })}
      {shown === 0 && (
        <div className="empty-state">
          {term || lowOnly ? (
            <Search size={30} aria-hidden="true" />
          ) : (
            <img className="empty-mascot" src="/logo.png" width="80" height="80" alt="" />
          )}
          <h2>
            {term
              ? t('Aucun produit « {0} »', { 0: term })
              : lowOnly
                ? t('Rien sous le seuil')
                : t('Votre réserve commence ici')}
          </h2>
          <p>
            {term
              ? t('Créez-le, ou ajoutez-le seulement à la liste de courses.')
              : lowOnly
                ? t('Tout est au-dessus de son seuil.')
                : t('Scannez votre premier produit pour commencer.')}
          </p>
          {term && (
            <div className="empty-actions">
              <button className="btn" disabled={locked} onClick={() => create(term)}>
                <Plus size={18} aria-hidden="true" /> {t('Ajouter « {0} » au stock', { 0: term })}
              </button>
              <button
                className="btn"
                data-variant="secondary"
                disabled={locked || listing}
                onClick={async () => {
                  setListing(true);
                  try {
                    if (await store.addShopping(term, 1)) {
                      notify(t('« {0} » ajouté à la liste de courses.', { 0: term }));
                      setQuery('');
                    }
                  } finally {
                    setListing(false);
                  }
                }}
              >
                <ShoppingBasket size={18} aria-hidden="true" />{' '}
                {t('Ajouter « {0} » à la liste', { 0: term })}
              </button>
            </div>
          )}
          {!term && !lowOnly && (
            <button className="btn" data-variant="secondary" onClick={openScanner}>
              <ScanLine size={18} aria-hidden="true" /> {t('Ouvrir le scanner')}
            </button>
          )}
          {lowOnly && (
            <button className="btn" data-variant="secondary" onClick={() => setLowOnly(false)}>
              {t('Voir tous les produits')}
            </button>
          )}
        </div>
      )}
      {fixing && (
        <QuantityPad
          name={productName(fixing)}
          current={state.products.find((p) => p.id === fixing.id)?.quantity ?? fixing.quantity}
          close={() => setFixing(null)}
          submit={(value) => {
            if (store.setStock(fixing, value)) setFixing(null);
            else notify(t('Quantité non modifiée : actualisez la réserve.'), { error: true });
          }}
        />
      )}
    </div>
  );
}
