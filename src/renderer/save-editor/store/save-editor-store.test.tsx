import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { NormalizedSaveDto } from '@yumeshelf/engine/types';
import type { ElectronAPI } from '../../../shared/types/ipc';
import {
  createSaveEditorStore,
  getTranslation,
  IDLE_TAB_LOAD_STATE,
  SaveEditorStoreProvider,
  useActiveSaveTabId,
  useActiveTabFields,
  useActiveTabPristineFields,
  useIsMutatingFile,
  useIsTranslating,
  useSaveBulkLoadState,
  useSaveDirtyKeys,
  useSaveDirtyState,
  useSaveEditorDispatch,
  useSaveEditorSelector,
  useSaveEditorStore,
  useSaveElectronAPI,
  useSaveFileStatus,
  useSaveGameKey,
  useSaveModifiedFields,
  useSaveOperationStatus,
  useSaveSearchQuery,
  useSaveTabLoadState,
  useSaveTranslations,
} from './save-editor-store';

function createMockSaveDto(overrides: Partial<NormalizedSaveDto> = {}): NormalizedSaveDto {
  return {
    gameKey: 'game-1',
    fileName: 'slot1.sav',
    strategy: 'rpg-maker-mv',
    tabs: [
      { id: 'variables', label: 'Variables', count: 2 },
      { id: 'switches', label: 'Switches', count: 1 },
    ],
    fields: [
      {
        id: 'variables:1',
        tabId: 'variables',
        key: '1',
        label: 'Gold',
        value: 100,
        type: 'number',
      },
      {
        id: 'variables:2',
        tabId: 'variables',
        key: '2',
        label: 'HeroName',
        value: 'Alex',
        type: 'string',
      },
      {
        id: 'switches:1',
        tabId: 'switches',
        key: '1',
        label: 'BossDefeated',
        value: false,
        type: 'boolean',
      },
    ],
    ...overrides,
  };
}

