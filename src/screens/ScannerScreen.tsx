import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  Camera,
  Flashlight,
  Inbox,
  Keyboard,
  Minus,
  Plus,
  RotateCcw,
  ScanLine,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import { t, message, number, plural, productName, categoryLabel } from '../i18n';
import { ScanRecognition, type State } from '../model';
import { Modal, ProductImage, categoryIcon } from '../components';
import type { SharedView } from '../backend/store';
import {
  bindCameraLifecycle,
  cameraAllowed,
  grantedCamera,
  CameraSession,
  type CameraView,
} from '../scanner/camera';
import { diagnostics } from '../scanner/diagnostics';
import { scanFlash, unlockAudio } from '../scanner/feedback';
import type { ScanGroup, ScanSession, SessionView } from '../scanner/session';
import { VIEWFINDER } from '../scanner/viewfinder';

const QUICK_TOTALS = [1, 2, 3, 4, 6, 12];
const TOAST_MS = 8000;

export function useSession(session: ScanSession) {
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}

export function ScannerScreen({
  session,
  recognition,
  view,
  state,
  pill,
  openIncomplete,
}: {
  session: ScanSession;
  /** Kept by App: coming back to the scanner never re-reads a package still held. */
  recognition: ScanRecognition;
  view: SharedView;
  state: State;
  pill: ReactNode;
  openIncomplete: (id: string) => void;
}) {
  const scan = useSession(session);
  const [sheet, setSheet] = useState<'recap' | 'manual' | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [pulse] = useState(() => scan.mode === -1);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (event: Event) => {
      setFlash((event as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setFlash(null), 450);
    };
    scanFlash.addEventListener('flash', show);
    return () => {
      scanFlash.removeEventListener('flash', show);
      clearTimeout(timer);
    };
  }, []);
  const removing = scan.mode === -1;
  return (
    <section
      className="scanner"
      aria-label={t('Scanner')}
      data-mode={removing ? 'remove' : 'add'}
      data-flash={flash ?? undefined}
      onPointerDown={unlockAudio}
    >
      <div className="cam" data-testid="camera-box">
        <CameraBox
          session={session}
          recognition={recognition}
          paused={!!sheet}
          openManual={() => setSheet('manual')}
        />
        <div className="cam-top">
          <button
            className="cam-chip"
            onClick={() => setSheet('recap')}
            aria-label={t('Récapitulatif de la session : {0}', {
              0: plural('scans', scan.count),
            })}
          >
            <ScanLine size={18} aria-hidden="true" /> {plural('scans', scan.count)}
          </button>
          <span className="cam-pill">{pill}</span>
        </div>
        {removing && (
          <p className={`cam-ribbon ${pulse ? 'pulse' : ''}`}>
            <Minus size={18} aria-hidden="true" /> {t('Retrait · chaque scan retire 1')}
          </p>
        )}
        <div className="cam-tools">
          <button
            className="cam-round"
            aria-label={t('Saisir un code')}
            onClick={() => setSheet('manual')}
          >
            <Keyboard size={22} aria-hidden="true" />
          </button>
        </div>
        <ScanToast session={session} scan={scan} state={state} openIncomplete={openIncomplete} />
      </div>
      <div className="mode" role="group" aria-label={t('Mode du scanner')}>
        <button
          className="mode-add"
          aria-pressed={!removing}
          onClick={() => {
            unlockAudio();
            session.setMode(1);
          }}
        >
          <Plus size={20} aria-hidden="true" /> {t('Ajout')}
        </button>
        <button
          className="mode-remove"
          aria-pressed={removing}
          onClick={() => {
            unlockAudio();
            session.setMode(-1);
          }}
        >
          <Minus size={20} aria-hidden="true" /> {t('Retrait')}
        </button>
      </div>
      {view.status !== 'ready' && (
        <p className="sr-only" role="status">
          {t('Hors ligne · consultation uniquement. ')}
        </p>
      )}
      {sheet === 'recap' && (
        <SessionRecap
          scan={scan}
          state={state}
          close={() => setSheet(null)}
          openIncomplete={(id) => {
            setSheet(null);
            openIncomplete(id);
          }}
        />
      )}
      {sheet === 'manual' && (
        <ManualEntry
          close={() => setSheet(null)}
          submit={(code) => {
            setSheet(null);
            session.present(code);
          }}
        />
      )}
    </section>
  );
}

