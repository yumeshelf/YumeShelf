import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AddonManifest,
  GameAddonConfig,
  InstalledAddonRecord,
} from '@yumeshelf/addons';
import { resolveAddonCapabilities } from '@yumeshelf/addons/capabilities';
import type { ElectronAPI, GameAddonCompatibilityIpcEntry } from '../../../shared/types/ipc';
import type { LocaleStrings } from '../../i18n/locale-strings';
import {
  hasNewerCatalogVersion,
  isAppVersionTooOld,
  type AddonPendingAction,
  type GameAddonsFetchState,
} from '../../hooks/useAddonsManager';

const INTERACTIVE_ROW_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [data-interactive]';

export interface AddonsGameTabProps {
  readonly gameKey: string;
  readonly gameName: string;
  readonly isGameRunning: boolean;
  readonly gameAddons: readonly GameAddonConfig[];
  readonly gameAddonsState: GameAddonsFetchState;
  readonly catalogById: ReadonlyMap<string, AddonManifest>;
  readonly defaultShowIncompatible?: boolean;
  readonly appVersion: string | null;
  readonly pendingById: Readonly<Record<string, AddonPendingAction>>;
  readonly electronAPI?: Partial<ElectronAPI>;
  readonly showToast?: (message: string, durationMs?: number) => void;
  readonly strings: LocaleStrings;
  readonly onSelectAddon: (addonId: string) => void;
  readonly onOpenAddonSettings?: (addonId: string) => void;
  readonly onToggleEnabled: (gameKey: string, addonId: string, nextEnabled: boolean) => Promise<unknown>;
  readonly onTogglePin: (record: InstalledAddonRecord) => Promise<unknown>;
  readonly onUpdateAddon: (addonId: string) => Promise<unknown>;
  readonly onUninstallAddon: (addonId: string) => Promise<unknown>;
  readonly onRetry: () => Promise<unknown>;
  readonly headerActions?: React.ReactNode;
  readonly topBanner?: React.ReactNode;
}

function formatTemplate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.replaceAll(`{${key}}`, value),
    template
  );
}