describe('ObservableSaveEditorStore (Core Actions & Invariants)', () => {
  it('enforces snapshot referential stability and preserves pristine map references across updateField mutations', () => {
    const store = createSaveEditorStore('game-1');
    expect(Object.is(store.getSnapshot(), store.getSnapshot())).toBe(true);

    store.setFileLoaded(createMockSaveDto());
    const snap1 = store.getSnapshot();
    expect(Object.is(snap1, store.getSnapshot())).toBe(true);

    store.updateField('variables:1', 250);
    const snap2 = store.getSnapshot();
    expect(snap2).not.toBe(snap1);
    expect(snap2.pristineFieldsById).toBe(snap1.pristineFieldsById);
    expect(snap2.pristineFieldsByTab).toBe(snap1.pristineFieldsByTab);
    expect(snap2.dirtyKeys).not.toBe(snap1.dirtyKeys);
    expect(snap2.modifiedFields).not.toBe(snap1.modifiedFields);
  });

  it('normalizes field labels to Unicode NFC at store ingress in setFileLoaded and buckets by tabId || general', () => {
    const store = createSaveEditorStore('game-1');
    const nfdLabel = 'Cafe\u0301';
    const nfcLabel = 'Caf\u00e9';

    store.setFileLoaded(
      createMockSaveDto({
        fields: [
          {
            id: 'variables:1',
            tabId: 'variables',
            key: '1',
            label: nfdLabel,
            value: 10,
            type: 'number',
          },
          {
            id: 'general:1',
            tabId: '',
            key: '1',
            label: 'FallbackTab',
            value: 'ok',
            type: 'string',
          },
        ],
      })
    );

    const snap = store.getSnapshot();
    expect(snap.pristineFieldsById.get('variables:1')?.label).toBe(nfcLabel);
    expect(snap.pristineFieldsByTab.get('variables')?.[0]?.label).toBe(nfcLabel);
    expect(snap.pristineFieldsByTab.get('general')?.[0]?.id).toBe('general:1');
    if (snap.fileStatus.state === 'loaded') {
      expect(snap.fileStatus.dto.fields[0].label).toBe(nfcLabel);
    } else {
      expect.unreachable('Expected loaded state');
    }
  });

  it('tracks O(1) dirty state, coerces scalar types, normalizes -0 to 0, ignores empty/NaN/Infinity numbers, and resets fields', () => {
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(
      createMockSaveDto({
        fields: [
          {
            id: 'variables:0',
            tabId: 'variables',
            key: '0',
            label: 'ZeroVar',
            value: 0,
            type: 'number',
          },
          ...createMockSaveDto().fields,
        ],
      })
    );

    const beforeUnknown = store.getSnapshot();
    store.updateField('unknown:999', 42);
    expect(store.getSnapshot()).toBe(beforeUnknown);

    store.updateField('variables:1', '   ');
    expect(store.getSnapshot().dirtyKeys.has('variables:1')).toBe(false);
    store.updateField('variables:1', 'not-a-number');
    expect(store.getSnapshot().dirtyKeys.has('variables:1')).toBe(false);
    store.updateField('variables:1', Infinity);
    expect(store.getSnapshot().dirtyKeys.has('variables:1')).toBe(false);

    store.updateField('variables:1', '500');
    expect(store.getSnapshot().modifiedFields['variables:1']).toBe(500);
    expect(store.getSnapshot().dirtyKeys.has('variables:1')).toBe(true);

    store.updateField('variables:0', -0);
    expect(store.getSnapshot().dirtyKeys.has('variables:0')).toBe(false);
    store.updateField('variables:1', -0);
    expect(Object.is(store.getSnapshot().modifiedFields['variables:1'], 0)).toBe(true);

    store.updateField('variables:1', 100);
    expect(store.getSnapshot().dirtyKeys.has('variables:1')).toBe(false);
    expect('variables:1' in store.getSnapshot().modifiedFields).toBe(false);

    store.updateField('switches:1', 'true');
    expect(store.getSnapshot().modifiedFields['switches:1']).toBe(true);
    store.updateField('switches:1', 'false');
    expect(store.getSnapshot().dirtyKeys.has('switches:1')).toBe(false);

    store.updateField('variables:2', 999);
    expect(store.getSnapshot().modifiedFields['variables:2']).toBe('999');

    store.updateField('variables:1', 300);
    store.resetField('variables:2');
    expect(store.getSnapshot().dirtyKeys.has('variables:2')).toBe(false);
    expect(store.getSnapshot().dirtyKeys.has('variables:1')).toBe(true);

    store.clearDirty();
    expect(store.getSnapshot().dirtyKeys.size).toBe(0);
    expect(store.getSnapshot().modifiedFields).toEqual({});
  });

  it('clamps setFileProgress percent between 0 and 100 and handles undefined/non-finite', () => {
    const store = createSaveEditorStore('game-1');
    store.setFileProgress('slot1.sav', -20);
    expect(store.getSnapshot().fileStatus).toEqual({
      state: 'loading',
      fileName: 'slot1.sav',
      percent: 0,
    });

    store.setFileProgress('slot1.sav', 145.6);
    expect(store.getSnapshot().fileStatus).toEqual({
      state: 'loading',
      fileName: 'slot1.sav',
      percent: 100,
    });

    store.setFileProgress('slot1.sav', 42.4);
    expect(store.getSnapshot().fileStatus).toEqual({
      state: 'loading',
      fileName: 'slot1.sav',
      percent: 42,
    });

    store.setFileProgress('slot1.sav', NaN);
    expect(store.getSnapshot().fileStatus).toEqual({
      state: 'loading',
      fileName: 'slot1.sav',
      percent: undefined,
    });
  });

  it('isolates sessions and resets searchQuery, isTranslating, isMutatingFile, modifiedFields, dirtyKeys, and pristine Maps on setFileLoading, setFileLoaded, and setFileIdle', () => {
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createMockSaveDto());
    const loadedPristineById = store.getSnapshot().pristineFieldsById;
    const loadedPristineByTab = store.getSnapshot().pristineFieldsByTab;

    store.setSearchQuery('Gold');
    store.setTranslating(true);
    store.setMutatingFile(true);
    store.updateField('variables:1', 999);
    store.setSaving();

    const listener = vi.fn();
    store.subscribe(listener);

    store.setFileLoading('slot2.sav');
    const loadingSnap = store.getSnapshot();
    expect(loadingSnap.fileStatus).toEqual({ state: 'loading', fileName: 'slot2.sav' });
    expect(loadingSnap.saveStatus).toEqual({ state: 'idle' });
    expect(loadingSnap.searchQuery).toBe('');
    expect(loadingSnap.isTranslating).toBe(false);
    expect(loadingSnap.isMutatingFile).toBe(false);
    expect(loadingSnap.modifiedFields).toEqual({});
    expect(loadingSnap.dirtyKeys.size).toBe(0);
    expect(loadingSnap.pristineFieldsById).not.toBe(loadedPristineById);
    expect(loadingSnap.pristineFieldsByTab).not.toBe(loadedPristineByTab);
    expect(loadingSnap.pristineFieldsById.size).toBe(0);
    expect(loadedPristineById.size).toBe(3);
    expect(listener).toHaveBeenCalledTimes(1);

    store.setSearchQuery('Alex');
    store.setTranslating(true);
    store.setMutatingFile(true);
    store.setFileLoaded(createMockSaveDto({ fileName: 'slot2.sav' }));
    const reloadedSnap = store.getSnapshot();
    expect(reloadedSnap.searchQuery).toBe('');
    expect(reloadedSnap.isTranslating).toBe(false);
    expect(reloadedSnap.isMutatingFile).toBe(false);
    expect(reloadedSnap.modifiedFields).toEqual({});
    expect(reloadedSnap.dirtyKeys.size).toBe(0);
    expect(reloadedSnap.saveStatus).toEqual({ state: 'idle' });

    const beforeIdleById = reloadedSnap.pristineFieldsById;
    store.setSearchQuery('Boss');
    store.setTranslating(true);
    store.setMutatingFile(true);
    store.updateField('variables:1', 777);
    store.setSaveError('disk full');

    store.setFileIdle();
    const idleSnap = store.getSnapshot();
    expect(idleSnap.fileStatus).toEqual({ state: 'idle' });
    expect(idleSnap.saveStatus).toEqual({ state: 'idle' });
    expect(idleSnap.searchQuery).toBe('');
    expect(idleSnap.isTranslating).toBe(false);
    expect(idleSnap.isMutatingFile).toBe(false);
    expect(idleSnap.modifiedFields).toEqual({});
    expect(idleSnap.dirtyKeys.size).toBe(0);
    expect(idleSnap.pristineFieldsById).not.toBe(beforeIdleById);
    expect(idleSnap.pristineFieldsById.size).toBe(0);
    expect(idleSnap.pristineFieldsByTab.size).toBe(0);
    expect(beforeIdleById.size).toBe(3);
  });

  it('commits baseline race-safely via setSaved, preserving in-flight edits and reversions and guarding against file switches', () => {
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createMockSaveDto({ fileName: 'slot1.sav' }));

    store.updateField('variables:1', 500);
    store.updateField('variables:2', 'Bob');
    store.setSaving();

    const inFlightUpdates = { ...store.getSnapshot().modifiedFields };

    store.updateField('variables:1', 800);
    store.updateField('variables:2', 'Alex');

    const beforeMismatch = store.getSnapshot();
    store.setSaved(inFlightUpdates, 'other_slot.sav');
    expect(store.getSnapshot()).toBe(beforeMismatch);

    store.setSaved(inFlightUpdates, 'slot1.sav');
    const afterCommit = store.getSnapshot();

    expect(afterCommit.pristineFieldsById.get('variables:1')?.value).toBe(500);
    expect(afterCommit.pristineFieldsById.get('variables:2')?.value).toBe('Bob');
    expect(afterCommit.pristineFieldsByTab.get('variables')?.[0]?.value).toBe(500);
    expect(afterCommit.pristineFieldsByTab.get('variables')?.[1]?.value).toBe('Bob');

    expect(afterCommit.modifiedFields['variables:1']).toBe(800);
    expect(afterCommit.dirtyKeys.has('variables:1')).toBe(true);

    expect(afterCommit.modifiedFields['variables:2']).toBe('Alex');
    expect(afterCommit.dirtyKeys.has('variables:2')).toBe(true);

    expect(afterCommit.saveStatus).toEqual({ state: 'idle' });

    const secondUpdates = { ...store.getSnapshot().modifiedFields };
    store.setSaved(secondUpdates, 'slot1.sav');
    const cleanSnap = store.getSnapshot();
    expect(cleanSnap.dirtyKeys.size).toBe(0);
    expect(cleanSnap.modifiedFields).toEqual({});
    expect(cleanSnap.saveStatus).toEqual({ state: 'saved' });

    store.updateField('switches:1', true);
    expect(store.getSnapshot().saveStatus).toEqual({ state: 'idle' });
  });

  it('guards setSaveError against cross-file contamination when fileName is provided', () => {
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createMockSaveDto({ fileName: 'slot1.sav' }));

    const snapBefore = store.getSnapshot();
    store.setSaveError('Stale write error', 'slot2.sav');
    expect(store.getSnapshot()).toBe(snapBefore);

    store.setSaveError('Active write error', 'slot1.sav');
    expect(store.getSnapshot().saveStatus).toEqual({
      state: 'error',
      errorMessage: 'Active write error',
    });
  });

  it('renames active file with trimming, NFC normalization, expectedCurrentName verification, and preserves dirty state', () => {
    const store = createSaveEditorStore('game-1');

    const idleSnap = store.getSnapshot();
    store.renameActiveFile('slot2.sav');
    expect(Object.is(store.getSnapshot(), idleSnap)).toBe(true);

    store.setFileLoading('slot1.sav');
    const loadingSnap = store.getSnapshot();
    store.renameActiveFile('slot2.sav');
    expect(Object.is(store.getSnapshot(), loadingSnap)).toBe(true);

    store.setFileError('slot1.sav', 'Read failed');
    const errorSnap = store.getSnapshot();
    store.renameActiveFile('slot2.sav');
    expect(Object.is(store.getSnapshot(), errorSnap)).toBe(true);

    store.setFileLoaded(createMockSaveDto({ fileName: 'slot1.sav' }));
    store.setSearchQuery('Gold');
    store.updateField('variables:1', 750);
    const loadedSnap = store.getSnapshot();

    store.renameActiveFile('   ');
    expect(store.getSnapshot()).toBe(loadedSnap);
    store.renameActiveFile('slot1.sav');
    expect(store.getSnapshot()).toBe(loadedSnap);
    store.renameActiveFile('slot2.sav', 'wrong_current.sav');
    expect(store.getSnapshot()).toBe(loadedSnap);

    store.renameActiveFile('  slot2_Cafe\u0301.sav  ', '  slot1.sav  ');
    const renamedSnap = store.getSnapshot();
    expect(renamedSnap).not.toBe(loadedSnap);
    if (renamedSnap.fileStatus.state === 'loaded') {
      expect(renamedSnap.fileStatus.dto.fileName).toBe('slot2_Caf\u00e9.sav');
    } else {
      expect.unreachable('Expected loaded state');
    }
    expect(renamedSnap.searchQuery).toBe('Gold');
    expect(renamedSnap.modifiedFields['variables:1']).toBe(750);
    expect(renamedSnap.dirtyKeys.has('variables:1')).toBe(true);
    expect(renamedSnap.pristineFieldsById).toBe(loadedSnap.pristineFieldsById);
    expect(renamedSnap.pristineFieldsByTab).toBe(loadedSnap.pristineFieldsByTab);

    // Explicit test from AC: following renameActiveFile('slot2.sav', 'slot1.sav'),
    // store.setSaved(committedUpdates, 'slot2.sav') commits successfully while
    // store.setSaved(committedUpdates, 'old_slot.sav') is rejected by the session mismatch guard
    const store2 = createSaveEditorStore('game-1');
    store2.setFileLoaded(createMockSaveDto({ fileName: 'slot1.sav' }));
    store2.updateField('variables:1', 900);
    store2.renameActiveFile('slot2.sav', 'slot1.sav');

    const committedUpdates = { ...store2.getSnapshot().modifiedFields };
    store2.setSaved(committedUpdates, 'old_slot.sav');
    expect(store2.getSnapshot().dirtyKeys.has('variables:1')).toBe(true);
    expect(store2.getSnapshot().saveStatus).toEqual({ state: 'idle' });

    store2.setSaved(committedUpdates, 'slot2.sav');
    expect(store2.getSnapshot().dirtyKeys.size).toBe(0);
    expect(store2.getSnapshot().saveStatus).toEqual({ state: 'saved' });
    expect(store2.getSnapshot().pristineFieldsById.get('variables:1')?.value).toBe(900);
  });

  it('merges translations additively in setTranslations and hydrateTranslations, normalizing to NFC and stripping prototype pollution keys', () => {
    const store = createSaveEditorStore('game-1');

    const maliciousPayload = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"constructor":"bad","prototype":"bad","Cafe\\u0301":"Coffee\\u0301"}'
    );
    store.hydrateTranslations(maliciousPayload);

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(store.getSnapshot().translations).toEqual({
      'Caf\u00e9': 'Coffe\u00e9',
    });

    const secondPayload = JSON.parse(
      '{"__proto__":{"polluted":"yes2"},"Gold":"Or"}'
    );
    store.setTranslations(secondPayload);

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(store.getSnapshot().translations).toEqual({
      'Caf\u00e9': 'Coffe\u00e9',
      Gold: 'Or',
    });
  });
});

