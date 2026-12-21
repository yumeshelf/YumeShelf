import React from 'react';
import type { AddonCleanOnExitGlobalMode } from '../../../shared/types/ipc';
import type { LocaleStrings } from '../../i18n/locale-strings';
import { SettingInfoTooltip } from './SettingInfoTooltip';

export interface SettingsAddonsTabProps {
  strings: LocaleStrings;
  addonCleanOnExitMode: AddonCleanOnExitGlobalMode;
  marketplaceAutoFilterByEngine: boolean;
  showIncompatibleByDefault: boolean;
  isUpdatingConfig?: boolean;
  onAddonCleanOnExitModeChange: (nextMode: AddonCleanOnExitGlobalMode) => void;
  onMarketplaceAutoFilterByEngineChange: (enabled: boolean) => void;
  onShowIncompatibleByDefaultChange: (enabled: boolean) => void;
  onOpenAddonsManager?: () => void;
}

export function SettingsAddonsTab({
  strings,
  addonCleanOnExitMode,
  marketplaceAutoFilterByEngine,
  showIncompatibleByDefault,
  isUpdatingConfig = false,
  onAddonCleanOnExitModeChange,
  onMarketplaceAutoFilterByEngineChange,
  onShowIncompatibleByDefaultChange,
  onOpenAddonsManager,
}: SettingsAddonsTabProps): React.JSX.Element {
  const lockedSelectStyle = isUpdatingConfig ? { pointerEvents: 'none' as const, opacity: 0.6 } : undefined;
  const blockLockedKeys = (e: React.KeyboardEvent<HTMLSelectElement>) => {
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
  };

  return (
    <div
      id="settings-panel-addons"
      role="tabpanel"
      aria-labelledby="settings-tab-addons"
      className="settings-tab-panel"
    >
      <div className="setting-item">
        <div className="setting-label-with-info">
          <label htmlFor="addon-marketplace-auto-filter-select">
            {strings.settings_addons_marketplace_auto_filter_label ||
              'Auto-filter Marketplace by game engine'}
          </label>
          <SettingInfoTooltip
            text={
              strings.settings_addons_marketplace_auto_filter_description ||
              "When opening Marketplace from a game, automatically filter add-ons to match that game's engine."
            }
          />
        </div>
        <div className="setting-control-zone">
          <select
            id="addon-marketplace-auto-filter-select"
            value={marketplaceAutoFilterByEngine ? 'on' : 'off'}
            aria-disabled={Boolean(isUpdatingConfig)}
            style={lockedSelectStyle}
            onKeyDown={blockLockedKeys}
            onChange={(e) => {
              if (isUpdatingConfig) return;
              onMarketplaceAutoFilterByEngineChange(e.target.value === 'on');
            }}
          >
            <option value="off">{strings.option_off || 'Off'}</option>
            <option value="on">{strings.option_on || 'On'}</option>
          </select>
        </div>
      </div>

      <div className="setting-item">
        <div className="setting-label-with-info">
          <label htmlFor="addon-clean-on-exit-select">
            {strings.settings_addons_clean_on_exit_label}
          </label>
          <SettingInfoTooltip
            text={
              strings.settings_addons_clean_on_exit_description ||
              'Choose whether deployed add-on files are removed when a game exits.'
            }
          />
        </div>
        <div className="setting-control-zone">
          <select
            id="addon-clean-on-exit-select"
            value={addonCleanOnExitMode}
            aria-disabled={Boolean(isUpdatingConfig)}
            style={lockedSelectStyle}
            onKeyDown={blockLockedKeys}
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

      <div className="setting-item">
        <div className="setting-label-with-info">
          <label htmlFor="addon-show-incompatible-default-select">
            {strings.settings_addons_show_incompatible_default_label ||
              'Show incompatible add-ons by default'}
          </label>
          <SettingInfoTooltip
            text={
              strings.settings_addons_show_incompatible_default_description ||
              "Start the per-game Add-ons tab with incompatible add-ons visible."
            }
          />
        </div>
        <div className="setting-control-zone">
          <select
            id="addon-show-incompatible-default-select"
            value={showIncompatibleByDefault ? 'on' : 'off'}
            aria-disabled={Boolean(isUpdatingConfig)}
            style={lockedSelectStyle}
            onKeyDown={blockLockedKeys}
            onChange={(e) => {
              if (isUpdatingConfig) return;
              onShowIncompatibleByDefaultChange(e.target.value === 'on');
            }}
          >
            <option value="off">{strings.option_off || 'Off'}</option>
            <option value="on">{strings.option_on || 'On'}</option>
          </select>
        </div>
      </div>

      {onOpenAddonsManager && (
        <div className="setting-item">
          <label>
            {strings.settings_addons_manage_label || 'Add-ons Manager'}
          </label>
          <div className="setting-control-zone">
            <button
              type="button"
              id="settings-open-addons-manager-btn"
              className="small-btn secondary-btn"
              onClick={onOpenAddonsManager}
            >
              {strings.settings_addons_open_manager || 'Open Add-ons Manager'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