export function AddonsGameTab({
  gameKey,
  isGameRunning,
  gameAddons,
  gameAddonsState,
  catalogById,
  defaultShowIncompatible = false,
  appVersion,
  pendingById,
  strings,
  onSelectAddon,
  onToggleEnabled,
  onTogglePin,
  onUpdateAddon,
  onUninstallAddon,
  onRetry,
  headerActions,
  topBanner,
}: AddonsGameTabProps): React.ReactElement {
  const [showIncompatible, setShowIncompatible] = useState(defaultShowIncompatible);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (!userToggledRef.current) {
      setShowIncompatible(defaultShowIncompatible);
    }
  }, [defaultShowIncompatible]);

  const enabledMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const cfg of gameAddons) {
      map.set(cfg.addonId, Boolean(cfg.enabled));
    }
    return map;
  }, [gameAddons]);

  const visibleEntries: readonly GameAddonCompatibilityIpcEntry[] = useMemo(() => {
    if (gameAddonsState.status !== 'ready') return [];
    if (showIncompatible) {
      return gameAddonsState.entries;
    }
    return gameAddonsState.entries.filter((entry) => entry.compatibility !== 'incompatible');
  }, [gameAddonsState, showIncompatible]);

  const handleRowClick = (e: React.MouseEvent<HTMLElement>, addonId: string) => {
    if ((e.target as Element).closest(INTERACTIVE_ROW_SELECTOR)) return;
    onSelectAddon(addonId);
  };

  return (
    <div className="addons-game-tab" data-testid="addons-game-tab-view">
      <div className="addons-toolbar addons-pane-header" data-testid="addons-pane-header">
        <label className="addons-checkbox-label" data-interactive="true">
          <input
            type="checkbox"
            checked={showIncompatible}
            onChange={(e) => {
              userToggledRef.current = true;
              setShowIncompatible(e.target.checked);
            }}
          />
          <span>{strings.addons_show_incompatible_toggle}</span>
        </label>
        {headerActions && <div className="addons-toolbar-actions">{headerActions}</div>}
      </div>

      <div className="addons-content-body">
        <div className="addons-list">
          {topBanner}

      {isGameRunning && (
        <div
          className="addons-banner"
          role="status"
          data-testid="addons-game-running-lock-banner"
        >
          <span>{strings.addons_game_running_lock}</span>
        </div>
      )}

      {gameAddonsState.status === 'loading' && (
        <div
          className="addons-skeleton-list"
          role="status"
          aria-label={strings.addons_loading}
          data-testid="addons-game-tab-loading"
        >
          <div className="addons-skeleton-row" />
          <div className="addons-skeleton-row" />
        </div>
      )}

      {gameAddonsState.status === 'error' && (
        <div className="addons-banner is-error" role="alert">
          <span>{gameAddonsState.message || strings.addons_load_error}</span>
          <button type="button" className="addons-btn" onClick={() => void onRetry()}>
            {strings.addons_retry}
          </button>
        </div>
      )}

      {gameAddonsState.status === 'ready' && visibleEntries.length === 0 && (
        <div className="addons-empty-state" data-testid="addons-game-tab-empty">
          {strings.addons_game_tab_empty}
        </div>
      )}

      {gameAddonsState.status === 'ready' &&
        visibleEntries.map((entry) => {
          const { record, compatibility } = entry;
          const catalogManifest = catalogById.get(record.id);
          const displayName = record.manifest?.name || catalogManifest?.name || record.id;
          const author = record.manifest?.author || catalogManifest?.author;
          const isEnabled = enabledMap.get(record.id) ?? false;
          const hasUpdate = hasNewerCatalogVersion(record, catalogManifest);
          const versionLocked = isAppVersionTooOld(catalogManifest?.minAppVersion, appVersion);
          const pendingAction = pendingById[record.id];
          const isPending = Boolean(pendingAction);
          const effectiveManifest = record.manifest ?? catalogManifest;
          const hasLaunchBehavior = effectiveManifest
            ? resolveAddonCapabilities(effectiveManifest).hasLaunchBehavior
            : false;

          return (
            <div
              key={record.id}
              className="addons-row is-clickable"
              data-testid={`game-addon-row-${record.id}`}
              onClick={(e) => handleRowClick(e, record.id)}
            >
              {hasLaunchBehavior && (
                <label
                  className="addons-checkbox-label"
                  data-interactive="true"
                  title={isGameRunning ? strings.addons_game_running_lock : undefined}
                >
                  <input
                    type="checkbox"
                    checked={isEnabled}
                    disabled={isGameRunning}
                    aria-label={formatTemplate(strings.addons_enable_addon_aria, {
                      name: displayName,
                    })}
                    title={isGameRunning ? strings.addons_game_running_lock : undefined}
                    onChange={() => {
                      if (isGameRunning) return;
                      void onToggleEnabled(gameKey, record.id, !isEnabled);
                    }}
                  />
                </label>
              )}

              <div className="addons-row-meta">
                <div className="addons-row-header">
                  <span className="addons-row-title">{displayName}</span>
                  <span className="addons-row-version">v{record.version}</span>
                  {author && (
                    <span className="addons-row-author">
                      {formatTemplate(strings.addons_by_author, { author })}
                    </span>
                  )}
                  {compatibility === 'partial-unverified' && (
                    <span
                      className="addons-badge is-warning"
                      data-testid={`partial-badge-${record.id}`}
                    >
                      {strings.addons_partial_unverified_badge}
                    </span>
                  )}
                  {compatibility === 'incompatible' && (
                    <span
                      className="addons-badge is-lock"
                      data-testid={`incompatible-badge-${record.id}`}
                    >
                      {strings.addons_incompatible_badge}
                    </span>
                  )}
                  {hasUpdate && (
                    <span className="addons-badge is-update">
                      {strings.addons_new_version_badge}
                    </span>
                  )}
                </div>
              </div>

              <div className="addons-row-actions">
                {hasUpdate && (
                  <button
                    type="button"
                    className="addons-btn is-primary"
                    aria-disabled={isPending || versionLocked}
                    onClick={() => {
                      if (isPending || versionLocked) return;
                      void onUpdateAddon(record.id);
                    }}
                  >
                    {pendingAction === 'update' ? strings.addons_updating : strings.addons_update}
                  </button>
                )}

                <button
                  type="button"
                  className={`addons-btn ${record.pinned ? 'is-active' : ''}`}
                  aria-pressed={record.pinned}
                  aria-label={formatTemplate(
                    record.pinned ? strings.addons_unpin_aria : strings.addons_pin_aria,
                    { name: displayName }
                  )}
                  aria-disabled={isPending}
                  onClick={() => {
                    if (isPending) return;
                    void onTogglePin(record);
                  }}
                >
                  {record.pinned ? strings.addons_unpin : strings.addons_pin}
                </button>

                <button
                  type="button"
                  className="addons-btn is-danger"
                  aria-disabled={isPending || isGameRunning}
                  title={isGameRunning ? strings.addons_game_running_lock : undefined}
                  onClick={() => {
                    if (isPending || isGameRunning) return;
                    void onUninstallAddon(record.id);
                  }}
                >
                  {pendingAction === 'uninstall'
                    ? strings.addons_uninstalling
                    : strings.addons_uninstall}
                </button>
              </div>
            </div>
          );
        })}
        </div>
      </div>
    </div>
  );
}
