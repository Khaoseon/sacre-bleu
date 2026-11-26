import { useEffect, useState, type ReactNode } from 'react';
import { Archive, Check, CircleHelp, ScanLine, ShoppingBasket, Trash2, X } from 'lucide-react';
import { t, message, number, categoryLabel, productName, useLanguage } from './i18n';
import type { DisplayMessage } from './i18n';
import {
  Modal,
  ProductForm,
  ProductImage,
  ProductAttribution,
  Quantity,
  packageLabel,
  type Editor,
} from './components';
import { ScanRecognition, type Product } from './model';
import type { ThemeController } from './AppearanceSettings';
import { snapshotState, type SharedPantryStore, type SharedView } from './backend/store';
import type { ProductProvider } from './productInfo';
import { useUpdateBlocker } from './AppUpdates';
import { Shopping, Replenishment } from './Shopping';
import { ScanSession } from './scanner/session';
import { diagnostics } from './scanner/diagnostics';
import { playFeedback } from './scanner/feedback';
import { StatusPill } from './ui/StatusPill';
import { ScannerScreen, useSession } from './screens/ScannerScreen';
import { StockScreen } from './screens/StockScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { CompleteSheet } from './screens/CompleteSheet';

export type Page = 'scanner' | 'stock' | 'courses' | 'settings';
const pages: Page[] = ['scanner', 'stock', 'courses', 'settings'];
/** ?page=courses / ?mode=remove (PWA shortcuts), read once then removed from the address. */
function initialPage(): Page {
  if (typeof location === 'undefined') return 'scanner';
  const params = new URLSearchParams(location.search);
  const page = params.get('page') as Page | null;
  return page && pages.includes(page) ? page : 'scanner';
}

