import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Archive, Check, CircleHelp, ScanLine, ShoppingBasket, X } from 'lucide-react';
import { t, message, number, plural, useLanguage } from './i18n';
import { catalog } from './i18n/catalog';
import type { DisplayMessage } from './i18n';
import { ScanRecognition } from './model';
import type { ThemeController } from './AppearanceSettings';
import { snapshotState, type SharedPantryStore, type SharedView } from './backend/store';
import type { ProductProvider } from './productInfo';
import { useUpdateBlocker } from './AppUpdates';
import { ScanSession } from './scanner/session';
import { diagnostics } from './scanner/diagnostics';
import { playFeedback } from './scanner/feedback';
import { StatusPill } from './ui/StatusPill';
import { ScannerScreen, useSession } from './screens/ScannerScreen';
import { StockScreen } from './screens/StockScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { CompleteSheet } from './screens/CompleteSheet';
import { CoursesScreen, type Notify } from './screens/CoursesScreen';
import { PutAwayScreen } from './screens/PutAwayScreen';
import { CreateSheet, ProductSheet } from './screens/ProductSheet';

export type Page = 'scanner' | 'stock' | 'courses' | 'ranger' | 'settings';
const pages: Page[] = ['scanner', 'stock', 'courses', 'settings'];
/** ?page=courses / ?mode=remove (PWA shortcuts), read once then removed from the address. */
function initialPage(): Page {
  if (typeof location === 'undefined') return 'scanner';
  const params = new URLSearchParams(location.search);
  const page = params.get('page') as Page | null;
  return page && pages.includes(page) ? page : 'scanner';
}
/** A service message (translated at display), or a text the screen already translated. */
type Feedback = {
  text: DisplayMessage;
  plain?: boolean;
  error?: boolean;
  undo?: () => void;
  /** Mirrors view.error / view.notice: cleared when the store clears them. */
  store?: boolean;
};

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
  const [creating, setCreating] = useState<string | null>(null);
  const [shoppingDraft, setShoppingDraft] = useState('');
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
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  useEffect(() => {
    if (view.error && !view.uncertain) setFeedback({ text: view.error, error: true, store: true });
    // A plain notice never takes the place of an « Annuler » still on screen.
    else if (view.notice)
      setFeedback((current) => (current?.undo ? current : { text: view.notice, store: true }));
    // The store's message is resolved (back online, request settled): it goes away; a
    // screen's own message (refusal of a quiet write, « Annuler ») keeps its countdown.
    else setFeedback((current) => (current?.store ? null : current));
  }, [view.error, view.notice, view.completed, view.uncertain]);
  // An undo toast stays while it is hovered or focused (keyboard users reach it by Tab).
  // Held per message: a new message starts its own countdown.
  const [heldFor, setHeldFor] = useState<Feedback | null>(null);
  const held = !!feedback && heldFor === feedback;
  const setHeld = (value: boolean) => setHeldFor(value ? feedback : null);
  useEffect(() => {
    if (!feedback || feedback.error || held) return;
    const timer = setTimeout(() => setFeedback(null), feedback.undo ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [feedback, held]);
  const notify: Notify = useCallback(
    (text, options = {}) =>
      setFeedback({
        text,
        // Store refusals are catalog keys; screen texts (names, counts) are already translated.
        plain: !Object.hasOwn(catalog, text),
        error: options.error,
        undo: options.undo,
      }),
    [],
  );
  useUpdateBlocker(() => {
    if (store.getSnapshot().queue.length)
      return 'Terminez ou vérifiez l’opération en cours avant d’actualiser.';
    if (detailId || completeId || creating || page === 'ranger')
      return 'Terminez ou fermez le formulaire ouvert avant d’actualiser.';
    if (shoppingDraft) return 'Terminez ou effacez la saisie dans À acheter avant d’actualiser.';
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
  const leavePutAway = useCallback(() => setPage('courses'), []);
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
            create={setCreating}
            openIncomplete={setCompleteId}
            openSettings={() => go('settings')}
            openScanner={() => go('scanner')}
            notify={notify}
          />
        </div>
        <div hidden={page !== 'courses'} className="screen-courses">
          <CoursesScreen
            state={state}
            view={view}
            store={store}
            locked={locked}
            pill={pill}
            active={page === 'courses'}
            draft={shoppingDraft}
            setDraft={setShoppingDraft}
            notify={notify}
            putAway={() => go('ranger')}
          />
        </div>
        {page === 'ranger' && (
          <PutAwayScreen
            state={state}
            view={view}
            store={store}
            locked={locked}
            back={leavePutAway}
            notify={notify}
            done={(stored) => {
              setPage('courses');
              setFeedback({
                text: stored ? plural('stored', stored) : t('Liste mise à jour · stock inchangé'),
                plain: true,
              });
            }}
          />
        )}
        {page === 'settings' && (
          <SettingsScreen
            theme={theme}
            view={view}
            store={store}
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
          aria-current={page === 'courses' || page === 'ranger' ? 'page' : undefined}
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
      <div
        className="toast-zone"
        data-dock={
          (page === 'courses' && state.shopping.some((i) => i.checked)) ||
          page === 'ranger' ||
          undefined
        }
      >
        {showToast && (
          <div
            className={`toast ${feedback.error ? 'error' : ''}`}
            role={feedback.error ? 'alert' : 'status'}
            onPointerEnter={() => setHeld(true)}
            onPointerLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setHeld(false);
            }}
          >
            {feedback.error ? (
              <CircleHelp size={18} aria-hidden="true" />
            ) : (
              <Check size={18} aria-hidden="true" />
            )}
            <span>
              {feedback.plain && typeof feedback.text === 'string'
                ? feedback.text
                : message(feedback.text)}
            </span>
            {feedback.undo && (
              <button
                disabled={locked}
                ref={(button) => {
                  // The removed row took the focus with it: give it to « Annuler ».
                  const active = document.activeElement;
                  if (button && (!active || active === document.body)) button.focus();
                }}
                onClick={() => {
                  const undo = feedback.undo!;
                  setFeedback(null);
                  undo();
                }}
              >
                {t('Annuler')}
              </button>
            )}
            <button aria-label={t('Fermer le message')} onClick={() => setFeedback(null)}>
              <X size={17} />
            </button>
          </div>
        )}
      </div>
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
      {detail && (
        <ProductSheet
          key={detail.id}
          product={detail}
          state={state}
          view={view}
          store={store}
          close={() => setDetailId(null)}
          notify={notify}
        />
      )}
      {creating !== null && (
        <CreateSheet
          name={creating}
          state={state}
          store={store}
          close={() => setCreating(null)}
          created={(id) => {
            setCreating(null);
            setDetailId(id);
          }}
        />
      )}
    </div>
  );
}
