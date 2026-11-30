import { useEffect, useState } from 'react';
import { Delete, Minus, Plus } from 'lucide-react';
import { t, number, categoryLabel } from '../i18n';
import { MAX_QUANTITY, type Category } from '../model';
import { Modal, categoryIcon } from '../components';

/** Category by icon, one tap, no keyboard (« À compléter », product sheet, creation). */
export function CategoryGrid({
  categories,
  value,
  onChange,
  disabled = false,
}: {
  categories: Category[];
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
}) {
  return (
    <div className="category-grid">
      {categories.map((c) => {
        const Icon = categoryIcon(c);
        return (
          <button
            key={c.id}
            type="button"
            disabled={disabled}
            aria-pressed={value === c.id}
            style={{ background: c.key ? `var(--t-${c.key})` : 'var(--t-none)' }}
            onClick={() => onChange(value === c.id ? null : c.id)}
          >
            <Icon size={22} aria-hidden="true" />
            <span>{categoryLabel(c)}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A stepper whose lowest step is « none » (null): the threshold (« Ne pas surveiller ») or the
 * target (« Jusqu'au seuil »). `floor` is the smallest number it can hold.
 */
export function OptionalStepper({
  value,
  onChange,
  floor,
  none,
  text,
  lower,
  higher,
  disabled = false,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  floor: number;
  none: string;
  text: (value: number) => string;
  lower: string;
  higher: string;
  disabled?: boolean;
}) {
  return (
    <div className="threshold">
      <button
        type="button"
        className="quantity-button"
        aria-label={lower}
        disabled={disabled || value === null}
        onClick={() => onChange(value !== null && value > floor ? value - 1 : null)}
      >
        <Minus size={18} />
      </button>
      <output aria-live="polite">{value === null ? none : text(value)}</output>
      <button
        type="button"
        className="quantity-button"
        aria-label={higher}
        disabled={disabled || (value ?? 0) >= MAX_QUANTITY}
        onClick={() => onChange(value === null ? floor : value + 1)}
      >
        <Plus size={18} />
      </button>
    </div>
  );
}

/**
 * « Fixer à N » : a keypad, so the phone keyboard never covers the list. Digits can also be
 * typed on a physical keyboard. The value is sent as a delta by the caller.
 */
export function QuantityPad({
  name,
  current,
  close,
  submit,
}: {
  name: string;
  current: number;
  close: () => void;
  submit: (value: number) => void;
}) {
  const [digits, setDigits] = useState('');
  const value = digits === '' ? null : Number(digits);
  const press = (key: string) =>
    setDigits((d) =>
      key === 'back'
        ? d.slice(0, -1)
        : (d === '0' ? key : d + key).replace(/^0+(?=\d)/, '').slice(0, 4),
    );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (/^\d$/.test(event.key)) press(event.key);
      else if (event.key === 'Backspace') press('back');
      else if (event.key === 'Enter' && value !== null) {
        event.preventDefault();
        submit(value);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <Modal title={t('Fixer la quantité')} close={close}>
      <p className="form-note">
        {t('{0} · {1} en stock confirmé', { 0: name, 1: number(current) })}
      </p>
      <output className="pad-value" aria-live="polite" data-empty={value === null || undefined}>
        {value === null ? number(current) : number(value)}
      </output>
      <div className="pad" role="group" aria-label={t('Pavé numérique')}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0'].map((key) => (
          <button
            key={key}
            type="button"
            className="pad-key"
            aria-label={key === 'back' ? t('Effacer un chiffre') : undefined}
            onClick={() => press(key)}
          >
            {key === 'back' ? <Delete size={22} aria-hidden="true" /> : key}
          </button>
        ))}
        <button
          type="button"
          className="pad-key ok"
          disabled={value === null || value > MAX_QUANTITY}
          onClick={() => value !== null && submit(value)}
        >
          {value === null ? t('Fixer') : t('Fixer à {0}', { 0: number(value) })}
        </button>
      </div>
    </Modal>
  );
}