/** The live camera. Restarts on its own when the permission is known to be granted. */
function CameraBox({
  session,
  recognition,
  paused,
  openManual,
}: {
  session: ScanSession;
  recognition: ScanRecognition;
  paused: boolean;
  openManual: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const camera = useRef<CameraSession | null>(null);
  const latest = useRef({ paused });
  latest.current = { paused };
  const [state, setState] = useState<CameraView>({
    status: 'idle',
    error: '',
    torch: false,
    lit: false,
    cameras: [],
    cameraId: '',
  });
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    const current = new CameraSession(
      video.current!,
      recognition,
      () => latest.current.paused,
      (code) => session.present(code),
      setState,
    );
    camera.current = current;
    let allowed = false;
    let active = true;
    const resume = () => {
      if (allowed && grantedCamera()) void current.start({ automatic: true });
    };
    const cleanup = bindCameraLifecycle(current, document, window, resume);
    void cameraAllowed().then((granted) => {
      if (!active) return;
      allowed = granted;
      setChecking(false);
      diagnostics.record('camera-permission', granted ? 'granted' : 'ask');
      if (granted && document.visibilityState === 'visible')
        void current.start({ automatic: true });
    });
    return () => {
      active = false;
      cleanup();
    };
  }, [recognition, session]);
  useEffect(() => {
    if (paused) recognition.suspend();
  }, [paused, recognition]);
  const running = state.status === 'running';
  return (
    <>
      <video ref={video} muted playsInline autoPlay aria-label={t('Aperçu de la caméra arrière')} />
      {running ? (
        <>
          <div
            className="cam-target"
            aria-hidden="true"
            style={{ width: `${VIEWFINDER.width * 100}%`, height: `${VIEWFINDER.height * 100}%` }}
          />
          <p className="cam-hint" role="status">
            {t('Présentez un code-barres')}
          </p>
          {state.torch && (
            <button
              className="cam-round cam-torch"
              aria-pressed={state.lit}
              aria-label={state.lit ? t('Éteindre la lampe') : t('Allumer la lampe')}
              onClick={() => void camera.current?.toggleTorch()}
            >
              <Flashlight size={22} aria-hidden="true" />
            </button>
          )}
        </>
      ) : (
        <div className="cam-placeholder">
          <Camera size={40} strokeWidth={1.4} aria-hidden="true" />
          <p role="status">
            {state.status === 'starting' || checking
              ? t('Ouverture de la caméra…')
              : state.status === 'paused'
                ? t('Caméra en pause')
                : t('Scannez vos produits à la suite, sans toucher l’écran.')}
          </p>
          {!checking && state.status !== 'starting' && (
            <button
              className="btn"
              data-size="lg"
              onClick={() => {
                unlockAudio();
                void camera.current?.start();
              }}
            >
              {state.status === 'idle' ? t('Activer la caméra') : t('Reprendre la caméra')}
            </button>
          )}
          {state.error && (
            <p className="cam-error" role="alert">
              {message(state.error)}
            </p>
          )}
          {!checking && state.status !== 'starting' && (
            <p className="cam-fallback">
              <button className="text-button" onClick={openManual}>
                <Keyboard size={18} aria-hidden="true" /> {t('Saisir un code à la main')}
              </button>
              <small>{t('Stock et Courses marchent aussi sans caméra.')}</small>
            </p>
          )}
        </div>
      )}
    </>
  );
}

