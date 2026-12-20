import React, { useRef, useState } from 'react';
import type { AddonActionSpec, AddonManifest } from '@yumeshelf/addons';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { ElectronAPI } from '../../../shared/types/ipc';
import type { LocaleStrings } from '../../i18n/locale-strings';
import { useOptionalOverlay } from '../../providers/OverlayProvider';

export interface AddonActionsTabProps {
  readonly gameKey: string;
  readonly gameName?: string;
  readonly addonId: string;
  readonly addonName: string;
  readonly manifest: AddonManifest;
  readonly isGameRunning: boolean;
  readonly electronAPI?: Partial<ElectronAPI>;
  readonly showToast?: (message: string, durationMs?: number) => void;
  readonly strings: LocaleStrings;
  readonly onOpenSettings?: () => void;
}

function extractTaskErrorCode(err: unknown): string | null {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  for (const known of [
    'CREDENTIAL_MISSING',
    'TASK_GAME_ACTIVE_CONFLICT',
    'TASK_QUEUE_FULL',
    'TASK_INVALID_INPUT',
  ]) {
    if (msg.includes(known)) return known;
  }
  return null;
}

function formatTemplate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.replaceAll(`{${key}}`, value),
    template
  );
}

export function AddonActionsTab({
  gameKey,
  gameName,
  addonId,
  addonName,
  manifest,
  isGameRunning,
  electronAPI,
  showToast,
  strings,
  onOpenSettings,
}: AddonActionsTabProps): React.ReactElement {
  const api: Partial<ElectronAPI> | undefined =
    electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
  const overlay = useOptionalOverlay();

  const [dispatchingActionKey, setDispatchingActionKey] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [missingCredPrompt, setMissingCredPrompt] = useState<{
    readonly missingLabels: readonly string[];
  } | null>(null);

  const dispatchingRef = useRef<string | null>(null);
  const actions = manifest.actions ?? [];

  const handleOpenSettings = () => {
    setMissingCredPrompt(null);
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    overlay?.openModal('addons-manager', {
      gameKey,
      focusAddonId: addonId,
      initialDetailSubTab: 'settings',
    });
  };

  const handleTriggerAction = async (action: AddonActionSpec) => {
    const isMutating = action.mutatesGameFiles !== false;
    if (isGameRunning && isMutating) return;

    const actionKey = `${addonId}:${action.id}`;
    if (dispatchingRef.current === actionKey) return;

    setTaskError(null);
    setMissingCredPrompt(null);

    if (action.inputSchema && action.inputSchema.length > 0) {
      overlay?.openModal('addon-task-input', {
        gameKey,
        gameName: gameName || gameKey,
        addonId,
        addonName,
        action,
        credentialsSchema: manifest.credentialsSchema,
      });
      return;
    }

    const requiredCreds = (manifest.credentialsSchema ?? []).filter((f) => f.required);
    if (requiredCreds.length > 0 && api?.getAddonCredentialsStatus) {
      dispatchingRef.current = actionKey;
      setDispatchingActionKey(actionKey);
      try {
        const status = await api.getAddonCredentialsStatus(addonId);
        const configured = status?.configured ?? {};
        const missing = requiredCreds.filter((f) => !configured[f.key]).map((f) => f.label);
        if (missing.length > 0) {
          setMissingCredPrompt({ missingLabels: missing });
          return;
        }
      } catch {
        // Proceed to runAddonTask so backend enforces authoritative credential check
      } finally {
        dispatchingRef.current = null;
        setDispatchingActionKey(null);
      }
    }

    if (!api?.runAddonTask) return;

    dispatchingRef.current = actionKey;
    setDispatchingActionKey(actionKey);
    try {
      await api.runAddonTask({
        gameKey,
        addonId,
        actionId: action.id,
      });
      showToast?.(
        formatTemplate(strings.addons_task_started_toast, {
          action: action.label,
          game: gameName || gameKey,
        })
      );
    } catch (err) {
      const code = extractTaskErrorCode(err);
      if (code === 'CREDENTIAL_MISSING') {
        setMissingCredPrompt({ missingLabels: [] });
      } else if (code === 'TASK_GAME_ACTIVE_CONFLICT') {
        setTaskError(strings.addons_task_error_game_active);
      } else if (code === 'TASK_QUEUE_FULL') {
        setTaskError(strings.addons_task_error_queue_full);
      } else if (code === 'TASK_INVALID_INPUT') {
        setTaskError(strings.addons_task_error_invalid_input);
      } else {
        const safeErr = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
        setTaskError(
          formatTemplate(strings.addons_task_error_generic, {
            error: safeErr || 'Unknown error',
          })
        );
      }
    } finally {
      dispatchingRef.current = null;
      setDispatchingActionKey(null);
    }
  };

  return (
    <div className="addons-list" data-testid="addon-actions-tab-content">
      {isGameRunning && (
        <div
          className="addons-banner"
          role="status"
          data-testid="addon-actions-game-running-banner"
        >
          <span>{strings.addons_game_running_lock}</span>
        </div>
      )}

      {missingCredPrompt && (
        <div
          className="addons-banner is-error"
          role="alert"
          data-testid="addon-actions-missing-credentials"
        >
          <span>
            {missingCredPrompt.missingLabels.length > 0
              ? formatTemplate(strings.addons_task_modal_missing_credentials, {
                  fields: missingCredPrompt.missingLabels.join(', '),
                })
              : strings.addons_task_modal_missing_credentials_generic}
          </span>
          <button
            type="button"
            className="addons-btn is-primary"
            data-testid="addon-actions-open-credentials-btn"
            onClick={handleOpenSettings}
          >
            {strings.addons_task_modal_open_settings}
          </button>
        </div>
      )}

      {taskError && (
        <div
          className="addons-banner is-error"
          role="alert"
          data-testid="addon-actions-task-error"
        >
          <span>{taskError}</span>
          <button
            type="button"
            className="addons-btn"
            aria-label={strings.addons_items_dismiss_error}
            onClick={() => setTaskError(null)}
          >
            ×
          </button>
        </div>
      )}

      {actions.length === 0 ? (
        <div className="addons-empty-state" data-testid="addon-actions-empty">
          {strings.addons_actions_empty}
        </div>
      ) : (
        actions.map((action) => {
          const isMutating = action.mutatesGameFiles !== false;
          const isLocked = isGameRunning && isMutating;
          const actionKey = `${addonId}:${action.id}`;
          const isDispatching = dispatchingActionKey === actionKey;

          return (
            <div
              key={action.id}
              className="addons-row"
              data-testid={`addon-action-row-${action.id}`}
            >
              <div className="addons-row-meta">
                <div className="addons-row-header">
                  <span className="addons-row-title">{action.label}</span>
                  {!isMutating && (
                    <span
                      className="addons-badge"
                      data-testid={`addon-action-readonly-${action.id}`}
                    >
                      {strings.addons_actions_read_only_badge}
                    </span>
                  )}
                </div>
                {action.description && (
                  <p className="addons-detail-desc">{action.description}</p>
                )}
              </div>

              <div className="addons-row-actions">
                <button
                  type="button"
                  className="addons-btn is-primary"
                  data-testid={`task-action-btn-${addonId}-${action.id}`}
                  aria-label={formatTemplate(strings.addons_task_action_run_aria, {
                    action: action.label,
                    addon: addonName,
                  })}
                  aria-disabled={isLocked || isDispatching}
                  title={isLocked ? strings.addons_game_running_lock : action.description}
                  onClick={() => {
                    if (isLocked || isDispatching) return;
                    void handleTriggerAction(action);
                  }}
                >
                  {isDispatching ? strings.addons_actions_running : strings.addons_actions_run}
                </button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
