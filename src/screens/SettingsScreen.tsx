import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, ClipboardCopy, Stethoscope } from 'lucide-react';
import { t, locale, number } from '../i18n';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { AppearanceSettings, type ThemeController } from '../AppearanceSettings';
import { AppInformation } from '../AppInformation';
import { knownCameras } from '../scanner/camera';
import { readCameraChoice, saveCameraChoice } from '../scanner/preference';
import { diagnosticReport, diagnostics } from '../scanner/diagnostics';
import {
  audioState,
  playFeedback,
  setSoundEnabled,
  soundEnabled,
  unlockAudio,
  vibrationSupport,
} from '../scanner/feedback';
import { LookupIndicator } from '../LookupIndicator';
import type { ProductProvider } from '../productInfo';

/** Full-screen settings, reached from the Stock and Courses headers. */
export function SettingsScreen({
  theme,
  view,
  store,
  accountSettings,
  productProvider,
  back,
}: {
  theme: ThemeController;
  view: SharedView;
  store?: SharedPantryStore;
  accountSettings?: ReactNode;
  productProvider?: ProductProvider;
  back: () => void;
}) {
  const [diagnostic, setDiagnostic] = useState(false);
  const [sound, setSound] = useState(soundEnabled);
  const [lens, setLens] = useState(() => readCameraChoice()?.label ?? '');
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [diagnostic]);
  if (diagnostic)
    return <Diagnostic view={view} back={() => setDiagnostic(false)} provider={productProvider} />;
  return (
    <div className="page settings-page">
      <header className="page-heading">
        <button className="icon-button" aria-label={t('Retour')} onClick={back}>
          <ArrowLeft size={21} aria-hidden="true" />
        </button>
        <h1>{t('Réglages')}</h1>
      </header>
      <div className="settings-content">
        <section className="settings-section" aria-labelledby="settings-appearance">
          <h2 id="settings-appearance">{t('Apparence')}</h2>
          <AppearanceSettings theme={theme} />
        </section>
        <section className="settings-section" aria-labelledby="settings-scanner">
          <h2 id="settings-scanner">{t('Scanner')}</h2>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={sound}
              onChange={(event) => {
                setSoundEnabled(event.target.checked);
                setSound(event.target.checked);
              }}
            />
            {t('Son à chaque lecture')}
          </label>
          <label>
            {t('Objectif')}
            <select
              value={lens}
              onChange={(event) => {
                const camera = knownCameras.list.find((c) => c.label === event.target.value);
                try {
                  saveCameraChoice(camera ?? null);
                  setLens(camera?.label ?? '');
                } catch {
                  /* The previous choice stays. */
                }
              }}
            >
              <option value="">{t('Arrière automatique')}</option>
              {knownCameras.list.map((camera) => (
                <option key={camera.id} value={camera.label}>
                  {camera.label}
                </option>
              ))}
              {lens && !knownCameras.list.some((c) => c.label === lens) && (
                <option value={lens}>{lens}</option>
              )}
            </select>
          </label>
          {!knownCameras.list.length && (
            <p className="form-note">{t('Ouvrez une fois la caméra pour lister les objectifs.')}</p>
          )}
        </section>
        <section className="settings-section" aria-labelledby="settings-account">
          <h2 id="settings-account">{t('Compte et réserve')}</h2>
          {store && <MemberName store={store} view={view} />}
          {accountSettings}
        </section>
        <button className="settings-row" onClick={() => setDiagnostic(true)}>
          <Stethoscope size={20} aria-hidden="true" />
          <span>
            <strong>{t('Diagnostic')}</strong>
            <small>
              {t('Caméra, son, vibration, synchronisation : pour la recette sur téléphone.')}
            </small>
          </span>
          <ChevronRight size={20} aria-hidden="true" />
        </button>
        <section className="settings-section" aria-labelledby="settings-about">
          <h2 id="settings-about">{t('À propos')}</h2>
          <AppInformation />
          <p className="form-note">
            {t('Logo : Eloane Roure.')} {t('Données :')}{' '}
            <a href="https://world.openfoodfacts.org" target="_blank" rel="noreferrer">
              {t('Open Food Facts et ses contributeurs')}
            </a>{' '}
            (ODbL)
          </p>
        </section>
      </div>
    </div>
  );
}

/** The first name shown on the shopping lines this account adds (phase 4). */
function MemberName({ store, view }: { store: SharedPantryStore; view: SharedView }) {
  const saved = view.snapshot?.members.find((m) => m.user_id === store.userId)?.display_name ?? '';
  const [name, setName] = useState(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(saved), [saved]);
  const changed = name.trim() !== saved;
  return (
    <form
      className="member-name"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!changed || busy) return;
        setBusy(true);
        try {
          await store.setMemberName(name);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        {t('Votre prénom')}
        <input
          value={name}
          maxLength={40}
          autoComplete="given-name"
          onChange={(event) => setName(event.target.value)}
          placeholder={t('Affiché sur les articles que vous ajoutez')}
        />
      </label>
      {changed && (
        <button className="btn" type="submit" disabled={busy || !store.writable}>
          {busy ? <span className="spin" aria-hidden="true" /> : null}
          {busy ? t('Enregistrement…') : t('Enregistrer')}
        </button>
      )}
      <p className="form-note">
        {t('Son initiale apparaît sur les articles que vous ajoutez à la liste de courses.')}
      </p>
    </form>
  );
}