function groupTitle(group: ScanGroup, state: State) {
  const product = state.products.find((p) => p.id === group.productId);
  if (product) return productName(product);
  if (group.lookupName) return group.lookupName;
  return group.phase === 'lookup' ? t('Code inconnu') : t('Produit sans nom');
}
/** What the toast says. "Ajouté" and the stock only once the receipt is there. */
function groupStatus(group: ScanGroup, state: State): { text: string; tone: string } {
  const product = state.products.find((p) => p.id === group.productId);
  const name = product ? productName(product) : groupTitle(group, state);
  const stock = group.stock ?? 0;
  switch (group.phase) {
    case 'lookup':
      return { text: t('Recherche sur Open Food Facts…'), tone: 'busy' };
    case 'sending':
      return { text: t('Envoi…'), tone: 'busy' };
    case 'uncertain':
      return { text: t('À vérifier · reprise automatique'), tone: 'warn' };
    case 'undoing':
      return { text: t('Annulation…'), tone: 'busy' };
    case 'undone':
      return {
        text: group.created
          ? t('Annulé · retiré de « À compléter »')
          : t('Annulé · stock {0}', { 0: number(stock) }),
        tone: 'muted',
      };
    case 'ignored':
      return { text: t('Code inconnu · rien n’a été retiré'), tone: 'warn' };
    case 'refused':
      if (group.reason === 'stock_insufficient')
        return { text: t('Plus de {0} en stock · rien n’a été retiré', { 0: name }), tone: 'warn' };
      if (group.reason === 'uncertain_pending')
        return { text: t('Non compté : une demande reste à vérifier'), tone: 'warn' };
      if (group.reason === 'unavailable')
        return { text: t('Non compté : réserve hors ligne'), tone: 'warn' };
      return {
        text: group.message ? message(group.message) : t('Refusé · rien n’a été enregistré'),
        tone: 'warn',
      };
    case 'confirmed': {
      if (group.limited && group.mode === -1)
        return {
          text: t('Plus de {0} en stock · stock {1}', { 0: name, 1: number(stock) }),
          tone: 'warn',
        };
      if (group.reason === 'uncertain_pending')
        return { text: t('Non compté : une demande reste à vérifier'), tone: 'warn' };
      if (group.reason === 'unavailable')
        return { text: t('Non compté : réserve hors ligne'), tone: 'warn' };
      if (group.reason === 'scan_stale')
        return {
          text: t('Correction non appliquée : la réserve a changé · stock {0}', {
            0: number(stock),
          }),
          tone: 'warn',
        };
      if (group.kind === 'unknown' && group.created && group.mode === -1)
        return { text: t('Mis dans « À compléter » · stock 0'), tone: 'ok' };
      if (group.kind === 'unknown' || group.created)
        return {
          text: t('Ajouté à « À compléter » · stock {0}', { 0: number(stock) }),
          tone: 'ok',
        };
      return {
        text:
          group.mode === 1
            ? t('Ajouté · stock {0}', { 0: number(stock) })
            : t('Retiré · stock {0}', { 0: number(stock) }),
        tone: 'ok',
      };
    }
  }
}

function ScanToast({
  session,
  scan,
  state,
  openIncomplete,
}: {
  session: ScanSession;
  scan: SessionView;
  state: State;
  openIncomplete: (id: string) => void;
}) {
  const group = scan.current;
  const [chooser, setChooser] = useState(false);
  const settled = group && ['confirmed', 'undone', 'refused', 'ignored'].includes(group.phase);
  useEffect(() => {
    if (!group || !settled || chooser) return;
    const timer = setTimeout(() => session.dismiss(), TOAST_MS);
    return () => clearTimeout(timer);
  }, [group?.key, group?.revision, settled, chooser, session]);
  useEffect(() => {
    setChooser(false);
  }, [group?.key]);
  if (!group) return <div className="scan-toast-zone" aria-live="polite" />;
  const product = state.products.find((p) => p.id === group.productId);
  const status = groupStatus(group, state);
  const Icon = group.kind === 'unknown' ? Inbox : categoryIcon(product?.category);
  const sign = group.mode === 1 ? '+' : '−';
  const busy = ['lookup', 'sending', 'undoing', 'uncertain'].includes(group.phase);
  const canUndo = group.phase === 'confirmed' && !!group.scan && !group.pending && !group.closed;
  const showCount =
    group.kind === 'known' && ['sending', 'confirmed', 'uncertain'].includes(group.phase);
  return (
    <div className="scan-toast-zone" aria-live="polite">
      <div
        className="scan-toast"
        data-tone={status.tone}
        data-phase={group.phase}
        data-testid="scan-toast"
      >
        <div className="scan-toast-row">
          <span
            className="scan-tile"
            style={{
              background: product?.category?.key
                ? `var(--t-${product.category.key})`
                : group.kind === 'unknown'
                  ? 'var(--wait-soft)'
                  : 'var(--t-none)',
            }}
          >
            {product && (product.privatePhotoPath || product.external?.imageUrl) ? (
              <ProductImage product={product} />
            ) : (
              <Icon size={24} aria-hidden="true" />
            )}
            {group.wanted > 0 && group.phase !== 'refused' && group.phase !== 'ignored' && (
              <span className="scan-delta" data-mode={group.mode === 1 ? 'add' : 'remove'}>
                {sign}
                {number(group.wanted)}
              </span>
            )}
          </span>
          <div className="scan-text">
            <p className="scan-title">{groupTitle(group, state)}</p>
            {group.kind === 'unknown' && <p className="scan-code">{group.barcode}</p>}
            <p className="scan-status" role="status">
              {busy && <span className="spin" aria-hidden="true" />}
              {group.phase === 'uncertain' && <TriangleAlert size={15} aria-hidden="true" />}
              {status.text}
            </p>
          </div>
          {showCount && (
            <button
              className="scan-count"
              data-confirmed={group.wanted === group.confirmed || undefined}
              aria-expanded={chooser}
              aria-label={t('Quantité de ce scan : {0}. Changer', { 0: number(group.wanted) })}
              disabled={group.closed}
              onClick={() => setChooser(!chooser)}
            >
              ×{number(group.wanted)}
            </button>
          )}
          {(group.phase === 'confirmed' || group.phase === 'undoing' || busy) &&
            group.phase !== 'lookup' &&
            !(group.kind === 'unknown' && group.mode === -1) && (
              <button className="scan-undo" disabled={!canUndo} onClick={() => session.undo()}>
                {busy ? (
                  t('Envoi…')
                ) : (
                  <>
                    <Undo2 size={17} aria-hidden="true" /> {t('Annuler')}
                  </>
                )}
              </button>
            )}
          {group.phase === 'ignored' && (
            <button className="scan-undo" onClick={() => session.setAside()}>
              <Inbox size={17} aria-hidden="true" /> {t('À compléter')}
            </button>
          )}
          {(group.phase === 'refused' || group.phase === 'undone') && (
            <button
              className="scan-close"
              aria-label={t('Fermer le message')}
              onClick={() => session.dismiss()}
            >
              <X size={20} aria-hidden="true" />
            </button>
          )}
        </div>
        {chooser && showCount && (
          <div className="scan-totals" role="group" aria-label={t('Combien en tout ?')}>
            {QUICK_TOTALS.map((n) => (
              <button
                key={n}
                aria-pressed={n === group.wanted}
                onClick={() => {
                  setChooser(false);
                  session.setTotal(n);
                }}
              >
                {number(n)}
              </button>
            ))}
          </div>
        )}
        {group.created && group.phase === 'confirmed' && group.productId && (
          <button className="scan-link" onClick={() => openIncomplete(group.productId!)}>
            {t('Compléter la fiche')}
          </button>
        )}
      </div>
    </div>
  );
}

