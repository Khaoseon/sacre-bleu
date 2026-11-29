import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CircleHelp } from 'lucide-react';
import { t, number, plural, productName, message } from '../i18n';
import { putAwayPlan, type PutAwayChoice, type State } from '../model';
import type { SharedPantryStore, SharedView } from '../backend/store';
import { ProductImage, Quantity, categoryIcon } from '../components';
import { lineCategory } from '../model';

type Phase = { kind: 'editing'; error?: string } | { kind: 'sending'; id: string };

/**
 * « Ranger les courses » : the checked lines, their quantity prefilled, « Pas trouvé » per
 * line. One put_away (one transaction); « Rangement… » until the receipt, which alone says
 * that the stock changed. A refusal leaves the screen as it was, quantities kept.
 */
export function PutAwayScreen({
  state,
  view,
  store,
  locked,
  back,
  done,
  notify,
}: {
  state: State;
  view: SharedView;
  store: SharedPantryStore;
  locked: boolean;
  back: () => void;
  done: (stored: number) => void;
  /** Reports an outcome once the screen is gone (the user changed tab while sending). */
  notify: (text: string, options?: { error?: boolean }) => void;
}) {
  const [choices, setChoices] = useState<Record<string, PutAwayChoice>>({});
  const [phase, setPhase] = useState<Phase>({ kind: 'editing' });
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const lines = state.shopping.filter((item) => item.checked);
  const sending = phase.kind === 'sending';
  const choice = (id: string, quantity: number): PutAwayChoice =>
    choices[id] ?? { quantity: Math.max(1, quantity), found: true };
  const products = lines.filter((l) => l.productId && choice(l.id, l.quantity).found);
  const count = new Set(products.map((l) => l.productId)).size;
  const items = lines.filter((l) => choice(l.id, l.quantity).found).length;
  const uncertain = sending && view.uncertain?.id === phase.id;
  // Nothing left to put away (the other phone did it, or every line was unchecked).
  useEffect(() => {
    if (!lines.length && !sending) back();
  }, [lines.length, sending, back]);

  async function submit() {
    if (sending || locked) return;
    let plan;
    try {
      plan = putAwayPlan(
        state,
        Object.fromEntries(lines.map((l) => [l.id, choice(l.id, l.quantity)])),
      );
    } catch (error) {
      setPhase({ kind: 'editing', error: (error as Error).message });
      return;
    }
    const submitted = store.submitPutAway(plan);
    if (!submitted) {
      setPhase({
        kind: 'editing',
        error: view.uncertain
          ? 'Reprenez la demande en attente avant une nouvelle action.'
          : 'Actualisez la réserve avant de la modifier.',
      });
      return;
    }
    setPhase({ kind: 'sending', id: submitted.id });
    const outcome = await submitted.settled;
    if (outcome.status === 'done') {
      if (mounted.current) done(plan.entries.length);
      else notify(plural('stored', plan.entries.length));
    } else if (mounted.current) setPhase({ kind: 'editing', error: outcome.message });
    // Left meanwhile: the refusal must still reach the user (nothing was put away).
    else notify(outcome.message, { error: true });
  }

  return (
    <div className="page putaway-page">
      <button className="text-button back" onClick={back} disabled={sending}>
        <ArrowLeft size={18} aria-hidden="true" /> {t('Courses')}
      </button>
      <h1 className="serif putaway-title">{t('Ranger les courses')}</h1>
      <p className="lead">
        {t('Vérifiez ce qui entre en réserve. Rien ne change avant de valider.')}
      </p>
      <div className="card putaway-list">
        {lines.map((line) => {
          const product = line.productId
            ? state.products.find((p) => p.id === line.productId)
            : undefined;
          const current = choice(line.id, line.quantity);
          const name = product ? productName(product) : line.name;
          const Icon = categoryIcon(lineCategory(state, line));
          const pending = view.stock[product?.id ?? ''];
          return (
            <div className="putaway-row" key={line.id} data-skipped={!current.found || undefined}>
              <div className="putaway-main">
                {product ? (
                  <ProductImage product={product} />
                ) : (
                  <span className="tile">
                    <Icon size={20} aria-hidden="true" />
                  </span>
                )}
                <div className="putaway-text">
                  <strong>{name}</strong>
                  <small>
                    {!current.found
                      ? t('Pas trouvé · reste dans la liste, décoché')
                      : product
                        ? pending
                          ? t('Stock {0} · {1} en cours', {
                              0: number(product.quantity),
                              1: `+${number(pending.delta)}`,
                            })
                          : t('Stock {0} → {1}', {
                              0: number(product.quantity),
                              1: number(Math.min(9999, product.quantity + current.quantity)),
                            })
                        : t('Article libre · quitte la liste, pas de stock')}
                  </small>
                </div>
                {product && current.found && (
                  <Quantity
                    name={name}
                    value={current.quantity}
                    zeroAllowed={false}
                    max={9999 - product.quantity}
                    locked={sending}
                    increaseLabel={t('Un {0} de plus à ranger', { 0: name })}
                    decreaseLabel={t('Un {0} de moins à ranger', { 0: name })}
                    onChange={(delta) =>
                      setChoices((all) => ({
                        ...all,
                        [line.id]: { ...current, quantity: Math.max(1, current.quantity + delta) },
                      }))
                    }
                  />
                )}
              </div>
              <button
                className="text-button skip"
                aria-pressed={!current.found}
                disabled={sending}
                onClick={() =>
                  setChoices((all) => ({
                    ...all,
                    [line.id]: { ...current, found: !current.found },
                  }))
                }
              >
                {current.found ? t('Pas trouvé') : t('Finalement trouvé')}
              </button>
            </div>
          );
        })}
      </div>
      {phase.kind === 'editing' && phase.error && (
        <p className="form-error putaway-error" role="alert">
          <CircleHelp size={18} aria-hidden="true" /> {message(phase.error)}
        </p>
      )}
      <div className="dock">
        <button
          className="btn"
          data-size="lg"
          data-block
          disabled={sending || locked || !lines.length}
          aria-busy={sending || undefined}
          onClick={() => void submit()}
        >
          {sending ? (
            <>
              <span className="spin" aria-hidden="true" /> {t('Rangement…')}
            </>
          ) : (
            <>
              <Check size={20} aria-hidden="true" />
              {count
                ? plural('putAway', count)
                : items
                  ? t('Retirer {0} de la liste', { 0: number(items) })
                  : t('Remettre dans la liste')}
            </>
          )}
        </button>
        <p role="status">
          {uncertain
            ? t('Réponse interrompue : vérification automatique, sans rien doubler.')
            : sending
              ? t('Envoi d’une seule demande au serveur…')
              : t('Une seule validation, confirmée par le serveur.')}
        </p>
      </div>
    </div>
  );
}
