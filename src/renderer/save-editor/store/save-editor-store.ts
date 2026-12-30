import React, { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { useSyncExternalStoreWithSelector } from 'use-sync-external-store/with-selector';
import type {
  NormalizedSaveDto,
  SaveFieldDto,
  SaveFieldScalar,
  SaveUpdatesPayload,
} from '@yumeshelf/engine/types';
import type { IpcErrorCode, IpcErrorMeta } from '../../../shared/ipc-error';
import type { ElectronAPI } from '../../../shared/types/ipc';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { UiStorageAdapter } from '../../state/ui-runtime-state';
import {
  DEFAULT_SAVE_EDITOR_FILTERS,
  findUnloadedTabsForPinnedIds,
  matchesSaveFieldFilter,
  type SaveEditorFilterState,
} from '../domain/save-view-model';

export type SaveFileStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'loading'; readonly fileName: string; readonly percent?: number }
  | { readonly state: 'loaded'; readonly dto: NormalizedSaveDto; readonly allowLargeSaves?: boolean }
  | {
      readonly state: 'error';
      readonly fileName: string;
      readonly errorMessage: string;
      readonly errorCode?: IpcErrorCode;
      readonly errorMeta?: IpcErrorMeta;
    };

export interface SetFileErrorOptions {
  readonly code?: IpcErrorCode;
  readonly meta?: IpcErrorMeta;
}

export type SaveOperationStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'saving' }
  | { readonly state: 'saved' }
  | { readonly state: 'error'; readonly errorMessage: string };

export type SaveTabLoadState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'loaded' }
  | { readonly status: 'error'; readonly errorMessage: string };

export type SaveBulkLoadState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly loadedCount: number; readonly totalCount: number }
  | { readonly status: 'error'; readonly loadedCount: number; readonly totalCount: number; readonly errorMessage: string };

export const IDLE_TAB_LOAD_STATE: SaveTabLoadState = { status: 'idle' };
const LOADING_TAB_LOAD_STATE: SaveTabLoadState = { status: 'loading' };
const LOADED_TAB_LOAD_STATE: SaveTabLoadState = { status: 'loaded' };
const IDLE_BULK_LOAD_STATE: SaveBulkLoadState = { status: 'idle' };

export interface SaveEditorStoreState {
  readonly gameKey: string;
  fileStatus: SaveFileStatus;
  saveStatus: SaveOperationStatus;
  activeTabId: string;
  searchQuery: string;
  filters: SaveEditorFilterState;
  pinnedIds: Set<string>;
  collapsedSections: Set<string>;
  translations: Record<string, string>;
  isTranslating: boolean;
  isMutatingFile: boolean;
  modifiedFields: SaveUpdatesPayload;
  dirtyKeys: Set<string>;
  pristineFieldsByTab: Map<string, SaveFieldDto[]>;
  pristineFieldsById: Map<string, SaveFieldDto>;
  tabLoadStates: Map<string, SaveTabLoadState>;
  bulkLoadState: SaveBulkLoadState;
}

export interface SaveEditorStoreSnapshot {
  readonly gameKey: string;
  readonly fileStatus: SaveFileStatus;
  readonly saveStatus: SaveOperationStatus;
  readonly activeTabId: string;
  readonly searchQuery: string;
  readonly filters: SaveEditorFilterState;
  readonly pinnedIds: ReadonlySet<string>;
  readonly collapsedSections: ReadonlySet<string>;
  readonly translations: Readonly<Record<string, string>>;
  readonly isTranslating: boolean;
  readonly isMutatingFile: boolean;
  readonly dirtyKeys: ReadonlySet<string>;
  readonly modifiedFields: Readonly<SaveUpdatesPayload>;
  readonly pristineFieldsByTab: ReadonlyMap<string, readonly SaveFieldDto[]>;
  readonly pristineFieldsById: ReadonlyMap<string, SaveFieldDto>;
  readonly tabLoadStates: ReadonlyMap<string, SaveTabLoadState>;
  readonly bulkLoadState: SaveBulkLoadState;
}

export interface ObservableSaveEditorStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): SaveEditorStoreSnapshot;
  setFileLoading(fileName: string): void;
  setFileProgress(fileName: string, percent?: number): void;
  setFileLoaded(dto: NormalizedSaveDto, options?: { allowLargeSaves?: boolean }): void;
  setFileError(fileName: string, errorMessage: string, meta?: SetFileErrorOptions): void;
  setFileIdle(): void;
  renameActiveFile(newFileName: string, expectedCurrentName?: string): void;
  setMutatingFile(isMutating: boolean): void;
  setActiveTab(tabId: string): void;
  setSearchQuery(query: string): void;
  setFilter(patch: Partial<SaveEditorFilterState>): void;
  togglePin(fieldId: string): void;
  toggleSection(tabId: string): void;
  expandAllSections(): void;
  collapseAllSections(tabIds: readonly string[]): void;
  setTranslations(newTranslations: Record<string, string>): void;
  hydrateTranslations(translations: Record<string, string>): void;
  setTranslating(isTranslating: boolean): void;
  updateField(fieldId: string, value: unknown): void;
  resetField(fieldId: string): void;
  clearDirty(): void;
  setSaving(): void;
  setSaved(committedUpdates: SaveUpdatesPayload, fileName: string): void;
  setSaveError(errorMessage: string, fileName?: string): void;
  setTabLoading(tabId: string, fileName: string): void;
  setTabLoaded(tabId: string, fields: SaveFieldDto[], fileName: string): void;
  setTabError(tabId: string, errorMessage: string, fileName: string): void;
  setBulkLoadState(state: SaveBulkLoadState): void;
}