/** The app frame: Scanner (opening screen), Stock, Courses, Settings; one toast zone. */
export default function App({
  theme,
  shared,
  accountSettings,
  productProvider,
}: {
  theme: ThemeController;
  shared: { store: SharedPantryStore; view: SharedView };
  accountSettings?: ReactNode;
  productProvider?: ProductProvider;
}) {
  useLanguage();
  const { store, view } = shared;
  const state = snapshotState(view.snapshot!, 'name');
  const locked = !store.writable;
  const [page, setPage] = useState<Page>(initialPage);
  const [session] = useState(
    () =>
      new ScanSession({
        store,
        provider: productProvider,
        feedback: playFeedback,
        log: (kind, detail) => diagnostics.record(kind, detail),
      }),
  );
  useEffect(() => {
    session.attach();
    const params = new URLSearchParams(location.search);
    if (params.get('mode') === 'remove') session.setMode(-1);
    if (params.has('page') || params.has('mode')) history.replaceState(null, '', location.pathname);
    return () => session.dispose();
  }, [session]);
  const [recognition] = useState(() => new ScanRecognition());
  const scan = useSession(session);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [completeId, setCompleteId] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deleting, setDeleting] = useState<Product | null>(null);
  const [replenishment, setReplenishment] = useState(false);
  const [shoppingName, setShoppingName] = useState('');
  const detail = state.products.find((p) => p.id === detailId);
  const completing = state.products.find((p) => p.id === completeId);
  useEffect(() => {
    if (detailId && !detail) setDetailId(null);
    if (completeId && !completing) setCompleteId(null);
  }, [detailId, detail, completeId, completing]);
  // Leaving a screen sends the grouped taps at once.
  useEffect(() => {
    void store.flush();
    window.scrollTo({ top: 0 });
  }, [page, store]);
  const [feedback, setFeedback] = useState<{ text: DisplayMessage; error?: boolean } | null>(null);
  useEffect(() => {
    if (view.error && !view.uncertain) setFeedback({ text: view.error, error: true });
    else if (view.notice) setFeedback({ text: view.notice });
    else setFeedback(null);
  }, [view.error, view.notice, view.completed, view.uncertain]);
  useEffect(() => {
    if (!feedback || feedback.error) return;
    const timer = setTimeout(() => setFeedback(null), 5000);
    return () => clearTimeout(timer);
  }, [feedback]);
  useEffect(() => {
    if (view.completionLabel === 'Produit supprimé.') setDeleting(null);
  }, [view.completed]);
  useUpdateBlocker(() => {
    if (store.getSnapshot().queue.length)
      return 'Terminez ou vérifiez l’opération en cours avant d’actualiser.';
    if (editor || detailId || deleting || replenishment || completeId)
      return 'Terminez ou fermez le formulaire ouvert avant d’actualiser.';
    if (shoppingName) return 'Terminez ou effacez la saisie dans À acheter avant d’actualiser.';
    if (page === 'scanner') return 'Revenez à Stock ou À acheter avant d’actualiser.';
    return null;
  });
  const incomplete = state.products.filter((p) => p.incompleteSince).length;
  const remaining = state.shopping.filter((i) => !i.checked).length;
  const pill = <StatusPill view={view} store={store} />;
  const go = (next: Page) => {
    setPage(next);
    setFeedback(null);
  };
  const showToast = feedback && page !== 'scanner' && page !== 'settings';
  return (
    <div className="app-shell" data-page={page}>
      <main className="app-main" id="main-content">
        {page === 'scanner' && (
          <ScannerScreen
            session={session}
            recognition={recognition}
            view={view}
            state={state}
            pill={pill}
            openIncomplete={setCompleteId}
          />
        )}
        <div hidden={page !== 'stock'} className="screen-stock">
          <StockScreen
            state={state}
            view={view}
            store={store}
            locked={locked}
            pill={pill}
            openDetail={(id) => {
              const product = state.products.find((p) => p.id === id);
              if (product?.incompleteSince) setCompleteId(id);
              else setDetailId(id);
            }}
            create={(name) => setEditor({ name })}
            openIncomplete={setCompleteId}
            replenish={() => setReplenishment(true)}
            openSettings={() => go('settings')}
            openScanner={() => go('scanner')}
          />
        </div>
        <div hidden={page !== 'courses'} className="page screen-courses">
          <header className="page-heading">
            <img src="/logo.png" width="36" height="36" alt="" />
            <h1>{t('Courses')}</h1>
            {pill}
          </header>
          <Shopping
            active={page === 'courses'}
            noticeBlocked={!!feedback?.error}
            state={state}
            locked={locked}
            pendingRows={view.rows}
            draft={shoppingName}
            setDraft={setShoppingName}
            add={(name, quantity, productId) => store.addShopping(name, quantity, productId)}
            restore={async (item) => {
              const restored = await store.addShopping(
                item.name,
                Math.max(1, item.quantity),
                item.productId,
              );
              return restored === true ? true : store.getSnapshot().uncertain ? 'pending' : false;
            }}
            replenish={() => setReplenishment(true)}
            update={(id, patch) => void store.updateShopping(id, patch)}
            remove={async (id) => {
              setFeedback(null);
              return store.deleteShopping(id);
            }}
            clear={() => void store.clearChecked()}
          />
        </div>
        {page === 'settings' && (
          <SettingsScreen
            theme={theme}
            view={view}
            accountSettings={accountSettings}
            productProvider={productProvider}
            back={() => go('stock')}
          />
        )}
      </main>
      <nav className="tabbar" aria-label={t('Navigation principale')}>
        <button
          aria-current={page === 'stock' || page === 'settings' ? 'page' : undefined}
          onClick={() => go('stock')}
        >
          <Archive size={24} aria-hidden="true" />
          <span>{t('Stock')}</span>
          {incomplete > 0 && (
            <span className="badge" aria-label={t('{0} à compléter', { 0: number(incomplete) })}>
              {number(incomplete)}
            </span>
          )}
        </button>
        <button
          className="tab-scan"
          aria-current={page === 'scanner' ? 'page' : undefined}
          aria-label={t('Scanner')}
          onClick={() => go('scanner')}
        >
          <ScanLine size={30} aria-hidden="true" />
          {page !== 'scanner' && scan.count > 0 && <span className="tab-dot" aria-hidden="true" />}
        </button>
        <button
          aria-current={page === 'courses' ? 'page' : undefined}
          onClick={() => go('courses')}
        >
          <ShoppingBasket size={24} aria-hidden="true" />
          <span>{t('Courses')}</span>
          {remaining > 0 && (
            <span className="badge" aria-label={t('{0} à acheter', { 0: number(remaining) })}>
              {number(remaining)}
            </span>
          )}
        </button>
      </nav>
      <div className="toast-zone">
        {showToast && (
          <div
            className={`toast ${feedback.error ? 'error' : ''}`}
            role={feedback.error ? 'alert' : 'status'}
          >
            {feedback.error ? (
              <CircleHelp size={18} aria-hidden="true" />
            ) : (
              <Check size={18} aria-hidden="true" />
            )}
            <span>{message(feedback.text)}</span>
            <button aria-label={t('Fermer le message')} onClick={() => setFeedback(null)}>
              <X size={17} />
            </button>
          </div>
        )}
      </div>
      {replenishment && (
        <Replenishment
          state={state}
          locked={locked}
          add={(name, quantity, productId) => store.addShopping(name, quantity, productId)}
          close={() => setReplenishment(false)}
        />
      )}
      {completing && (
        <CompleteSheet
          key={completing.id}
          product={completing}
          state={state}
          view={view}
          store={store}
          provider={productProvider}
          close={() => setCompleteId(null)}
        />
      )}
      {detail && !editor && !deleting && (
        <Modal title={productName(detail)} close={() => setDetailId(null)}>
          <div className="object-detail">
            <ProductImage product={detail} describe />
            <p>
              {[
                detail.brand,
                packageLabel(detail),
                detail.category && categoryLabel(detail.category),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {detail.barcode && <p>{detail.barcode}</p>}
            <p className="stock-status">
              {detail.quantity === 0
                ? t('Épuisé')
                : detail.minimum !== undefined && detail.quantity < detail.minimum
                  ? t('Stock bas · minimum') + ' ' + number(detail.minimum)
                  : t('Quantité en stock')}
            </p>
            <Quantity
              name={productName(detail)}
              value={detail.quantity}
              locked={locked}
              pending={view.stock[detail.id]}
              refused={!!view.refused[detail.id]}
              onChange={(delta) => store.changeStock(detail, delta)}
            />
            <div className="detail-actions">
              <button
                className="btn"
                disabled={locked}
                onClick={() => void store.addShopping(detail.name, 1, detail.id)}
              >
                <ShoppingBasket size={18} aria-hidden="true" />
                {t('Ajouter aux courses')}
              </button>
              <button
                className="btn"
                data-variant="secondary"
                disabled={locked}
                onClick={() => {
                  setDetailId(null);
                  setEditor({ product: detail });
                }}
              >
                {t('Modifier le produit')}
              </button>
            </div>
            {detail.external && (
              <details className="image-attribution">
                <summary>{t('Source et crédits')}</summary>
                <ProductAttribution
                  barcode={detail.external.barcode}
                  image={!detail.photo && !!detail.external.imageUrl}
                />
              </details>
            )}
          </div>
        </Modal>
      )}
      {editor && (
        <ProductForm
          editor={editor}
          categories={state.categories}
          blocked={locked}
          close={() => setEditor(null)}
          onSave={async (product) => {
            const success = await store.saveProduct(product, !!editor.product);
            if (!success) throw new Error(store.getSnapshot().error);
            setEditor(null);
            return true;
          }}
          onDelete={(p) => {
            setEditor(null);
            setDeleting(p);
          }}
        />
      )}
      {deleting && (
        <Modal
          title={t('Supprimer ce produit ?')}
          close={() => setDeleting(null)}
          error={feedback?.error ? feedback.text : undefined}
        >
          <p className="form-note">
            {t('La fiche «')} {productName(deleting)}{' '}
            {t(
              '» et son stock seront supprimés. Les éventuels articles de courses resteront comme articles libres.',
            )}
          </p>
          <div className="confirm-actions">
            <button
              className="btn"
              data-variant="secondary"
              onClick={() => {
                setEditor({ product: deleting });
                setDeleting(null);
              }}
            >
              {t('Conserver')}
            </button>
            <button
              className="btn"
              data-variant="danger-filled"
              disabled={locked}
              onClick={async () => {
                if (await store.deleteProduct(deleting.id)) setDeleting(null);
              }}
            >
              <Trash2 size={17} aria-hidden="true" /> {t('Supprimer')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
