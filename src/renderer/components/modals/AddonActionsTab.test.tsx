import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AddonManifest } from '@yumeshelf/addons';
import enPack from '../../../locales/builtins/en.json';
import type { ElectronAPI } from '../../../shared/types/ipc';
import type { LocaleStrings } from '../../i18n/locale-strings';
import { OverlayProvider, useOptionalOverlay } from '../../providers/OverlayProvider';
import { AddonActionsTab } from './AddonActionsTab';

const strings = enPack.strings as unknown as LocaleStrings;

function makeTaskManifest(): AddonManifest {
  return {
    manifestVersion: 1,
    id: 'addon-task-tool',
    name: 'Task Tool',
    version: '1.0.0',
    author: 'Tester',
    description: 'Runs actions',
    category: 'translation',
    strategy: 'task',
    engineCompatibility: ['RPGM'],
    credentialsSchema: [{ key: 'apiKey', label: 'API Key', required: true }],
    actions: [
      {
        id: 'translate',
        label: 'Translate',
        description: 'Translate game text',
        argsTemplate: ['--translate'],
        mutatesGameFiles: true,
        inputSchema: [{ key: 'lang', label: 'Target Language', type: 'string', required: true }],
      },
      {
        id: 'revert',
        label: 'Revert',
        description: 'Revert changes',
        argsTemplate: ['--revert'],
        mutatesGameFiles: true,
      },
      {
        id: 'inspect',
        label: 'Inspect',
        description: 'Inspect game files',
        argsTemplate: ['--inspect'],
        mutatesGameFiles: false,
      },
    ],
  };
}

function OverlayProbe() {
  const overlay = useOptionalOverlay();
  const taskModal = overlay?.modalStack.find((m) => m.type === 'addon-task-input');
  const managerModal = overlay?.modalStack.find((m) => m.type === 'addons-manager');
  return (
    <>
      <div data-testid="task-modal-probe">
        {taskModal?.type === 'addon-task-input'
          ? `${taskModal.payload.addonId}:${taskModal.payload.action.id}`
          : ''}
      </div>
      <div data-testid="manager-modal-probe">
        {managerModal?.type === 'addons-manager' && managerModal.payload
          ? `${managerModal.payload.gameKey}:${managerModal.payload.focusAddonId}:${managerModal.payload.initialDetailSubTab}`
          : ''}
      </div>
    </>
  );
}