describe('SaveEditorStoreProvider & Granular Selectors', () => {
  it('throws invariant error when useSaveEditorStore, useSaveEditorSelector, or useSaveEditorDispatch is called outside SaveEditorStoreProvider', () => {
    expect(() => renderHook(() => useSaveEditorStore())).toThrow(
      'useSaveEditorStore must be used within SaveEditorStoreProvider'
    );
    expect(() => renderHook(() => useSaveEditorSelector((s) => s.gameKey))).toThrow(
      'useSaveEditorSelector must be used within a SaveEditorStoreProvider'
    );
    expect(() => renderHook(() => useSaveEditorDispatch())).toThrow(
      'useSaveEditorDispatch must be used within SaveEditorStoreProvider'
    );
  });

  it('provides injected store, gameKey, electronAPI seam, and referentially stable dispatchers', () => {
    const store = createSaveEditorStore('custom-game-key');
    const mockApi = { listSaveFiles: vi.fn() } as unknown as ElectronAPI;

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <SaveEditorStoreProvider store={store} electronAPI={mockApi}>
        {children}
      </SaveEditorStoreProvider>
    );

    const { result, rerender } = renderHook(
      () => ({
        store: useSaveEditorStore(),
        gameKey: useSaveGameKey(),
        api: useSaveElectronAPI(),
        dispatch: useSaveEditorDispatch(),
        fileStatus: useSaveFileStatus(),
        opStatus: useSaveOperationStatus(),
        activeTabId: useActiveSaveTabId(),
        searchQuery: useSaveSearchQuery(),
        translations: useSaveTranslations(),
        isTranslating: useIsTranslating(),
        isMutatingFile: useIsMutatingFile(),
        modifiedFields: useSaveModifiedFields(),
        dirtyKeys: useSaveDirtyKeys(),
        dirtyState: useSaveDirtyState(),
      }),
      { wrapper }
    );

    expect(result.current.store).toBe(store);
    expect(result.current.gameKey).toBe('custom-game-key');
    expect(result.current.api).toBe(mockApi);
    expect(result.current.fileStatus).toEqual({ state: 'idle' });
    expect(result.current.opStatus).toEqual({ state: 'idle' });
    expect(result.current.dirtyState).toEqual({ dirtyCount: 0, isDirty: false });

    const initialDispatch = result.current.dispatch;
    const initialDirtyState = result.current.dirtyState;

    act(() => {
      result.current.dispatch.setMutatingFile(true);
    });
    rerender();

    expect(result.current.isMutatingFile).toBe(true);
    expect(result.current.dispatch).toBe(initialDispatch);
    expect(result.current.dirtyState).toBe(initialDirtyState);

    // Forward setSaveError with fileName through provider dispatchers
    act(() => {
      result.current.dispatch.setFileLoaded(createMockSaveDto({ fileName: 'slot1.sav' }));
      result.current.dispatch.setSaveError('Mismatched error', 'slot2.sav');
    });
    expect(result.current.opStatus).toEqual({ state: 'idle' });

    act(() => {
      result.current.dispatch.setSaveError('Matched error', 'slot1.sav');
    });
    expect(result.current.opStatus).toEqual({
      state: 'error',
      errorMessage: 'Matched error',
    });
  });

  it('returns referentially stable EMPTY_PRISTINE_FIELDS from useActiveTabPristineFields when not loaded and O(1) tab-bucketed pristine fields when loaded', () => {
    const store = createSaveEditorStore('game-1');
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <SaveEditorStoreProvider store={store}>{children}</SaveEditorStoreProvider>
    );

    const { result } = renderHook(() => useActiveTabPristineFields(), { wrapper });
    const emptyRef1 = result.current;
    expect(emptyRef1).toEqual([]);

    act(() => {
      store.setFileLoading('slot1.sav');
    });
    expect(result.current).toBe(emptyRef1);

    const dto = createMockSaveDto();
    act(() => {
      store.setFileLoaded(dto);
    });
    const snap = store.getSnapshot();
    expect(snap.activeTabId).toBe('all');
    expect(result.current).toHaveLength(3);
    expect(snap.fileStatus.state === 'loaded' ? result.current === snap.fileStatus.dto.fields : false).toBe(true);

    act(() => {
      store.setActiveTab('variables');
    });
    expect(result.current).toHaveLength(2);
    expect(result.current[0].id).toBe('variables:1');
    expect(result.current[1].id).toBe('variables:2');
    expect(result.current).toBe(store.getSnapshot().pristineFieldsByTab.get('variables'));

    act(() => {
      store.setActiveTab('switches');
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0].id).toBe('switches:1');
  });

  it('useActiveTabFields returns unmodified SaveFieldDto items decoupled from modifiedFields and filters with NFC normalization and Object.hasOwn getTranslation', () => {
    // Verify getTranslation rejects Object.prototype properties
    expect(getTranslation({}, 'toString')).toBeUndefined();
    expect(getTranslation({}, 'constructor')).toBeUndefined();
    expect(getTranslation({}, 'valueOf')).toBeUndefined();
    expect(getTranslation({ Gold: 'Or' }, 'Gold')).toBe('Or');

    const store = createSaveEditorStore('game-1');
    const dto = createMockSaveDto({
      fields: [
        {
          id: 'variables:1',
          tabId: 'variables',
          key: '1',
          label: 'Cafe\u0301', // NFD at ingress -> normalized to NFC 'Café'
          value: 100,
          type: 'number',
        },
        {
          id: 'variables:2',
          tabId: 'variables',
          key: '2',
          label: 'toString', // Prototype collision candidate
          value: 'HeroVal',
          type: 'string',
        },
      ],
    });
    store.setFileLoaded(dto);

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <SaveEditorStoreProvider store={store}>{children}</SaveEditorStoreProvider>
    );

    const { result } = renderHook(() => useActiveTabFields(), { wrapper });
    const initialTabFields = result.current;
    expect(initialTabFields).toHaveLength(2);
    // Returns unmodified SaveFieldDto references without allocating derived object literals
    expect(initialTabFields[0]).toBe(store.getSnapshot().pristineFieldsById.get('variables:1'));

    // Keystrokes in updateField must NOT re-run filtering or allocate a new array
    act(() => {
      store.updateField('variables:1', 999);
    });
    expect(result.current).toBe(initialTabFields);

    // Search by NFD query matches NFC normalized field label
    act(() => {
      store.setSearchQuery('cafe\u0301');
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0]).toBe(store.getSnapshot().pristineFieldsById.get('variables:1'));

    // Additive translation lookup with NFD key matches when searching translated label
    act(() => {
      store.setTranslations({ 'Cafe\u0301': 'Kaffeehaus' });
      store.setSearchQuery('kaffee');
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0].id).toBe('variables:1');

    // Search by scalar value
    act(() => {
      store.setSearchQuery('heroval');
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0].id).toBe('variables:2');
  });

  it('registers beforeunload listener on window that prevents unload only when dirtyKeys.size > 0 and cleans up on unmount', () => {
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createMockSaveDto());

    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <SaveEditorStoreProvider store={store}>{children}</SaveEditorStoreProvider>
    );

    const { unmount } = renderHook(() => useSaveEditorStore(), { wrapper });
    expect(addSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));

    // When clean, beforeunload does not preventDefault
    const cleanEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    const cleanPreventSpy = vi.spyOn(cleanEvent, 'preventDefault');
    window.dispatchEvent(cleanEvent);
    expect(cleanPreventSpy).not.toHaveBeenCalled();

    // When dirty, beforeunload calls preventDefault and sets returnValue = ''
    act(() => {
      store.updateField('variables:1', 777);
    });
    const dirtyEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    const dirtyPreventSpy = vi.spyOn(dirtyEvent, 'preventDefault');
    window.dispatchEvent(dirtyEvent);
    expect(dirtyPreventSpy).toHaveBeenCalledTimes(1);

    unmount();
    expect(removeSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('persists pinnedIds via storage adapter, manages switchFilter & section collapse, and leaves Pinned tab when empty', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: vi.fn((k: string) => map.get(k) ?? null),
      setItem: vi.fn((k: string, v: string) => {
        map.set(k, v);
      }),
      removeItem: vi.fn((k: string) => {
        map.delete(k);
      }),
    };

    const store = createSaveEditorStore('game-pin-test', storage);
    store.setFileLoaded(createMockSaveDto());

    store.togglePin('variables:1');
    expect(store.getSnapshot().pinnedIds.has('variables:1')).toBe(true);
    expect(map.get('yumeshelf_pinned_game-pin-test')).toBe('["variables:1"]');

    // Fresh store hydrates saved pins
    const rehydrated = createSaveEditorStore('game-pin-test', storage);
    expect(rehydrated.getSnapshot().pinnedIds.has('variables:1')).toBe(true);

    store.setActiveTab('pinned');
    expect(store.getSnapshot().activeTabId).toBe('pinned');

    // Removing the last pin on Pinned tab transitions cleanly back to All
    store.togglePin('variables:1');
    expect(store.getSnapshot().pinnedIds.size).toBe(0);
    expect(store.getSnapshot().activeTabId).toBe('all');

    // Switch filter auto-resets when navigating away from switches tab
    store.setActiveTab('switches');
    store.setFilter({ switchFilter: 'true' });
    expect(store.getSnapshot().filters.switchFilter).toBe('true');
    store.setActiveTab('variables');
    expect(store.getSnapshot().filters.switchFilter).toBe('all');

    // Section collapse/expand helpers
    store.collapseAllSections(['variables', 'switches']);
    expect(store.getSnapshot().collapsedSections.has('variables')).toBe(true);
    expect(store.getSnapshot().collapsedSections.has('switches')).toBe(true);
    store.toggleSection('variables');
    expect(store.getSnapshot().collapsedSections.has('variables')).toBe(false);
    store.expandAllSections();
    expect(store.getSnapshot().collapsedSections.size).toBe(0);
  });

  it('logs sanitized diagnostic warning and invokes isolated onStorageError when writePinnedIds fails, without recreating provider store', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const storageError = new Error('QuotaExceededError at C:\\Users\\Alice\\AppData\\Local\\Temp\\pins.json');
      const throwingStorage = {
        getItem: vi.fn(() => null),
        setItem: vi.fn(() => {
          throw storageError;
        }),
        removeItem: vi.fn(),
      };
      const onStorageError = vi.fn();

      const store = createSaveEditorStore(
        'C:\\Users\\Alice\\Games\\MyGame',
        throwingStorage,
        { onStorageError }
      );
      store.setFileLoaded(createMockSaveDto());

      const listener = vi.fn();
      store.subscribe(listener);

      store.togglePin('variables:1');

      // (a) pinnedIds preserves the pin in memory
      expect(store.getSnapshot().pinnedIds.has('variables:1')).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);

      // (b) console.warn logs sanitized diagnostic without leaking username
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toBe(
        '[SaveEditorStore] Failed to persist pinned field IDs:'
      );
      const serialized = JSON.stringify(warnSpy.mock.calls[0][1]);
      expect(serialized).toContain('<USER_DIR>');
      expect(serialized).not.toContain('Alice');

      // (c) onStorageError is invoked with the raw error
      expect(onStorageError).toHaveBeenCalledTimes(1);
      expect(onStorageError).toHaveBeenCalledWith(storageError);

      // (d) throwing onStorageError does not abort togglePin or invalidateSnapshot
      const throwingObserver = vi.fn(() => {
        throw new Error('observer crash');
      });
      const isolatedStore = createSaveEditorStore(
        'game-isolated',
        throwingStorage,
        { onStorageError: throwingObserver }
      );
      const isolatedListener = vi.fn();
      isolatedStore.subscribe(isolatedListener);

      expect(() => isolatedStore.togglePin('variables:2')).not.toThrow();
      expect(isolatedStore.getSnapshot().pinnedIds.has('variables:2')).toBe(true);
      expect(isolatedListener).toHaveBeenCalledTimes(1);
      expect(throwingObserver).toHaveBeenCalledTimes(1);

      // (e) changing onStorageError prop identity on SaveEditorStoreProvider does not recreate store
      const firstHandler = vi.fn();
      const secondHandler = vi.fn();
      let currentHandler = firstHandler;

      const { result, rerender } = renderHook(() => useSaveEditorStore(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <SaveEditorStoreProvider
            gameKey="provider-stability"
            storage={throwingStorage}
            onStorageError={currentHandler}
          >
            {children}
          </SaveEditorStoreProvider>
        ),
      });

      const initialStore = result.current;
      currentHandler = secondHandler;
      rerender();
      expect(result.current).toBe(initialStore);

      act(() => {
        result.current.togglePin('variables:1');
      });
      expect(firstHandler).not.toHaveBeenCalled();
      expect(secondHandler).toHaveBeenCalledTimes(1);
      expect(secondHandler).toHaveBeenCalledWith(storageError);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('stores and clears structured errorCode and errorMeta via direct store.setFileError and SaveEditorStoreProvider dispatch', () => {
    const store = createSaveEditorStore('game-1');
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <SaveEditorStoreProvider store={store}>{children}</SaveEditorStoreProvider>
    );
    const { result } = renderHook(() => useSaveEditorDispatch(), { wrapper });

    act(() => {
      store.setFileError('slot1.es3', 'Too large', {
        code: 'SAVE_TOO_LARGE',
        meta: { actualBytes: 78_000_000, limitBytes: 67_108_864 },
      });
    });
    expect(store.getSnapshot().fileStatus).toEqual({
      state: 'error',
      fileName: 'slot1.es3',
      errorMessage: 'Too large',
      errorCode: 'SAVE_TOO_LARGE',
      errorMeta: { actualBytes: 78_000_000, limitBytes: 67_108_864 },
    });

    act(() => {
      result.current.setFileError('slot2.es3', 'Password required', {
        code: 'ES3_KEY_REQUIRED',
      });
    });
    expect(store.getSnapshot().fileStatus).toEqual({
      state: 'error',
      fileName: 'slot2.es3',
      errorMessage: 'Password required',
      errorCode: 'ES3_KEY_REQUIRED',
    });

    act(() => {
      result.current.setFileError('slot3.es3', 'Generic failure');
    });
    expect(store.getSnapshot().fileStatus).toEqual({
      state: 'error',
      fileName: 'slot3.es3',
      errorMessage: 'Generic failure',
    });
  });

  it('preserves dirtyKeys/modifiedFields structural sharing across non-edit transitions and no-ops, and keeps prior snapshots immutable across all 7 mutation sites', () => {
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createMockSaveDto());
    const cleanSnap = store.getSnapshot();

    // Non-edit transitions preserve dirtyKeys & modifiedFields references
    store.setSearchQuery('gold');
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanSnap.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanSnap.modifiedFields)).toBe(true);

    store.setActiveTab('variables');
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanSnap.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanSnap.modifiedFields)).toBe(true);

    store.setFilter({ showEmpty: true });
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanSnap.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanSnap.modifiedFields)).toBe(true);

    store.toggleSection('variables');
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanSnap.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanSnap.modifiedFields)).toBe(true);

    store.setTranslations({ Gold: 'Or' });
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanSnap.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanSnap.modifiedFields)).toBe(true);

    store.setFileProgress('slot1.sav', 50);
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanSnap.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanSnap.modifiedFields)).toBe(true);

    // Reload clean state & verify no-op writes return early with same snapshot
    store.setFileLoaded(createMockSaveDto());
    const cleanLoaded = store.getSnapshot();
    expect(Object.is(cleanLoaded.dirtyKeys, cleanSnap.dirtyKeys)).toBe(true);
    expect(Object.is(cleanLoaded.modifiedFields, cleanSnap.modifiedFields)).toBe(true);

    store.updateField('variables:1', 100); // clean field set to pristine value
    expect(Object.is(store.getSnapshot(), cleanLoaded)).toBe(true);

    store.resetField('variables:1'); // clean field reset
    expect(Object.is(store.getSnapshot(), cleanLoaded)).toBe(true);

    store.clearDirty(); // clean clearDirty
    expect(Object.is(store.getSnapshot(), cleanLoaded)).toBe(true);

    // Clean-to-clean resets reuse empty references
    store.setFileLoading('slot2.sav');
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanLoaded.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanLoaded.modifiedFields)).toBe(true);

    store.setFileIdle();
    expect(Object.is(store.getSnapshot().dirtyKeys, cleanLoaded.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, cleanLoaded.modifiedFields)).toBe(true);

    // 1. updateField: add -> same-dirty no-op -> different-dirty (dirtyKeys reused, modifiedFields cloned) -> revert
    store.setFileLoaded(createMockSaveDto());
    const beforeAdd = store.getSnapshot();
    store.updateField('variables:1', 250);
    const afterAdd = store.getSnapshot();
    expect(beforeAdd.dirtyKeys.size).toBe(0);
    expect(beforeAdd.dirtyKeys.has('variables:1')).toBe(false);
    expect(beforeAdd.modifiedFields['variables:1']).toBeUndefined();
    expect(afterAdd.dirtyKeys.has('variables:1')).toBe(true);
    expect(afterAdd.modifiedFields['variables:1']).toBe(250);

    // Same dirty value write is a no-op
    store.updateField('variables:1', 250);
    expect(Object.is(store.getSnapshot(), afterAdd)).toBe(true);

    // Different non-pristine value reuses dirtyKeys, clones modifiedFields
    store.updateField('variables:1', 350);
    const afterSecondEdit = store.getSnapshot();
    expect(Object.is(afterSecondEdit.dirtyKeys, afterAdd.dirtyKeys)).toBe(true);
    expect(afterSecondEdit.modifiedFields).not.toBe(afterAdd.modifiedFields);
    expect(afterAdd.modifiedFields['variables:1']).toBe(250);
    expect(afterSecondEdit.modifiedFields['variables:1']).toBe(350);

    // Revert to pristine clones both and preserves prior snapshot
    store.updateField('variables:1', 100);
    const afterRevert = store.getSnapshot();
    expect(afterSecondEdit.dirtyKeys.has('variables:1')).toBe(true);
    expect(afterSecondEdit.modifiedFields['variables:1']).toBe(350);
    expect(afterRevert.dirtyKeys.size).toBe(0);
    expect(afterRevert.modifiedFields['variables:1']).toBeUndefined();

    // 2. resetField: preserves prior snapshot
    store.updateField('variables:1', 400);
    const beforeReset = store.getSnapshot();
    store.resetField('variables:1');
    expect(beforeReset.dirtyKeys.has('variables:1')).toBe(true);
    expect(beforeReset.modifiedFields['variables:1']).toBe(400);
    expect(store.getSnapshot().dirtyKeys.size).toBe(0);

    // 3. clearDirty: preserves prior snapshot
    store.updateField('variables:1', 450);
    const beforeClear = store.getSnapshot();
    store.clearDirty();
    expect(beforeClear.dirtyKeys.has('variables:1')).toBe(true);
    expect(beforeClear.modifiedFields['variables:1']).toBe(450);
    expect(store.getSnapshot().dirtyKeys.size).toBe(0);

    // 4. setSaved: zero-change commit reuses refs; mutating commit preserves prior snapshot
    const beforeNoopSave = store.getSnapshot();
    store.setSaved({}, 'slot1.sav');
    expect(Object.is(store.getSnapshot().dirtyKeys, beforeNoopSave.dirtyKeys)).toBe(true);
    expect(Object.is(store.getSnapshot().modifiedFields, beforeNoopSave.modifiedFields)).toBe(true);

    store.updateField('variables:1', 500);
    const beforeCommitSave = store.getSnapshot();
    store.setSaved({ 'variables:1': 500 }, 'slot1.sav');
    expect(beforeCommitSave.dirtyKeys.has('variables:1')).toBe(true);
    expect(beforeCommitSave.modifiedFields['variables:1']).toBe(500);
    expect(store.getSnapshot().dirtyKeys.size).toBe(0);

    // 5. setFileLoading while dirty: preserves prior snapshot
    store.updateField('variables:1', 600);
    const beforeLoading = store.getSnapshot();
    store.setFileLoading('slot2.sav');
    expect(beforeLoading.dirtyKeys.has('variables:1')).toBe(true);
    expect(beforeLoading.modifiedFields['variables:1']).toBe(600);
    expect(store.getSnapshot().dirtyKeys.size).toBe(0);

    // 6. setFileLoaded while dirty: preserves prior snapshot
    store.setFileLoaded(createMockSaveDto());
    store.updateField('variables:1', 700);
    const beforeLoaded = store.getSnapshot();
    store.setFileLoaded(createMockSaveDto());
    expect(beforeLoaded.dirtyKeys.has('variables:1')).toBe(true);
    expect(beforeLoaded.modifiedFields['variables:1']).toBe(700);
    expect(store.getSnapshot().dirtyKeys.size).toBe(0);

    // 7. setFileIdle while dirty: preserves prior snapshot
    store.updateField('variables:1', 800);
    const beforeIdle = store.getSnapshot();
    store.setFileIdle();
    expect(beforeIdle.dirtyKeys.has('variables:1')).toBe(true);
    expect(beforeIdle.modifiedFields['variables:1']).toBe(800);
    expect(store.getSnapshot().dirtyKeys.size).toBe(0);
  });

  it('resets activeTabId to tabs[0].id on lazy saves, handles togglePin fallback, preserves allowLargeSaves, and clears tabLoadStates on eager switch', () => {
    const store = createSaveEditorStore('game-lazy');
    // Start on eager save with activeTabId === 'all'
    store.setFileLoaded(createMockSaveDto({ fileName: 'eager.json' }));
    expect(store.getSnapshot().activeTabId).toBe('all');

    // Switch directly to a lazy save with allowLargeSaves: true
    const lazyDto = createMockSaveDto({
      fileName: 'multi-slot.json',
      strategy: 'json',
      lazyTabs: true,
      tabs: [
        { id: 'slot_save_0', label: 'Save 1', count: 1, loaded: true },
        { id: 'slot_save_1', label: 'Save 2', count: undefined, loaded: false },
      ],
      fields: [
        {
          id: 'slot_save_0:gold',
          tabId: 'slot_save_0',
          key: 'gold',
          label: 'Gold',
          value: 100,
          type: 'number',
        },
      ],
    });
    store.setFileLoaded(lazyDto, { allowLargeSaves: true });
    const lazySnap = store.getSnapshot();
    expect(lazySnap.activeTabId).toBe('slot_save_0');
    expect(lazySnap.tabLoadStates.get('slot_save_0')).toEqual({ status: 'loaded' });
    expect(lazySnap.tabLoadStates.get('slot_save_1')).toEqual({ status: 'idle' });
    expect(lazySnap.bulkLoadState).toEqual({ status: 'idle' });
    expect(lazySnap.fileStatus.state === 'loaded' ? lazySnap.fileStatus.allowLargeSaves : false).toBe(true);

    // togglePin fallback on lazy save returns to tabs[0].id instead of 'all'
    store.togglePin('slot_save_0:gold');
    store.setActiveTab('pinned');
    store.togglePin('slot_save_0:gold');
    expect(store.getSnapshot().activeTabId).toBe('slot_save_0');

    // renameActiveFile preserves allowLargeSaves: true
    store.renameActiveFile('renamed-multi.json', 'multi-slot.json');
    const renamedFs = store.getSnapshot().fileStatus;
    expect(renamedFs.state === 'loaded' ? renamedFs.allowLargeSaves : false).toBe(true);

    // setTabLoaded preserves allowLargeSaves: true
    store.setTabLoaded('slot_save_1', [], 'renamed-multi.json');
    const loadedTabFs = store.getSnapshot().fileStatus;
    expect(loadedTabFs.state === 'loaded' ? loadedTabFs.allowLargeSaves : false).toBe(true);

    // setSaved preserves allowLargeSaves: true
    store.updateField('slot_save_0:gold', 250);
    store.setSaved({ 'slot_save_0:gold': 250 }, 'renamed-multi.json');
    const savedFs = store.getSnapshot().fileStatus;
    expect(savedFs.state === 'loaded' ? savedFs.allowLargeSaves : false).toBe(true);

    // Direct lazy-to-eager switch clears tabLoadStates
    store.setFileLoaded(createMockSaveDto({ fileName: 'eager2.json' }));
    expect(store.getSnapshot().tabLoadStates.size).toBe(0);
    expect(store.getSnapshot().bulkLoadState).toEqual({ status: 'idle' });
  });

  it('implements immutable setTabLoaded with NFC normalization, deduplication on reload, empty tab count 0, stale guards, and cross-tab dirty preservation', () => {
    const store = createSaveEditorStore('game-tabs');

    // Non-loaded state ignores tab updates without invalidating snapshot
    const idleSnap = store.getSnapshot();
    store.setTabLoading('tabA', 'lazy.json');
    store.setTabLoaded('tabA', [], 'lazy.json');
    store.setTabError('tabA', 'boom', 'lazy.json');
    expect(store.getSnapshot()).toBe(idleSnap);

    store.setFileLoaded(
      createMockSaveDto({
        fileName: 'lazy.json',
        lazyTabs: true,
        tabs: [
          { id: 'tabA', label: 'Tab A', count: 1, loaded: true },
          { id: 'tabB', label: 'Tab B', count: undefined, loaded: false },
          { id: 'tabEmpty', label: 'Tab Empty', count: undefined, loaded: false },
        ],
        fields: [
          { id: 'tabA:1', tabId: 'tabA', key: '1', label: 'Gold', value: 10, type: 'number' },
        ],
      })
    );

    // Stale fileName guard preserves exact snapshot identity
    const loadedSnap = store.getSnapshot();
    store.setTabLoading('tabB', 'other.json');
    store.setTabLoaded('tabB', [], 'other.json');
    store.setTabError('tabB', 'err', 'other.json');
    expect(store.getSnapshot()).toBe(loadedSnap);

    // Edit tabA so it is dirty
    store.updateField('tabA:1', 999);
    const dirtyBeforeLoadB = store.getSnapshot();
    expect(dirtyBeforeLoadB.dirtyKeys.has('tabA:1')).toBe(true);

    // Initial load of tabB normalizes NFD labels and clones Maps without clearing tabA dirty state
    store.setTabLoading('tabB', 'lazy.json');
    const loadingBSnap = store.getSnapshot();
    expect(loadingBSnap.tabLoadStates.get('tabB')).toEqual({ status: 'loading' });

    store.setTabLoaded(
      'tabB',
      [
        { id: 'tabB:1', tabId: 'tabB', key: '1', label: 'Cafe\u0301', value: 1, type: 'number' },
        { id: 'tabB:2', tabId: 'tabB', key: '2', label: 'OldItem', value: 2, type: 'number' },
      ],
      'lazy.json'
    );
    const loadedBSnap = store.getSnapshot();
    expect(loadedBSnap.pristineFieldsById).not.toBe(loadingBSnap.pristineFieldsById);
    expect(loadedBSnap.pristineFieldsByTab).not.toBe(loadingBSnap.pristineFieldsByTab);
    expect(loadedBSnap.tabLoadStates).not.toBe(loadingBSnap.tabLoadStates);
    expect(loadedBSnap.pristineFieldsById.get('tabB:1')?.label).toBe('Caf\u00e9');
    expect(loadedBSnap.tabLoadStates.get('tabB')).toEqual({ status: 'loaded' });
    expect(loadedBSnap.dirtyKeys.has('tabA:1')).toBe(true);
    expect(loadedBSnap.modifiedFields['tabA:1']).toBe(999);
    if (loadedBSnap.fileStatus.state === 'loaded') {
      expect(loadedBSnap.fileStatus.dto.tabs.find((t) => t.id === 'tabB')).toEqual({
        id: 'tabB',
        label: 'Tab B',
        count: 2,
        loaded: true,
      });
      expect(loadedBSnap.fileStatus.dto.fields).toHaveLength(3);
    } else {
      expect.unreachable('Expected loaded state');
    }

    // Retry/refresh tabB replaces prior entries with zero duplicates and drops absent field IDs
    store.setTabLoaded(
      'tabB',
      [{ id: 'tabB:1', tabId: 'tabB', key: '1', label: 'Cafe\u0301', value: 5, type: 'number' }],
      'lazy.json'
    );
    const refreshedBSnap = store.getSnapshot();
    expect(refreshedBSnap.pristineFieldsById.has('tabB:2')).toBe(false);
    expect(refreshedBSnap.pristineFieldsById.get('tabB:1')?.value).toBe(5);
    expect(refreshedBSnap.pristineFieldsByTab.get('tabB')).toHaveLength(1);
    if (refreshedBSnap.fileStatus.state === 'loaded') {
      expect(refreshedBSnap.fileStatus.dto.tabs.find((t) => t.id === 'tabB')?.count).toBe(1);
      expect(refreshedBSnap.fileStatus.dto.fields.map((f) => f.id)).toEqual(['tabA:1', 'tabB:1']);
    }

    // Empty loaded tab records exact count: 0
    store.setTabLoaded('tabEmpty', [], 'lazy.json');
    const emptySnap = store.getSnapshot();
    expect(emptySnap.tabLoadStates.get('tabEmpty')).toEqual({ status: 'loaded' });
    if (emptySnap.fileStatus.state === 'loaded') {
      expect(emptySnap.fileStatus.dto.tabs.find((t) => t.id === 'tabEmpty')).toEqual({
        id: 'tabEmpty',
        label: 'Tab Empty',
        count: 0,
        loaded: true,
      });
    }

    // setSaved updates only loaded pristine rows and keeps unloaded tabs idle
    store.setFileLoaded(
      createMockSaveDto({
        fileName: 'lazy2.json',
        lazyTabs: true,
        tabs: [
          { id: 'tabA', label: 'Tab A', count: 1, loaded: true },
          { id: 'tabB', label: 'Tab B', count: undefined, loaded: false },
        ],
        fields: [{ id: 'tabA:1', tabId: 'tabA', key: '1', label: 'Gold', value: 10, type: 'number' }],
      })
    );
    store.updateField('tabA:1', 50);
    store.setSaved({ 'tabA:1': 50 }, 'lazy2.json');
    expect(store.getSnapshot().tabLoadStates.get('tabB')).toEqual({ status: 'idle' });
    expect(store.getSnapshot().pristineFieldsById.get('tabA:1')?.value).toBe(50);
  });

  it('isolates useSaveTabLoadState per tab and resets useSaveBulkLoadState/tabLoadStates on file lifecycle resets', () => {
    const store = createSaveEditorStore('game-selector-iso');
    store.setFileLoaded(
      createMockSaveDto({
        fileName: 'lazy.json',
        lazyTabs: true,
        tabs: [
          { id: 'A', label: 'A', count: undefined, loaded: false },
          { id: 'B', label: 'B', count: undefined, loaded: false },
        ],
        fields: [],
      })
    );

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <SaveEditorStoreProvider store={store}>{children}</SaveEditorStoreProvider>
    );

    const { result } = renderHook(
      () => ({
        dispatch: useSaveEditorDispatch(),
        tabA: useSaveTabLoadState('A'),
        tabB: useSaveTabLoadState('B'),
        bulk: useSaveBulkLoadState(),
      }),
      { wrapper }
    );

    expect(result.current.tabA).toBe(IDLE_TAB_LOAD_STATE);
    const initialA = result.current.tabA;

    act(() => {
      result.current.dispatch.setTabLoading('B', 'lazy.json');
    });
    expect(result.current.tabB).toEqual({ status: 'loading' });
    expect(result.current.tabA).toBe(initialA);

    act(() => {
      result.current.dispatch.setTabError('B', 'failed', 'lazy.json');
    });
    expect(result.current.tabB).toEqual({ status: 'error', errorMessage: 'failed' });
    expect(result.current.tabA).toBe(initialA);

    act(() => {
      result.current.dispatch.setTabLoaded('B', [], 'lazy.json');
    });
    expect(result.current.tabB).toEqual({ status: 'loaded' });
    expect(result.current.tabA).toBe(initialA);

    act(() => {
      result.current.dispatch.setBulkLoadState({ status: 'loading', loadedCount: 1, totalCount: 2 });
    });
    expect(result.current.bulk).toEqual({ status: 'loading', loadedCount: 1, totalCount: 2 });

    act(() => {
      result.current.dispatch.setFileLoading('other.json');
    });
    expect(result.current.bulk).toEqual({ status: 'idle' });
    expect(store.getSnapshot().tabLoadStates.size).toBe(0);

    act(() => {
      result.current.dispatch.setBulkLoadState({ status: 'error', loadedCount: 0, totalCount: 2, errorMessage: 'x' });
      result.current.dispatch.setFileError('other.json', 'fail');
    });
    expect(result.current.bulk).toEqual({ status: 'idle' });
    expect(store.getSnapshot().tabLoadStates.size).toBe(0);

    act(() => {
      result.current.dispatch.setBulkLoadState({ status: 'loading', loadedCount: 1, totalCount: 2 });
      result.current.dispatch.setFileIdle();
    });
    expect(result.current.bulk).toEqual({ status: 'idle' });
    expect(store.getSnapshot().tabLoadStates.size).toBe(0);
  });
});
