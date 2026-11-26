import { t, message, label } from './i18n';
import { LanguageSettings } from './LanguageSettings';
import type { useThemePreference } from './theme';
import { PALETTES } from './theme';

export type ThemeController = ReturnType<typeof useThemePreference>;
/** Language and palette. Light or dark follows the phone and is not a setting. */
export function AppearanceSettings({ theme }: { theme: ThemeController }) {
  return (
    <>
      <LanguageSettings />
      <fieldset className="theme-settings">
        <legend>{t('Couleurs')}</legend>
        <div className="theme-options">
          {PALETTES.map(([value, name, description]) => (
            <label key={value}>
              <input
                type="radio"
                name="palette"
                value={value}
                checked={theme.preference === value}
                onChange={() => theme.chooseTheme(value)}
              />
              <span className="palette-swatch" data-swatch={value} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <b>
                {label(name)}
                <small>{t(description)}</small>
              </b>
            </label>
          ))}
        </div>
        <p className="form-note">{t('Clair ou sombre suit le réglage du téléphone.')}</p>
        {theme.error && (
          <p role="alert" className="form-error">
            {message(theme.error)}
          </p>
        )}
      </fieldset>
    </>
  );
}