function displayMode() {
  const standalone =
    matchMedia('(display-mode: standalone)').matches ||
    matchMedia('(display-mode: fullscreen)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return standalone ? 'PWA' : t('onglet du navigateur');
}
async function permission(name: string) {
  try {
    return (await navigator.permissions?.query({ name: name as PermissionName }))?.state ?? '—';
  } catch {
    return t('non disponible');
  }
}

/** Settings → Diagnostic: what the iPhone recipe needs, and a report to paste. */
function Diagnostic({
  view,
  back,
  provider,
}: {
  view: SharedView;
  back: () => void;
  provider?: ProductProvider;
}) {
  useSyncExternalStore(diagnostics.subscribe, diagnostics.version);
  const [camera, setCamera] = useState('…');
  const [copied, setCopied] = useState('');
  useEffect(() => {
    void permission('camera').then(setCamera);
  }, []);
  const report = diagnostics.cameraReport();
  const decode = report.decodeMs;
  const rows: [string, string][] = [
    [t('Affichage'), displayMode()],
    [t('Navigateur'), navigator.userAgent],
    [t('Écran'), `${innerWidth}×${innerHeight} @${devicePixelRatio}`],
    [t('Connexion sécurisée'), window.isSecureContext ? t('oui') : t('non')],
    [t('Autorisation caméra'), camera],
    [t('Caméra utilisée'), report.label || '—'],
    [t('Objectifs'), report.cameras?.join(' · ') || '—'],
    [t('Réglages obtenus'), report.settings ? JSON.stringify(report.settings) : '—'],
    [t('Capacités'), report.capabilities ? JSON.stringify(report.capabilities) : '—'],
    [
      t('Décodage'),
      decode && decode.count
        ? t('{0} ms en moyenne, {1} ms au plus ({2} images)', {
            0: number(Math.round(decode.total / decode.count)),
            1: number(Math.round(decode.max)),
            2: number(decode.count),
          })
        : '—',
    ],
    [t('Vibration'), vibrationSupport()],
    [t('Son'), audioState()],
    [t('Révision de la réserve'), String(view.snapshot?.reserve.revision ?? '—')],
    [t('Demandes en file'), number(view.queue.length)],
    [
      t('Dernière synchronisation :'),
      view.syncedAt ? new Date(view.syncedAt).toLocaleString(locale()) : t('jamais'),
    ],
    [t('Version'), `${__APP_BUILD_INFO__.version} · ${__APP_BUILD_INFO__.revision}`],
  ];
  const events = diagnostics.events();
  const text = diagnosticReport(rows, events, new Date());
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(t('Rapport copié.'));
    } catch {
      setCopied(t('Copie impossible : sélectionnez le texte du rapport ci-dessous.'));
    }
  }
  return (
    <div className="page settings-page">
      <header className="page-heading">
        <button className="icon-button" aria-label={t('Retour')} onClick={back}>
          <ArrowLeft size={21} aria-hidden="true" />
        </button>
        <h1>{t('Diagnostic')}</h1>
      </header>
      <div className="settings-content">
        <button className="btn" data-size="lg" onClick={() => void copy()}>
          <ClipboardCopy size={20} aria-hidden="true" /> {t('Copier le rapport')}
        </button>
        {copied && <p role="status">{copied}</p>}
        <div className="diagnostic-tests">
          <button
            className="btn"
            data-variant="secondary"
            onClick={() => {
              unlockAudio();
              setTimeout(() => playFeedback('add'), 60);
              diagnostics.record('test', 'add');
            }}
          >
            {t('Tester le son et la vibration')}
          </button>
          <button
            className="btn"
            data-variant="secondary"
            onClick={() => {
              unlockAudio();
              setTimeout(() => playFeedback('refused'), 60);
              diagnostics.record('test', 'refused');
            }}
          >
            {t('Tester un refus')}
          </button>
        </div>
        <dl className="diagnostic-list">
          {rows.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <LookupIndicator provider={provider} />
        <section aria-labelledby="diagnostic-events">
          <h2 id="diagnostic-events">{t('Derniers événements du scanner')}</h2>
          {events.length ? (
            <ol className="diagnostic-events">
              {[...events].reverse().map((event, index) => (
                <li key={index}>
                  <time>{new Date(event.at).toLocaleTimeString(locale())}</time> {event.kind}{' '}
                  {event.detail}
                </li>
              ))}
            </ol>
          ) : (
            <p className="form-note">{t('Aucun événement : ouvrez le scanner.')}</p>
          )}
        </section>
      </div>
    </div>
  );
}