export interface SaveEditorActionDispatchers {
  setFileLoading: (fileName: string) => void;
  setFileProgress: (fileName: string, percent?: number) => void;
  setFileLoaded: (dto: NormalizedSaveDto, options?: { allowLargeSaves?: boolean }) => void;
  setFileError: (fileName: string, errorMessage: string, meta?: SetFileErrorOptions) => void;
  setFileIdle: () => void;
  renameActiveFile: (newFileName: string, expectedCurrentName?: string) => void;
  setMutatingFile: (isMutating: boolean) => void;
  setActiveTab: (tabId: string) => void;
  setSearchQuery: (query: string) => void;
  setFilter: (patch: Partial<SaveEditorFilterState>) => void;
  togglePin: (fieldId: string) => void;
  toggleSection: (tabId: string) => void;
  expandAllSections: () => void;
  collapseAllSections: (tabIds: readonly string[]) => void;
  setTranslations: (translations: Record<string, string>) => void;
  hydrateTranslations: (translations: Record<string, string>) => void;
  setTranslating: (isTranslating: boolean) => void;
  updateField: (key: string, value: unknown) => void;
  resetField: (key: string) => void;
  clearDirty: () => void;
  setSaving: () => void;
  setSaved: (committedUpdates: SaveUpdatesPayload, fileName: string) => void;
  setSaveError: (errorMessage: string, fileName?: string) => void;
  setTabLoading: (tabId: string, fileName: string) => void;
  setTabLoaded: (tabId: string, fields: SaveFieldDto[], fileName: string) => void;
  setTabError: (tabId: string, errorMessage: string, fileName: string) => void;
  setBulkLoadState: (state: SaveBulkLoadState) => void;
}

export type SaveEditorContextValue = ObservableSaveEditorStore;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeTranslationsMap(input: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const [k, v] of Object.entries(input)) {
      if (!DANGEROUS_KEYS.has(k) && typeof v === 'string') {
        const normKey = k.normalize('NFC');
        if (!DANGEROUS_KEYS.has(normKey)) {
          clean[normKey] = v.normalize('NFC');
        }
      }
    }
  }
  return clean;
}

