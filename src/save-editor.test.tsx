import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import * as migrations from './renderer/state/ui-storage-migrations';
import * as theme from './renderer/utils/theme';

vi.mock('./renderer/save-editor/SaveEditorApp', () => ({
  SaveEditorApp: ({ gameKey, initialFile }: { gameKey: string; initialFile?: string }) => (
    <div data-testid="save-editor-app" data-game-key={gameKey} data-initial-file={initialFile ?? ''} />
  ),
}));

import { mountStandaloneSaveEditor } from './save-editor';

describe('mountStandaloneSaveEditor', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    window.localStorage.clear();
    root = document.createElement('div');
    root.id = 'save-editor-root';
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    delete window.__IS_STANDALONE_SAVE_EDITOR__;
    vi.restoreAllMocks();
  });

  it('runs migrateUiPreferences before applyTheme during standalone boot', async () => {
    const callOrder: string[] = [];
    const migrateSpy = vi.spyOn(migrations, 'migrateUiPreferences').mockImplementation(() => {
      callOrder.push('migrateUiPreferences');
    });
    const themeSpy = vi.spyOn(theme, 'applyTheme').mockImplementation(() => {
      callOrder.push('applyTheme');
      return 'system';
    });

    let dispose: (() => void) | undefined;
    await act(async () => {
      dispose = await mountStandaloneSaveEditor(root, '?gameKey=demo-game&file=file1.rmmzsave');
    });

    expect(migrateSpy).toHaveBeenCalledTimes(1);
    expect(migrateSpy).toHaveBeenCalledWith(window.localStorage);
    expect(themeSpy).toHaveBeenCalledTimes(1);
    expect(themeSpy).toHaveBeenCalledWith(undefined, window.localStorage);
    expect(callOrder).toEqual(['migrateUiPreferences', 'applyTheme']);
    expect(window.__IS_STANDALONE_SAVE_EDITOR__).toBe(true);
    expect(document.body.classList.contains('standalone-save-editor')).toBe(true);

    const rendered = root.querySelector('[data-testid="save-editor-app"]');
    expect(rendered?.getAttribute('data-game-key')).toBe('demo-game');
    expect(rendered?.getAttribute('data-initial-file')).toBe('file1.rmmzsave');

    await act(async () => {
      dispose?.();
    });
    expect(document.body.classList.contains('standalone-save-editor')).toBe(false);
  });

  it('migrates legacy preferences in shared localStorage and stamps storage version on boot', async () => {
    window.localStorage.setItem('yumeshelf_sort_pref', 'rj');
    window.localStorage.setItem('yumeshelf_custom_order', JSON.stringify(['g1', 'g2']));

    let dispose: (() => void) | undefined;
    await act(async () => {
      dispose = await mountStandaloneSaveEditor(root, '?gameKey=g1');
    });

    expect(window.localStorage.getItem('yumeshelf_sort_pref')).toBe('date');
    expect(JSON.parse(window.localStorage.getItem('yumeshelf_custom_order')!)).toEqual({
      schemaVersion: 1,
      order: ['g1', 'g2'],
    });
    expect(window.localStorage.getItem('yumeshelf_storage_version')).toBe(
      String(migrations.CURRENT_UI_STORAGE_VERSION)
    );

    await act(async () => {
      dispose?.();
    });
  });
});
