import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AddonItemCategorySpec, GameAddonItemsSnapshot } from '@yumeshelf/addons';
import enPack from '../../../locales/builtins/en.json';
import type { LocaleStrings } from '../../i18n/locale-strings';
import { AddonSettingsForm, validateRawSettingsJson } from './AddonSettingsForm';

const strings = enPack.strings as unknown as LocaleStrings;

describe('AddonSettingsForm', () => {
  it('renders Clean on Exit select and Save button for file-deploying addon with empty schema', async () => {
    const onSaveSettings = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <AddonSettingsForm
        addonId="shim-addon"
        gameKey="g1"
        configSchema={[]}
        showCleanOnExitControl={true}
        globalCleanOnExitMode="default"
        manifestCleanOnExitDefault={false}
        initialCleanOnExit={undefined}
        strings={strings}
        onSaveSettings={onSaveSettings}
      />
    );

    const select = screen.getByTestId('addon-clean-on-exit-select') as HTMLSelectElement;
    expect(select.value).toBe('inherit');
    const saveBtn = screen.getByRole('button', { name: strings.addons_settings_save });
    expect(saveBtn).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'off' } });
    await act(async () => {
      fireEvent.click(saveBtn);
      await Promise.resolve();
    });
    expect(onSaveSettings).toHaveBeenLastCalledWith({ settings: {}, cleanOnExit: false });

    fireEvent.change(select, { target: { value: 'on' } });
    await act(async () => {
      fireEvent.click(saveBtn);
      await Promise.resolve();
    });
    expect(onSaveSettings).toHaveBeenLastCalledWith({ settings: {}, cleanOnExit: true });

    fireEvent.change(select, { target: { value: 'inherit' } });
    await act(async () => {
      fireEvent.click(saveBtn);
      await Promise.resolve();
    });
    expect(onSaveSettings).toHaveBeenLastCalledWith({ settings: {}, cleanOnExit: 'inherit' });

    // Transition initialCleanOnExit true -> undefined resets DOM value to 'inherit'
    rerender(
      <AddonSettingsForm
        addonId="shim-addon"
        gameKey="g1"
        configSchema={[]}
        showCleanOnExitControl={true}
        initialCleanOnExit={true}
        strings={strings}
        onSaveSettings={onSaveSettings}
      />
    );
    expect(select.value).toBe('on');

    rerender(
      <AddonSettingsForm
        addonId="shim-addon"
        gameKey="g1"
        configSchema={[]}
        showCleanOnExitControl={true}
        initialCleanOnExit={undefined}
        strings={strings}
        onSaveSettings={onSaveSettings}
      />
    );
    expect(select.value).toBe('inherit');
  });

  it('hides Save button when !showCleanOnExitControl and schema is empty, and omits cleanOnExit from payload', async () => {
    const onSaveSettings = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <AddonSettingsForm
        addonId="plain-addon"
        gameKey="g1"
        configSchema={[]}
        showCleanOnExitControl={false}
        strings={strings}
        onSaveSettings={onSaveSettings}
      />
    );

    expect(screen.queryByTestId('addon-clean-on-exit-select')).toBeNull();
    expect(screen.queryByRole('button', { name: strings.addons_settings_save })).toBeNull();

    rerender(
      <AddonSettingsForm
        addonId="plain-addon"
        gameKey="g1"
        configSchema={[{ key: 'note', type: 'string', label: 'Note' }]}
        showCleanOnExitControl={false}
        strings={strings}
        onSaveSettings={onSaveSettings}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: strings.addons_settings_save }));
      await Promise.resolve();
    });

    const call = onSaveSettings.mock.calls[0][0] as Record<string, unknown>;
    expect(call).toEqual({ settings: { note: '' } });
    expect('cleanOnExit' in call).toBe(false);
  });

  it('populates dynamic selectableAs options including stale persisted ID and validates raw JSON properly', async () => {
    const onSaveSettings = vi.fn().mockResolvedValue(true);
    const itemsSchema: AddonItemCategorySpec[] = [
      {
        id: 'translations',
        label: 'Translations',
        kind: 'directory-pattern',
        root: 'gameDir',
        patterns: ['www-*'],
        selectableAs: 'activeLang',
      },
    ];
    const itemsSnapshot: GameAddonItemsSnapshot = {
      gameKey: 'g1',
      addonId: 'pretrans',
      hasPersistedDeployment: false,
      categories: [
        {
          categoryId: 'translations',
          label: 'Translations',
          kind: 'directory-pattern',
          selectableAs: 'activeLang',
          items: [
            {
              id: 'en',
              label: 'English Pack',
              relPath: 'www-en',
              root: 'gameDir',
              sizeBytes: 100,
              fileCount: 1,
              isActive: false,
            },
          ],
        },
      ],
    };

    render(
      <AddonSettingsForm
        addonId="pretrans"
        gameKey="g1"
        configSchema={[
          { key: 'activeLang', type: 'select', label: 'Active Language', options: ['static-fallback'] },
          { key: 'mode', type: 'select', label: 'Mode', options: ['fast', 'accurate'] },
        ]}
        itemsSchema={itemsSchema}
        itemsSnapshot={itemsSnapshot}
        initialSettings={{ activeLang: 'deleted-id', mode: 'fast' }}
        strings={strings}
        onSaveSettings={onSaveSettings}
      />
    );

    const langSelect = screen.getByLabelText('Active Language') as HTMLSelectElement;
    expect(langSelect.value).toBe('deleted-id');
    expect(langSelect.querySelector('option[value="deleted-id"]')).toHaveTextContent(
      'deleted-id (missing)'
    );
    expect(langSelect.querySelector('option[value=""]')).toHaveTextContent('None');
    expect(langSelect.querySelector('option[value="en"]')).toHaveTextContent('English Pack');

    // Toggle to Raw JSON mode
    fireEvent.click(screen.getByRole('button', { name: strings.addons_settings_raw_json }));
    const rawInput = screen.getByTestId('addon-settings-raw-json-input') as HTMLTextAreaElement;

    // Accept dynamic item ID
    fireEvent.change(rawInput, {
      target: { value: JSON.stringify({ activeLang: 'en', mode: 'fast' }) },
    });
    fireEvent.click(screen.getByRole('button', { name: strings.addons_settings_raw_json }));
    expect(screen.queryByTestId('addon-settings-validation-error')).toBeNull();

    // Accept empty '' on dynamic selectableAs field on submit
    fireEvent.click(screen.getByRole('button', { name: strings.addons_settings_raw_json }));
    fireEvent.change(screen.getByTestId('addon-settings-raw-json-input'), {
      target: { value: JSON.stringify({ activeLang: '', mode: 'accurate' }) },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: strings.addons_settings_save }));
      await Promise.resolve();
    });
    expect(onSaveSettings).toHaveBeenCalledWith({
      settings: { activeLang: '', mode: 'accurate' },
    });

    // Reject unknown non-empty ID and static select ''
    expect(
      validateRawSettingsJson(
        JSON.stringify({ activeLang: 'deleted-id', mode: 'fast' }),
        [
          { key: 'activeLang', type: 'select', label: 'Active Language' },
          { key: 'mode', type: 'select', label: 'Mode', options: ['fast', 'accurate'] },
        ],
        strings,
        { activeLang: ['en'] }
      ).ok
    ).toBe(false);

    expect(
      validateRawSettingsJson(
        JSON.stringify({ activeLang: '', mode: 'fast' }),
        [
          { key: 'activeLang', type: 'select', label: 'Active Language' },
          { key: 'mode', type: 'select', label: 'Mode', options: ['fast', 'accurate'] },
        ],
        strings,
        { activeLang: [] }
      ).ok
    ).toBe(true);

    expect(
      validateRawSettingsJson(
        JSON.stringify({ mode: '' }),
        [{ key: 'mode', type: 'select', label: 'Mode', options: ['fast', 'accurate'] }],
        strings,
        { activeLang: ['en'] }
      ).ok
    ).toBe(false);
  });

  it('toggles conditional fields transitively, preserves hidden settings on save, and renders optionLabels safely', async () => {
    const onSaveSettings = vi.fn(async () => true);
    render(
      <AddonSettingsForm
        addonId="cond-addon"
        gameKey="game-1"
        configSchema={[
          {
            key: 'provider',
            type: 'select',
            label: 'Provider',
            options: ['gtx', 'ollama', 'toString'],
            optionLabels: {
              gtx: 'Google GTX',
              ollama: 'Ollama (Local LLM)',
            },
            default: 'ollama',
          },
          {
            key: 'useCustomHost',
            type: 'boolean',
            label: 'Use Custom Host',
            default: true,
            visibleWhen: { field: 'provider', equals: 'ollama' },
          },
          {
            key: 'ollamaHost',
            type: 'string',
            label: 'Ollama Host',
            default: 'http://127.0.0.1:11434',
            visibleWhen: { field: 'useCustomHost', equals: true },
          },
        ]}
        initialSettings={{
          provider: 'ollama',
          useCustomHost: true,
          ollamaHost: 'http://127.0.0.1:11435',
        }}
        strings={strings}
        onSaveSettings={onSaveSettings}
      />
    );

    const providerSelect = screen.getByLabelText('Provider') as HTMLSelectElement;
    expect(providerSelect.querySelector('option[value="ollama"]')).toHaveTextContent(
      'Ollama (Local LLM)'
    );
    // Inherited Object.prototype key with no own optionLabels entry renders literal string
    expect(providerSelect.querySelector('option[value="toString"]')).toHaveTextContent('toString');
    expect(screen.getByLabelText('Use Custom Host')).toBeInTheDocument();
    expect(screen.getByLabelText('Ollama Host')).toBeInTheDocument();

    // Switch provider to 'gtx' -> hides both useCustomHost and transitively ollamaHost
    fireEvent.change(providerSelect, { target: { value: 'gtx' } });
    expect(screen.queryByLabelText('Use Custom Host')).toBeNull();
    expect(screen.queryByLabelText('Ollama Host')).toBeNull();

    // Save -> hidden persisted settings are preserved, canonical value 'gtx' is saved
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: strings.addons_settings_save }));
      await Promise.resolve();
    });
    expect(onSaveSettings).toHaveBeenCalledWith({
      settings: {
        provider: 'gtx',
        useCustomHost: true,
        ollamaHost: 'http://127.0.0.1:11435',
      },
    });
  });
});
