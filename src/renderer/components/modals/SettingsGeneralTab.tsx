import React from 'react';
import type { AddonCleanOnExitGlobalMode } from '../../../shared/types/ipc';
import type { LocaleStrings } from '../../i18n/locale-strings';

export interface SettingsGeneralTabProps {
  language: string;
  strings: LocaleStrings;
  theme: string;
  installedLanguages: ReadonlyArray<{ code: string; label: string }>;
  addonCleanOnExitMode: AddonCleanOnExitGlobalMode;
  isUpdatingConfig?: boolean;
  onThemeChange: (nextTheme: string) => void;
  onLanguageChange: (nextLang: string) => void;
  onAddonCleanOnExitModeChange: (nextMode: AddonCleanOnExitGlobalMode) => void;
  onOpenLanguagePack?: () => void;
}

export function SettingsGeneralTab({
  language,
  strings,
  theme,
  installedLanguages,
  addonCleanOnExitMode,
  isUpdatingConfig = false,
  onThemeChange,
  onLanguageChange,
  onAddonCleanOnExitModeChange,
  onOpenLanguagePack,
}: SettingsGeneralTabProps): React.JSX.Element {
  return (
    <div
      id="settings-panel-general"
      role="tabpanel"
      aria-labelledby="settings-tab-general"
      className="settings-tab-panel"
    >
      <div className="setting-item">
        <label htmlFor="theme-select">
          {language === 'en' ? 'Theme' : strings.theme || 'Theme'}
        </label>
        <div className="setting-control-zone">
          <select
            id="theme-select"
            value={theme}
            onChange={(e) => onThemeChange(e.target.value)}
          >
            <option value="system">{strings.theme_system || 'System'}</option>
            <option value="dark">{strings.theme_dark || 'Dark'}</option>
            <option value="light">{strings.theme_light || 'Light'}</option>
          </select>
        </div>
      </div>

      <div className="setting-item">
        <label htmlFor="language-select">{strings.lang || 'Language'}</label>
        <div className="setting-control-zone setting-field-group">
          <button
            type="button"
            className="small-btn secondary-btn"
            onClick={() => onOpenLanguagePack?.()}
          >
            {strings.settings_more_languages || 'More languages...'}
          </button>
          <select
            id="language-select"
            value={language}
            onChange={(e) => onLanguageChange(e.target.value)}
          >
            {installedLanguages.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="setting-item">
        <label htmlFor="addon-clean-on-exit-select">
          {strings.settings_addons_clean_on_exit_label}
        </label>
        <div className="setting-control-zone">
          <select
            id="addon-clean-on-exit-select"
            value={addonCleanOnExitMode}
            aria-disabled={Boolean(isUpdatingConfig)}
            style={isUpdatingConfig ? { pointerEvents: 'none', opacity: 0.6 } : undefined}
            onKeyDown={(e) => {
              if (
                isUpdatingConfig &&
                (e.key === 'ArrowUp' ||
                  e.key === 'ArrowDown' ||
                  e.key === 'ArrowLeft' ||
                  e.key === 'ArrowRight' ||
                  e.key === ' ' ||
                  e.key === 'Enter')
              ) {
                e.preventDefault();
              }
            }}
            onChange={(e) => {
              if (isUpdatingConfig) return;
              const val = e.target.value;
              if (val === 'default' || val === 'always' || val === 'never') {
                onAddonCleanOnExitModeChange(val);
              }
            }}
          >
            <option value="default">{strings.settings_addons_clean_on_exit_default}</option>
            <option value="always">{strings.settings_addons_clean_on_exit_always}</option>
            <option value="never">{strings.settings_addons_clean_on_exit_never}</option>
          </select>
        </div>
      </div>
    </div>
  );
}