function SessionRecap({
  scan,
  state,
  close,
  openIncomplete,
}: {
  scan: SessionView;
  state: State;
  close: () => void;
  openIncomplete: (id: string) => void;
}) {
  return (
    <Modal title={t('Session de scan')} close={close}>
      <p className="form-note">
        {t(
          'Seul le dernier scan s’annule depuis le toast ; les autres se corrigent depuis le stock.',
        )}
      </p>
      {!scan.groups.length && <p>{t('Aucun scan pour l’instant.')}</p>}
      <ul className="recap">
        {scan.groups.map((group) => {
          const product = state.products.find((p) => p.id === group.productId);
          const status = groupStatus(group, state);
          return (
            <li key={group.key} data-tone={status.tone}>
              <span className="recap-delta" data-mode={group.mode === 1 ? 'add' : 'remove'}>
                {group.phase === 'refused' || group.phase === 'ignored'
                  ? '—'
                  : `${group.mode === 1 ? '+' : '−'}${number(group.wanted)}`}
              </span>
              <span className="recap-text">
                <strong>{groupTitle(group, state)}</strong>
                <small>
                  {product?.category ? categoryLabel(product.category) + ' · ' : ''}
                  {status.text}
                </small>
              </span>
              {product?.incompleteSince && (
                <button className="text-button" onClick={() => openIncomplete(product.id)}>
                  {t('Compléter')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <button className="btn" data-block onClick={close}>
        <RotateCcw size={18} aria-hidden="true" /> {t('Reprendre le scan')}
      </button>
    </Modal>
  );
}

function ManualEntry({ close, submit }: { close: () => void; submit: (code: string) => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  // The keyboard opens only because the user asked to type a code.
  useEffect(() => {
    input.current?.focus();
  }, []);
  return (
    <Modal title={t('Saisir un code')} close={close}>
      <form
        className="product-form"
        onSubmit={(event) => {
          event.preventDefault();
          const value = code.trim();
          if (!/^\d{4,32}$/.test(value)) {
            setError(t('Saisissez un code de 4 à 32 chiffres.'));
            return;
          }
          submit(value);
        }}
      >
        <label>
          {t('Code-barres')}
          <input
            ref={input}
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="go"
            value={code}
            maxLength={32}
            onChange={(event) => setCode(event.target.value)}
            placeholder={t('Ex. 8076802085738')}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn" data-size="lg" type="submit">
          <ScanLine size={19} aria-hidden="true" /> {t('Valider')}
        </button>
      </form>
    </Modal>
  );
}