function readPinnedIds(gameKey: string, storage?: UiStorageAdapter): Set<string> {
  if (!gameKey) return new Set();
  try {
    const targetStorage =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const raw = targetStorage?.getItem(`yumeshelf_pinned_${gameKey}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === 'string'));
  } catch {
    return new Set();
  }
}

function writePinnedIds(
  gameKey: string,
  pinnedIds: ReadonlySet<string>,
  storage?: UiStorageAdapter,
  onStorageError?: (error: unknown) => void
): void {
  if (!gameKey) return;
  try {
    const targetStorage =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    targetStorage?.setItem(`yumeshelf_pinned_${gameKey}`, JSON.stringify(Array.from(pinnedIds)));
  } catch (err) {
    console.warn('[SaveEditorStore] Failed to persist pinned field IDs:', {
      gameKey: sanitizeUserPaths(gameKey),
      error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
      stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
    });
    try {
      onStorageError?.(err);
    } catch {
      /* isolate caller hook */
    }
  }
}

class SaveEditorStore implements ObservableSaveEditorStore {
  private readonly gameKey: string;
  private readonly storage?: UiStorageAdapter;
  private readonly onStorageError?: (error: unknown) => void;
  private fileStatus: SaveFileStatus = { state: 'idle' };
  private saveStatus: SaveOperationStatus = { state: 'idle' };
  private activeTabId = '';
  private searchQuery = '';
  private filters: SaveEditorFilterState = DEFAULT_SAVE_EDITOR_FILTERS;
  private pinnedIds: Set<string>;
  private collapsedSections: Set<string> = new Set();
  private translations: Record<string, string> = {};
  private isTranslating = false;
  private isMutatingFile = false;
  private modifiedFields: SaveUpdatesPayload = {};
  private dirtyKeys = new Set<string>();
  private pristineFieldsByTab = new Map<string, SaveFieldDto[]>();
  private pristineFieldsById = new Map<string, SaveFieldDto>();
  private tabLoadStates = new Map<string, SaveTabLoadState>();
  private bulkLoadState: SaveBulkLoadState = IDLE_BULK_LOAD_STATE;
  private readonly listeners = new Set<() => void>();
  private currentSnapshot: SaveEditorStoreSnapshot;

  constructor(
    gameKey: string,
    storage?: UiStorageAdapter,
    options?: { onStorageError?: (error: unknown) => void }
  ) {
    this.gameKey = gameKey;
    this.storage = storage;
    this.onStorageError = options?.onStorageError;
    this.pinnedIds = readPinnedIds(gameKey, storage);
    this.currentSnapshot = this.buildSnapshot();
    this.subscribe = this.subscribe.bind(this);
    this.getSnapshot = this.getSnapshot.bind(this);
  }

  private buildSnapshot(): SaveEditorStoreSnapshot {
    return {
      gameKey: this.gameKey,
      fileStatus: this.fileStatus,
      saveStatus: this.saveStatus,
      activeTabId: this.activeTabId,
      searchQuery: this.searchQuery,
      filters: this.filters,
      pinnedIds: this.pinnedIds,
      collapsedSections: this.collapsedSections,
      translations: this.translations,
      isTranslating: this.isTranslating,
      isMutatingFile: this.isMutatingFile,
      dirtyKeys: this.dirtyKeys,
      modifiedFields: this.modifiedFields,
      pristineFieldsByTab: this.pristineFieldsByTab,
      pristineFieldsById: this.pristineFieldsById,
      tabLoadStates: this.tabLoadStates,
      bulkLoadState: this.bulkLoadState,
    };
  }

  private invalidateSnapshot(): void {
    this.currentSnapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): SaveEditorStoreSnapshot {
    return this.currentSnapshot;
  }

  setFileLoading(fileName: string): void {
    if (this.dirtyKeys.size > 0) {
      this.modifiedFields = {};
      this.dirtyKeys = new Set();
    }
    this.searchQuery = '';
    this.isTranslating = false;
    this.isMutatingFile = false;
    this.pristineFieldsById = new Map();
    this.pristineFieldsByTab = new Map();
    this.tabLoadStates = new Map();
    this.bulkLoadState = IDLE_BULK_LOAD_STATE;
    this.saveStatus = { state: 'idle' };
    this.fileStatus = { state: 'loading', fileName };
    this.invalidateSnapshot();
  }

  setFileProgress(fileName: string, percent?: number): void {
    const clampedPercent =
      typeof percent === 'number' && Number.isFinite(percent)
        ? Math.max(0, Math.min(100, Math.round(percent)))
        : undefined;
    this.fileStatus = { state: 'loading', fileName, percent: clampedPercent };
    this.invalidateSnapshot();
  }

  setFileLoaded(dto: NormalizedSaveDto, options?: { allowLargeSaves?: boolean }): void {
    const normalizedFields = (dto.fields || []).map((f) => ({
      ...f,
      label: (f.label || '').normalize('NFC'),
    }));
    this.pristineFieldsById = new Map(normalizedFields.map((f) => [f.id, f]));
    this.pristineFieldsByTab = new Map();
    for (const field of normalizedFields) {
      const tabId = field.tabId || 'general';
      const list = this.pristineFieldsByTab.get(tabId) || [];
      list.push(field);
      this.pristineFieldsByTab.set(tabId, list);
    }

    if (this.dirtyKeys.size > 0) {
      this.modifiedFields = {};
      this.dirtyKeys = new Set();
    }
    this.searchQuery = '';
    this.isTranslating = false;
    this.isMutatingFile = false;
    if (this.collapsedSections.size > 0) {
      this.collapsedSections = new Set();
    }

    const tabs = dto.tabs || [];
    if (dto.lazyTabs === true) {
      this.activeTabId = tabs[0]?.id ?? '';
      const nextTabLoadStates = new Map<string, SaveTabLoadState>();
      for (const tab of tabs) {
        nextTabLoadStates.set(
          tab.id,
          tab.loaded === false ? IDLE_TAB_LOAD_STATE : LOADED_TAB_LOAD_STATE
        );
      }
      this.tabLoadStates = nextTabLoadStates;
    } else {
      this.tabLoadStates = new Map();
    }
    this.bulkLoadState = IDLE_BULK_LOAD_STATE;

    let hasMatchingPins = false;
    for (const id of this.pinnedIds) {
      if (this.pristineFieldsById.has(id)) {
        hasMatchingPins = true;
        break;
      }
    }
    if (!hasMatchingPins && findUnloadedTabsForPinnedIds(tabs, this.pinnedIds).length > 0) {
      hasMatchingPins = true;
    }
    const hasValidActiveTab =
      (this.activeTabId === 'all' && tabs.length > 0) ||
      (this.activeTabId === 'pinned' && hasMatchingPins) ||
      tabs.some((t) => t.id === this.activeTabId);
    if (!hasValidActiveTab) {
      this.activeTabId = tabs.length > 0 ? 'all' : '';
    }

    this.fileStatus = {
      state: 'loaded',
      dto: { ...dto, fields: normalizedFields },
      ...(options?.allowLargeSaves ? { allowLargeSaves: true } : {}),
    };
    this.saveStatus = { state: 'idle' };
    this.invalidateSnapshot();
  }

  setFileError(fileName: string, errorMessage: string, meta?: SetFileErrorOptions): void {
    this.tabLoadStates = new Map();
    this.bulkLoadState = IDLE_BULK_LOAD_STATE;
    this.fileStatus = {
      state: 'error',
      fileName,
      errorMessage,
      ...(meta?.code !== undefined ? { errorCode: meta.code } : {}),
      ...(meta?.meta !== undefined ? { errorMeta: meta.meta } : {}),
    };
    this.invalidateSnapshot();
  }

  setFileIdle(): void {
    this.fileStatus = { state: 'idle' };
    this.saveStatus = { state: 'idle' };
    this.isTranslating = false;
    this.isMutatingFile = false;
    this.searchQuery = '';
    if (this.dirtyKeys.size > 0) {
      this.modifiedFields = {};
      this.dirtyKeys = new Set();
    }
    this.pristineFieldsById = new Map();
    this.pristineFieldsByTab = new Map();
    this.tabLoadStates = new Map();
    this.bulkLoadState = IDLE_BULK_LOAD_STATE;
    this.invalidateSnapshot();
  }

  renameActiveFile(newFileName: string, expectedCurrentName?: string): void {
    if (
      this.fileStatus.state !== 'loaded' ||
      !newFileName ||
      typeof newFileName !== 'string'
    ) {
      return;
    }

    if (expectedCurrentName !== undefined) {
      if (
        typeof expectedCurrentName !== 'string' ||
        this.fileStatus.dto.fileName !== expectedCurrentName.trim().normalize('NFC')
      ) {
        return;
      }
    }

    const trimmed = newFileName.trim().normalize('NFC');
    if (!trimmed || trimmed === this.fileStatus.dto.fileName) {
      return;
    }

    this.fileStatus = {
      state: 'loaded',
      dto: { ...this.fileStatus.dto, fileName: trimmed },
      ...(this.fileStatus.allowLargeSaves ? { allowLargeSaves: true } : {}),
    };
    this.invalidateSnapshot();
  }

  setMutatingFile(isMutating: boolean): void {
    const next = Boolean(isMutating);
    if (this.isMutatingFile === next) {
      return;
    }
    this.isMutatingFile = next;
    this.invalidateSnapshot();
  }

  setActiveTab(tabId: string): void {
    if (this.activeTabId === tabId) {
      return;
    }
    this.activeTabId = tabId;
    if (tabId !== 'switches' && this.filters.switchFilter !== 'all') {
      this.filters = { ...this.filters, switchFilter: 'all' };
    }
    this.invalidateSnapshot();
  }

  setSearchQuery(query: string): void {
    if (this.searchQuery === query) {
      return;
    }
    this.searchQuery = query;
    this.invalidateSnapshot();
  }

  setFilter(patch: Partial<SaveEditorFilterState>): void {
    const next: SaveEditorFilterState = { ...this.filters, ...patch };
    const changed = (Object.keys(next) as Array<keyof SaveEditorFilterState>).some(
      (k) => next[k] !== this.filters[k]
    );
    if (!changed) {
      return;
    }
    this.filters = next;
    this.invalidateSnapshot();
  }

  togglePin(fieldId: string): void {
    const nextPins = new Set(this.pinnedIds);
    if (nextPins.has(fieldId)) {
      nextPins.delete(fieldId);
    } else {
      nextPins.add(fieldId);
    }
    this.pinnedIds = nextPins;
    writePinnedIds(this.gameKey, nextPins, this.storage, this.onStorageError);

    if (this.activeTabId === 'pinned') {
      let hasRemaining = false;
      if (this.fileStatus.state === 'loaded') {
        for (const id of nextPins) {
          if (this.pristineFieldsById.has(id)) {
            hasRemaining = true;
            break;
          }
        }
      }
      if (!hasRemaining) {
        if (this.fileStatus.state === 'loaded' && this.fileStatus.dto.tabs.length > 0) {
          this.activeTabId = this.fileStatus.dto.lazyTabs
            ? (this.fileStatus.dto.tabs[0]?.id ?? '')
            : 'all';
        } else {
          this.activeTabId = '';
        }
      }
    }
    this.invalidateSnapshot();
  }

  toggleSection(tabId: string): void {
    const next = new Set(this.collapsedSections);
    if (next.has(tabId)) {
      next.delete(tabId);
    } else {
      next.add(tabId);
    }
    this.collapsedSections = next;
    this.invalidateSnapshot();
  }

  expandAllSections(): void {
    if (this.collapsedSections.size === 0) {
      return;
    }
    this.collapsedSections = new Set();
    this.invalidateSnapshot();
  }

  collapseAllSections(tabIds: readonly string[]): void {
    const next = new Set(tabIds);
    const sameSize = next.size === this.collapsedSections.size;
    if (sameSize && Array.from(next).every((id) => this.collapsedSections.has(id))) {
      return;
    }
    this.collapsedSections = next;
    this.invalidateSnapshot();
  }

  setTranslating(isTranslating: boolean): void {
    const next = Boolean(isTranslating);
    if (this.isTranslating === next) {
      return;
    }
    this.isTranslating = next;
    this.invalidateSnapshot();
  }

  setTranslations(newTranslations: Record<string, string>): void {
    const clean = sanitizeTranslationsMap(newTranslations);
    this.translations = { ...this.translations, ...clean };
    this.invalidateSnapshot();
  }

  hydrateTranslations(translations: Record<string, string>): void {
    const clean = sanitizeTranslationsMap(translations);
    this.translations = { ...this.translations, ...clean };
    this.invalidateSnapshot();
  }

  updateField(fieldId: string, value: unknown): void {
    const pristine = this.pristineFieldsById.get(fieldId);
    if (!pristine) {
      return;
    }

    let normalizedVal: SaveFieldScalar;

    if (pristine.type === 'number') {
      if (typeof value === 'string') {
        if (value.trim() === '') {
          return;
        }
      } else if (typeof value !== 'number') {
        return;
      }
      const coerced = Number(value);
      if (!Number.isFinite(coerced)) {
        return;
      }
      normalizedVal = Object.is(coerced, -0) ? 0 : coerced;
    } else if (pristine.type === 'boolean') {
      normalizedVal = typeof value === 'string' ? value === 'true' : Boolean(value);
    } else {
      normalizedVal = String(value);
    }

    const wasDirty = this.dirtyKeys.has(fieldId);
    let dirtyChanged = false;

    if (Object.is(normalizedVal, pristine.value)) {
      if (wasDirty) {
        const nextModified = { ...this.modifiedFields };
        delete nextModified[fieldId];
        this.modifiedFields = nextModified;
        const nextDirty = new Set(this.dirtyKeys);
        nextDirty.delete(fieldId);
        this.dirtyKeys = nextDirty;
        dirtyChanged = true;
      }
    } else if (wasDirty) {
      if (!Object.is(this.modifiedFields[fieldId], normalizedVal)) {
        this.modifiedFields = { ...this.modifiedFields, [fieldId]: normalizedVal };
        dirtyChanged = true;
      }
    } else {
      this.modifiedFields = { ...this.modifiedFields, [fieldId]: normalizedVal };
      const nextDirty = new Set(this.dirtyKeys);
      nextDirty.add(fieldId);
      this.dirtyKeys = nextDirty;
      dirtyChanged = true;
    }

    const statusChanged = this.saveStatus.state === 'saved';
    if (statusChanged) {
      this.saveStatus = { state: 'idle' };
    }

    if (!dirtyChanged && !statusChanged) {
      return;
    }

    this.invalidateSnapshot();
  }

  resetField(fieldId: string): void {
    if (!this.dirtyKeys.has(fieldId)) {
      return;
    }
    const nextModified = { ...this.modifiedFields };
    delete nextModified[fieldId];
    this.modifiedFields = nextModified;
    const nextDirty = new Set(this.dirtyKeys);
    nextDirty.delete(fieldId);
    this.dirtyKeys = nextDirty;
    this.invalidateSnapshot();
  }

  clearDirty(): void {
    if (this.dirtyKeys.size === 0) {
      return;
    }
    this.modifiedFields = {};
    this.dirtyKeys = new Set();
    this.invalidateSnapshot();
  }

  setSaving(): void {
    this.saveStatus = { state: 'saving' };
    this.invalidateSnapshot();
  }

  setSaved(committedUpdates: SaveUpdatesPayload, fileName: string): void {
    if (
      this.fileStatus.state !== 'loaded' ||
      this.fileStatus.dto.fileName !== fileName
    ) {
      return;
    }

    let nextDirtyKeys: Set<string> | null = null;
    let nextModifiedFields: SaveUpdatesPayload | null = null;

    for (const [key, committedVal] of Object.entries(committedUpdates)) {
      const prevPristine = this.pristineFieldsById.get(key);
      if (!prevPristine) continue;
      const isDirty = (nextDirtyKeys ?? this.dirtyKeys).has(key);
      const currentEffectiveVal = isDirty
        ? (nextModifiedFields ?? this.modifiedFields)[key]
        : prevPristine.value;

      if (Object.is(currentEffectiveVal, committedVal)) {
        if (isDirty) {
          if (!nextDirtyKeys) nextDirtyKeys = new Set(this.dirtyKeys);
          if (!nextModifiedFields) nextModifiedFields = { ...this.modifiedFields };
          nextDirtyKeys.delete(key);
          delete nextModifiedFields[key];
        }
      } else {
        if (!isDirty) {
          if (!nextDirtyKeys) nextDirtyKeys = new Set(this.dirtyKeys);
          nextDirtyKeys.add(key);
        }
        if (
          !isDirty ||
          !Object.is((nextModifiedFields ?? this.modifiedFields)[key], currentEffectiveVal)
        ) {
          if (!nextModifiedFields) nextModifiedFields = { ...this.modifiedFields };
          nextModifiedFields[key] = currentEffectiveVal;
        }
      }
    }

    if (nextDirtyKeys) {
      this.dirtyKeys = nextDirtyKeys;
    }
    if (nextModifiedFields) {
      this.modifiedFields = nextModifiedFields;
    }

    const committedFields = this.fileStatus.dto.fields.map((field) =>
      Object.prototype.hasOwnProperty.call(committedUpdates, field.id) &&
      committedUpdates[field.id] !== null &&
      committedUpdates[field.id] !== undefined
        ? { ...field, value: committedUpdates[field.id] as number | string | boolean }
        : field
    );
    this.fileStatus = {
      state: 'loaded',
      dto: { ...this.fileStatus.dto, fields: committedFields },
      ...(this.fileStatus.allowLargeSaves ? { allowLargeSaves: true } : {}),
    };
    this.pristineFieldsById = new Map(committedFields.map((f) => [f.id, f]));

    this.pristineFieldsByTab = new Map();
    for (const field of committedFields) {
      const tabId = field.tabId || 'general';
      const list = this.pristineFieldsByTab.get(tabId) || [];
      list.push(field);
      this.pristineFieldsByTab.set(tabId, list);
    }

    this.saveStatus = this.dirtyKeys.size === 0 ? { state: 'saved' } : { state: 'idle' };
    this.invalidateSnapshot();
  }

  setSaveError(errorMessage: string, fileName?: string): void {
    if (
      fileName !== undefined &&
      (this.fileStatus.state !== 'loaded' || this.fileStatus.dto.fileName !== fileName)
    ) {
      return;
    }
    this.saveStatus = { state: 'error', errorMessage };
    this.invalidateSnapshot();
  }

  setTabLoading(tabId: string, fileName: string): void {
    if (
      this.fileStatus.state !== 'loaded' ||
      this.fileStatus.dto.fileName !== fileName
    ) {
      return;
    }
    if (this.tabLoadStates.get(tabId)?.status === 'loading') {
      return;
    }
    const nextTabLoadStates = new Map(this.tabLoadStates);
    nextTabLoadStates.set(tabId, LOADING_TAB_LOAD_STATE);
    this.tabLoadStates = nextTabLoadStates;
    this.invalidateSnapshot();
  }

  setTabLoaded(tabId: string, fields: SaveFieldDto[], fileName: string): void {
    if (
      this.fileStatus.state !== 'loaded' ||
      this.fileStatus.dto.fileName !== fileName
    ) {
      return;
    }

    const normalizedFields = (fields || []).map((f) => ({
      ...f,
      label: (f.label || '').normalize('NFC'),
    }));

    const nextById = new Map(this.pristineFieldsById);
    const nextByTab = new Map(this.pristineFieldsByTab);
    const nextTabLoadStates = new Map(this.tabLoadStates);

    const prevTabFields = this.pristineFieldsByTab.get(tabId);
    const hadPrevTabFields = Boolean(prevTabFields && prevTabFields.length > 0);
    if (prevTabFields) {
      for (const prevField of prevTabFields) {
        if ((prevField.tabId || 'general') === tabId) {
          nextById.delete(prevField.id);
        }
      }
    }
    for (const field of normalizedFields) {
      nextById.set(field.id, field);
    }
    nextByTab.set(tabId, normalizedFields);

    const existingFields = this.fileStatus.dto.fields;
    const nextFields = !hadPrevTabFields
      ? [...existingFields, ...normalizedFields]
      : [
          ...existingFields.filter((f) => (f.tabId || 'general') !== tabId),
          ...normalizedFields,
        ];

    const nextTabs = this.fileStatus.dto.tabs.map((tab) =>
      tab.id === tabId
        ? { ...tab, loaded: true, count: normalizedFields.length }
        : tab
    );

    this.fileStatus = {
      state: 'loaded',
      dto: {
        ...this.fileStatus.dto,
        tabs: nextTabs,
        fields: nextFields,
      },
      ...(this.fileStatus.allowLargeSaves ? { allowLargeSaves: true } : {}),
    };
    nextTabLoadStates.set(tabId, LOADED_TAB_LOAD_STATE);
    this.pristineFieldsById = nextById;
    this.pristineFieldsByTab = nextByTab;
    this.tabLoadStates = nextTabLoadStates;
    this.invalidateSnapshot();
  }

  setTabError(tabId: string, errorMessage: string, fileName: string): void {
    if (
      this.fileStatus.state !== 'loaded' ||
      this.fileStatus.dto.fileName !== fileName
    ) {
      return;
    }
    const nextTabLoadStates = new Map(this.tabLoadStates);
    nextTabLoadStates.set(tabId, { status: 'error', errorMessage });
    this.tabLoadStates = nextTabLoadStates;
    this.invalidateSnapshot();
  }

  setBulkLoadState(state: SaveBulkLoadState): void {
    if (this.bulkLoadState.status === 'idle' && state.status === 'idle') {
      return;
    }
    this.bulkLoadState = state;
    this.invalidateSnapshot();
  }
}

export function createSaveEditorStore(
  gameKey: string,
  storage?: UiStorageAdapter,
  options?: { onStorageError?: (error: unknown) => void }
): ObservableSaveEditorStore {
  return new SaveEditorStore(gameKey, storage, options);
}

export const SaveEditorStoreContext = createContext<ObservableSaveEditorStore | null>(null);
export const SaveEditorDispatchContext = createContext<SaveEditorActionDispatchers | null>(null);
export const SaveEditorElectronApiContext = createContext<ElectronAPI | undefined>(undefined);

export interface SaveEditorStoreProviderProps {
  gameKey?: string;
  store?: ObservableSaveEditorStore;
  storage?: UiStorageAdapter;
  electronAPI?: ElectronAPI;
  onStorageError?: (error: unknown) => void;
  children: React.ReactNode;
}

export function SaveEditorStoreProvider({
  gameKey,
  store,
  storage,
  electronAPI,
  onStorageError,
  children,
}: SaveEditorStoreProviderProps): React.JSX.Element {
  const onStorageErrorRef = useRef(onStorageError);
  onStorageErrorRef.current = onStorageError;
  const resolvedStore = useMemo(
    () =>
      store ??
      createSaveEditorStore(gameKey ?? '', storage, {
        onStorageError: (error) => onStorageErrorRef.current?.(error),
      }),
    [store, gameKey, storage]
  );
  const dispatchers: SaveEditorActionDispatchers = useMemo(
    () => ({
      setFileLoading: (fileName) => resolvedStore.setFileLoading(fileName),
      setFileProgress: (fileName, percent) => resolvedStore.setFileProgress(fileName, percent),
      setFileLoaded: (dto, options) => resolvedStore.setFileLoaded(dto, options),
      setFileError: (fileName, errorMessage, meta) =>
        resolvedStore.setFileError(fileName, errorMessage, meta),
      setFileIdle: () => resolvedStore.setFileIdle(),
      setActiveTab: (tabId) => resolvedStore.setActiveTab(tabId),
      setSearchQuery: (query) => resolvedStore.setSearchQuery(query),
      setFilter: (patch) => resolvedStore.setFilter(patch),
      togglePin: (fieldId) => resolvedStore.togglePin(fieldId),
      toggleSection: (tabId) => resolvedStore.toggleSection(tabId),
      expandAllSections: () => resolvedStore.expandAllSections(),
      collapseAllSections: (tabIds) => resolvedStore.collapseAllSections(tabIds),
      setTranslations: (translations) => resolvedStore.setTranslations(translations),
      hydrateTranslations: (translations) => resolvedStore.hydrateTranslations(translations),
      setTranslating: (isTranslating) => resolvedStore.setTranslating(isTranslating),
      setMutatingFile: (isMutating) => resolvedStore.setMutatingFile(isMutating),
      renameActiveFile: (newFileName, expectedCurrentName) =>
        resolvedStore.renameActiveFile(newFileName, expectedCurrentName),
      updateField: (key, value) => resolvedStore.updateField(key, value),
      resetField: (key) => resolvedStore.resetField(key),
      clearDirty: () => resolvedStore.clearDirty(),
      setSaving: () => resolvedStore.setSaving(),
      setSaved: (committedUpdates, fileName) =>
        resolvedStore.setSaved(committedUpdates, fileName),
      setSaveError: (errorMessage, fileName) =>
        resolvedStore.setSaveError(errorMessage, fileName),
      setTabLoading: (tabId, fileName) => resolvedStore.setTabLoading(tabId, fileName),
      setTabLoaded: (tabId, fields, fileName) =>
        resolvedStore.setTabLoaded(tabId, fields, fileName),
      setTabError: (tabId, errorMessage, fileName) =>
        resolvedStore.setTabError(tabId, errorMessage, fileName),
      setBulkLoadState: (state) => resolvedStore.setBulkLoadState(state),
    }),
    [resolvedStore]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (resolvedStore.getSnapshot().dirtyKeys.size > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [resolvedStore]);

  return React.createElement(
    SaveEditorElectronApiContext.Provider,
    { value: electronAPI },
    React.createElement(
      SaveEditorStoreContext.Provider,
      { value: resolvedStore },
      React.createElement(
        SaveEditorDispatchContext.Provider,
        { value: dispatchers },
        children
      )
    )
  );
}

export function useSaveEditorSelector<T>(
  selector: (state: SaveEditorStoreSnapshot) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const store = useContext(SaveEditorStoreContext);
  if (!store) {
    throw new Error('useSaveEditorSelector must be used within a SaveEditorStoreProvider');
  }
  return useSyncExternalStoreWithSelector(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
    selector,
    isEqual
  );
}

export function useSaveFileStatus(): SaveFileStatus {
  return useSaveEditorSelector((s) => s.fileStatus);
}

export function useSaveOperationStatus(): SaveOperationStatus {
  return useSaveEditorSelector((s) => s.saveStatus);
}

export function useActiveSaveTabId(): string {
  return useSaveEditorSelector((s) => s.activeTabId);
}

export function useSaveSearchQuery(): string {
  return useSaveEditorSelector((s) => s.searchQuery);
}

export function useSaveFilters(): SaveEditorFilterState {
  return useSaveEditorSelector((s) => s.filters);
}

export function useSavePinnedIds(): ReadonlySet<string> {
  return useSaveEditorSelector((s) => s.pinnedIds);
}

export function useSaveCollapsedSections(): ReadonlySet<string> {
  return useSaveEditorSelector((s) => s.collapsedSections);
}

export function useSaveTranslations(): Readonly<Record<string, string>> {
  return useSaveEditorSelector((s) => s.translations);
}

export function useIsTranslating(): boolean {
  return useSaveEditorSelector((s) => s.isTranslating);
}

export function useIsMutatingFile(): boolean {
  return useSaveEditorSelector((s) => s.isMutatingFile);
}

export function useSaveModifiedFields(): Readonly<SaveUpdatesPayload> {
  return useSaveEditorSelector((s) => s.modifiedFields);
}

export function useSaveDirtyKeys(): ReadonlySet<string> {
  return useSaveEditorSelector((s) => s.dirtyKeys);
}

export function useSaveTabLoadState(tabId: string): SaveTabLoadState {
  return useSaveEditorSelector((s) => s.tabLoadStates.get(tabId) ?? IDLE_TAB_LOAD_STATE);
}

export function useSaveBulkLoadState(): SaveBulkLoadState {
  return useSaveEditorSelector((s) => s.bulkLoadState);
}

export function useSaveDirtyState(): { dirtyCount: number; isDirty: boolean } {
  return useSaveEditorSelector(
    (s) => ({ dirtyCount: s.dirtyKeys.size, isDirty: s.dirtyKeys.size > 0 }),
    (a, b) => a.dirtyCount === b.dirtyCount && a.isDirty === b.isDirty
  );
}

export function useSaveGameKey(): string {
  return useSaveEditorSelector((s) => s.gameKey);
}

export function useSaveElectronAPI(): ElectronAPI | undefined {
  return (
    useContext(SaveEditorElectronApiContext) ??
    (typeof window !== 'undefined' ? window.electronAPI : undefined)
  );
}

export function useSaveEditorStore(): ObservableSaveEditorStore {
  const store = useContext(SaveEditorStoreContext);
  if (!store) {
    throw new Error('useSaveEditorStore must be used within SaveEditorStoreProvider');
  }
  return store;
}

export function useSaveEditorDispatch(): SaveEditorActionDispatchers {
  const dispatch = useContext(SaveEditorDispatchContext);
  if (!dispatch) {
    throw new Error('useSaveEditorDispatch must be used within SaveEditorStoreProvider');
  }
  return dispatch;
}

const EMPTY_PRISTINE_FIELDS: readonly SaveFieldDto[] = [];

export function useActiveTabPristineFields(): readonly SaveFieldDto[] {
  const activeTabId = useActiveSaveTabId();
  const pinnedIds = useSavePinnedIds();
  const tabOrAllFields = useSaveEditorSelector((s) => {
    if (s.fileStatus.state !== 'loaded' || !s.pristineFieldsByTab) {
      return EMPTY_PRISTINE_FIELDS;
    }
    if (s.activeTabId === 'all' || s.activeTabId === 'pinned') {
      return s.fileStatus.dto.fields ?? EMPTY_PRISTINE_FIELDS;
    }
    return s.pristineFieldsByTab.get(s.activeTabId) ?? EMPTY_PRISTINE_FIELDS;
  });

  return useMemo(() => {
    if (activeTabId !== 'pinned') return tabOrAllFields;
    return tabOrAllFields.filter((f) => pinnedIds.has(f.id));
  }, [activeTabId, pinnedIds, tabOrAllFields]);
}

export function getTranslation(
  translations: Record<string, string> | null | undefined,
  normLabel: string
): string | undefined {
  return translations != null &&
    Object.hasOwn(translations, normLabel) &&
    typeof translations[normLabel] === 'string'
    ? translations[normLabel]
    : undefined;
}

export function useActiveTabFields(): readonly SaveFieldDto[] {
  const activeTabId = useActiveSaveTabId();
  const tabFields = useActiveTabPristineFields();
  const query = useSaveSearchQuery().trim().toLowerCase().normalize('NFC');
  const filters = useSaveFilters();
  const pinnedIds = useSavePinnedIds();
  const translations = useSaveTranslations();

  return useMemo(() => {
    const isPinnedTab = activeTabId === 'pinned';
    const isDefaultBypass =
      !query &&
      filters.showEmpty &&
      filters.switchFilter === 'all';
    if (isDefaultBypass) return tabFields;

    return tabFields.filter((f) =>
      matchesSaveFieldFilter(
        f,
        query,
        filters,
        translations,
        isPinnedTab || pinnedIds.has(f.id),
        getTranslation
      )
    );
  }, [activeTabId, tabFields, query, filters, pinnedIds, translations]);
}