describe('AddonActionsTab', () => {
  it('handles parameterized modals, missing credentials, direct dispatch, and running-game locks', async () => {
    const getAddonCredentialsStatus = vi
      .fn<NonNullable<ElectronAPI['getAddonCredentialsStatus']>>()
      .mockResolvedValueOnce({ persistenceMode: 'os-keychain', configured: { apiKey: false } })
      .mockResolvedValueOnce({ persistenceMode: 'os-keychain', configured: { apiKey: true } })
      .mockResolvedValueOnce({ persistenceMode: 'os-keychain', configured: { apiKey: true } });
    const runAddonTask = vi.fn<NonNullable<ElectronAPI['runAddonTask']>>().mockResolvedValue({
      taskId: 'task-1',
      seq: 1,
      gameKey: 'game-rpgm-1',
      addonId: 'addon-task-tool',
      addonName: 'Task Tool',
      actionId: 'revert',
      actionLabel: 'Revert',
      status: 'queued',
      mutatesGameFiles: true,
      cancellable: true,
      createdAt: 1,
    });

    const api: Partial<ElectronAPI> = { getAddonCredentialsStatus, runAddonTask };
    const manifest = makeTaskManifest();

    const { rerender } = render(
      <OverlayProvider>
        <OverlayProbe />
        <AddonActionsTab
          gameKey="game-rpgm-1"
          gameName="Demo Game"
          addonId="addon-task-tool"
          addonName="Task Tool"
          manifest={manifest}
          isGameRunning={false}
          electronAPI={api}
          strings={strings}
        />
      </OverlayProvider>
    );

    const translateBtn = screen.getByTestId('task-action-btn-addon-task-tool-translate');
    const revertBtn = screen.getByTestId('task-action-btn-addon-task-tool-revert');
    const inspectBtn = screen.getByTestId('task-action-btn-addon-task-tool-inspect');

    // (1) Parameterized action opens addon-task-input modal via OverlayProvider
    fireEvent.click(translateBtn);
    expect(screen.getByTestId('task-modal-probe')).toHaveTextContent('addon-task-tool:translate');

    // (2) Non-parameterized action with missing credentials surfaces inline prompt + Settings fallback deep-link
    await act(async () => {
      fireEvent.click(revertBtn);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(runAddonTask).not.toHaveBeenCalled();
    expect(screen.getByTestId('addon-actions-missing-credentials')).toHaveTextContent('API Key');

    fireEvent.click(screen.getByTestId('addon-actions-open-credentials-btn'));
    expect(screen.queryByTestId('addon-actions-missing-credentials')).toBeNull();
    expect(screen.getByTestId('manager-modal-probe')).toHaveTextContent(
      'game-rpgm-1:addon-task-tool:settings'
    );

    // (3) Configured credentials dispatch runAddonTask directly
    await act(async () => {
      fireEvent.click(revertBtn);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(runAddonTask).toHaveBeenCalledWith({
      gameKey: 'game-rpgm-1',
      addonId: 'addon-task-tool',
      actionId: 'revert',
    });

    // (4) Running game sets aria-disabled="true" (focusable) on mutating action and blocks dispatch
    rerender(
      <OverlayProvider>
        <OverlayProbe />
        <AddonActionsTab
          gameKey="game-rpgm-1"
          gameName="Demo Game"
          addonId="addon-task-tool"
          addonName="Task Tool"
          manifest={manifest}
          isGameRunning={true}
          electronAPI={api}
          strings={strings}
        />
      </OverlayProvider>
    );

    expect(revertBtn).toHaveAttribute('aria-disabled', 'true');
    expect((revertBtn as HTMLButtonElement).disabled).toBe(false);
    expect(revertBtn).toHaveAttribute('title', 'Stop the game before changing add-ons.');
    expect(inspectBtn).toHaveAttribute('aria-disabled', 'false');

    runAddonTask.mockClear();
    fireEvent.click(revertBtn);
    expect(runAddonTask).not.toHaveBeenCalled();

    // (5) Read-only action remains aria-disabled="false" and dispatches while running
    await act(async () => {
      fireEvent.click(inspectBtn);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(runAddonTask).toHaveBeenCalledWith({
      gameKey: 'game-rpgm-1',
      addonId: 'addon-task-tool',
      actionId: 'inspect',
    });
  });

  it('invokes onOpenSettings directly and clears missingCredPrompt when provided', async () => {
    const onOpenSettings = vi.fn();
    const getAddonCredentialsStatus = vi
      .fn<NonNullable<ElectronAPI['getAddonCredentialsStatus']>>()
      .mockResolvedValue({ persistenceMode: 'os-keychain', configured: { apiKey: false } });

    render(
      <OverlayProvider>
        <OverlayProbe />
        <AddonActionsTab
          gameKey="game-rpgm-1"
          gameName="Demo Game"
          addonId="addon-task-tool"
          addonName="Task Tool"
          manifest={makeTaskManifest()}
          isGameRunning={false}
          electronAPI={{ getAddonCredentialsStatus }}
          strings={strings}
          onOpenSettings={onOpenSettings}
        />
      </OverlayProvider>
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('task-action-btn-addon-task-tool-revert'));
      await Promise.resolve();
      await Promise.resolve();
    });

    fireEvent.click(screen.getByTestId('addon-actions-open-credentials-btn'));
    expect(screen.queryByTestId('addon-actions-missing-credentials')).toBeNull();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('manager-modal-probe')).toHaveTextContent('');
  });
});
