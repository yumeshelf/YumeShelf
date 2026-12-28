import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AddonCleanOnExitGlobalMode,
  ElectronAPI,
  SaveEditorTranslationConfigStatus,
  TestSaveEditorTranslationPayload,
  TestSaveEditorTranslationResult,
  TranslationCacheStats,
  UpdateSaveEditorTranslationConfigPayload,
} from '../../../shared/types/ipc';
import type { PlatformInput } from '../../../shared/path-subsumption';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { CategoryNode } from '../../domain/category-tree';
import { flattenCategoryTree } from '../../domain/category-tree';
import { annotateGamesForDisplay } from '../../game-annotations';
import { useLibrarySelector, useLibraryStore } from '../../hooks/useLibraryState';
import {
  LANGUAGE_CHANGED_EVENT,
  sortLanguageOptions,
  useLocaleStrings,
} from '../../i18n/locale-strings';
import { useNotification } from '../../providers/NotificationProvider';
import {
  MASCOT_STORAGE_KEYS,
  normalizeHideAndSeekMode,
  normalizeMascotScale,
  normalizeMascotSound,
  normalizeMascotVolume,
  parseMascotPreferences,
  type HideAndSeekMode,
  type MascotPreferencesState,
} from '../../mascot/mascot-domain';
import {
  useOptionalMascot,
  type MascotPreferencesPatch,
} from '../../providers/MascotProvider';
import type { UiStorageAdapter } from '../../state/ui-runtime-state';
import type { AppUpdatesMode, LanguagePackUpdatesMode } from '../../../shared/types/game';
import type { LibraryConfig } from '../../types/game';
import { applyTheme } from '../../utils/theme';
import { clearIconUrlCache } from '../GameIcon';
import { AboutContent, DISCORD_INVITE_URL } from './AboutContent';
import { Modal } from './Modal';
import { SettingsAddonsTab } from './SettingsAddonsTab';
import { SettingsGeneralTab } from './SettingsGeneralTab';
import { SettingsLibraryTab } from './SettingsLibraryTab';
import { SettingsMascotTab } from './SettingsMascotTab';
import { SettingsSaveEditorTab } from './SettingsSaveEditorTab';
import { SettingsSystemTab, type MascotPreferences } from './SettingsSystemTab';
import {
  SettingsUpdatesTab,
  type AppUpdateCheckStatus,
} from './SettingsUpdatesTab';

export type { MascotPreferences };

function SettingsSidebarIcon({ tabId }: { readonly tabId: SettingsTabId }): React.ReactElement {
  return (
    <svg
      className="settings-nav-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={tabId === 'addons' ? '2' : '1.8'}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {tabId === 'general' && (
        <>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01A1.65 1.65 0 0 0 9 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </>
      )}
      {tabId === 'library' && (
        <>
          <path d="M4 19.5V5a2 2 0 0 1 2-2h2v16.5" />
          <path d="M10 19.5V5h4v14.5" />
          <path d="M16 19.5V6l4 1.5v12" />
          <path d="M2 19.5h20" />
        </>
      )}
      {tabId === 'save-editor' && (
        <>
          <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
          <path d="M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4Z" />
        </>
      )}
      {tabId === 'addons' && (
        <>
          <rect width="7" height="7" x="3" y="3" rx="1" />
          <rect width="7" height="7" x="14" y="3" rx="1" />
          <rect width="7" height="7" x="3" y="14" rx="1" />
          <path d="M17.5 14v7" />
          <path d="M14 17.5h7" />
        </>
      )}
      {tabId === 'updates' && (
        <>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <path d="M7 10l5 5 5-5" />
          <path d="M12 15V3" />
        </>
      )}
      {tabId === 'system' && (
        <>
          <rect x="2" y="3" width="20" height="14" rx="2" />
          <path d="M8 21h8" />
          <path d="M12 17v4" />
        </>
      )}
      {tabId === 'mascot' && (
        <>
          <path d="M5.5 22v-5.8c0-2-1-3.8-2-5.4a3.8 3.8 0 0 1 3-5.8c.5 0 .9.1 1.3.2a3.7 3.7 0 0 1 4.2-2.9c1.5 0 2.9.8 3.6 2a3.7 3.7 0 0 1 1.6-.3 3.8 3.8 0 0 1 3.3 5.7c-1 1.6-2 3.5-2 5.5V22" />
          <ellipse cx="6.3" cy="9.2" rx="1.45" ry="2.2" transform="rotate(-18 6.3 9.2)" />
          <ellipse cx="9.9" cy="6.3" rx="1.45" ry="2.3" transform="rotate(-6 9.9 6.3)" />
          <ellipse cx="14.1" cy="6.3" rx="1.45" ry="2.3" transform="rotate(6 14.1 6.3)" />
          <ellipse cx="17.7" cy="9.2" rx="1.45" ry="2.2" transform="rotate(18 17.7 9.2)" />
          <path d="M7.9 15.6c0-2.5 1.8-4.2 4.1-4.2s4.1 1.7 4.1 4.2c0 1.8-1.1 2.9-2.5 2.7a7.5 7.5 0 0 0-3.2 0c-1.4.2-2.5-.9-2.5-2.7Z" />
        </>
      )}
      {tabId === 'about' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 16v-4" />
          <path d="M12 8h.01" />
        </>
      )}
    </svg>
  );
}

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  electronAPI?: ElectronAPI;
  storage?: UiStorageAdapter;
  targetPlatform?: PlatformInput;
  /** Optional timeout in ms for rescan inactivity watchdog (default: 30000ms; 0 disables) */
  rescanInactivityTimeoutMs?: number;
  /** Optional callback when library directories are modified */
  onLibraryPathsUpdated?: (paths: string[]) => void;
  /** Optional callback when category hierarchy is modified */
  onCategoryTreeUpdated?: (tree: readonly CategoryNode[]) => void;
  /** Declarative callback when mascot widget preferences are modified */
  onMascotSettingsChanged?: (settings: MascotPreferences) => void;
  /** Callback to open language pack modal */
  onOpenLanguagePack?: () => void;
  /** Callback to open about modal */
  onOpenAbout?: () => void;
  /** Callback to open add-ons manager modal */
  onOpenAddonsManager?: () => void;
}

type SettingsTabId = 'general' | 'system' | 'library' | 'save-editor' | 'addons' | 'mascot' | 'updates' | 'about';
type AsyncStatus = 'idle' | 'submitting' | 'success' | 'error';

const SETTINGS_TABS: readonly { id: SettingsTabId; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'system', label: 'System' },
  { id: 'library', label: 'Library & Categories' },
  { id: 'save-editor', label: 'Save Editor' },
  { id: 'addons', label: 'Add-ons' },
  { id: 'mascot', label: 'Yume-chan' },
  { id: 'updates', label: 'Updates' },
  { id: 'about', label: 'About' },
];

function getDefaultStorage(): UiStorageAdapter | undefined {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return undefined;
}

export function SettingsModal({
  isOpen,
  onClose,
  fallbackFocusRef,
  electronAPI,
  storage,
  targetPlatform,
  rescanInactivityTimeoutMs,
  onLibraryPathsUpdated,
  onCategoryTreeUpdated,
  onMascotSettingsChanged,
  onOpenLanguagePack,
  onOpenAbout,
  onOpenAddonsManager,
}: SettingsModalProps): React.JSX.Element {
  const api = electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
  const resolvedStorage = storage ?? getDefaultStorage();

  const store = useLibraryStore();
  const strings = useLocaleStrings(resolvedStorage);
  const config = useLibrarySelector((s) => s.currentLibraryConfig);
  const categoryTree = useLibrarySelector((s) => s.categoryTree);
  const locationDisplayMode = useLibrarySelector((s) => s.locationDisplayMode);
  const { showToast } = useNotification();

  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [appVersion, setAppVersion] = useState<string>('');
  const [translationConfigStatus, setTranslationConfigStatus] =
    useState<SaveEditorTranslationConfigStatus | null>(null);
  const [cacheStats, setCacheStats] = useState<TranslationCacheStats | null>(null);
  const [isSaveEditorDirty, setIsSaveEditorDirty] = useState(false);
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false);

  // General / Interface preferences
  const [theme, setTheme] = useState<string>(() => resolvedStorage?.getItem('yumeshelf_theme') || 'system');
  const [language, setLanguage] = useState<string>(
    () => resolvedStorage?.getItem('yumeshelf_lang') || 'en'
  );
  const [installedLanguages, setInstalledLanguages] = useState<
    Array<{ code: string; label: string }>
  >([{ code: 'en', label: 'English' }]);
  const [isUpdatingConfig, setIsUpdatingConfig] = useState(false);
  const isUpdatingConfigRef = useRef<boolean>(false);

  // Updates preferences
  const [appUpdateMode, setAppUpdateMode] = useState<string>(
    () => config?.appUpdatesMode ?? 'notify'
  );
  const [langPackUpdateMode, setLangPackUpdateMode] = useState<string>(
    () => config?.languagePackUpdatesMode ?? 'automatic'
  );
  const appUpdateSeqRef = useRef(0);
  const langPackUpdateSeqRef = useRef(0);
  const appUpdateInFlightRef = useRef(false);
  const langPackUpdateInFlightRef = useRef(false);
  const [appUpdateCheckStatus, setAppUpdateCheckStatus] = useState<AppUpdateCheckStatus>({
    kind: 'idle',
  });
  const isCheckingAppUpdateRef = useRef(false);

  useEffect(() => {
    if (!appUpdateInFlightRef.current) {
      setAppUpdateMode(config?.appUpdatesMode ?? 'notify');
    }
    if (!langPackUpdateInFlightRef.current) {
      setLangPackUpdateMode(config?.languagePackUpdatesMode ?? 'automatic');
    }
  }, [config?.appUpdatesMode, config?.languagePackUpdatesMode]);

  useEffect(() => {
    if (!isOpen) {
      setAppUpdateCheckStatus({ kind: 'idle' });
      setShowUnsavedPrompt(false);
      setIsSaveEditorDirty(false);
    }
  }, [isOpen]);

  // Mascot preferences
  const mascot = useOptionalMascot();
  const [standaloneMascotPrefs, setStandaloneMascotPrefs] = useState<MascotPreferencesState>(() =>
    parseMascotPreferences(resolvedStorage)
  );
  const mascotShow = mascot ? mascot.show : standaloneMascotPrefs.show;
  const hideAndSeek = mascot ? mascot.hideAndSeek : standaloneMascotPrefs.hideAndSeek;
  const mascotScale = mascot ? mascot.scale : standaloneMascotPrefs.scale;
  const mascotSound = mascot ? mascot.sound : standaloneMascotPrefs.sound;
  const mascotVolume = mascot ? mascot.volume : standaloneMascotPrefs.volume;

  // Library path & scan state
  const [isMutating, setIsMutating] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isAddingGame, setIsAddingGame] = useState(false);

  // Category creation state
  const [isCreatingCategory, setIsCreatingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [categoryCreateStatus, setCategoryCreateStatus] = useState<AsyncStatus>('idle');
  const [categoryCreateError, setCategoryCreateError] = useState<string | null>(null);
  const newCategoryInputRef = useRef<HTMLInputElement | null>(null);

  // Category rename state
  const [renamingCategoryId, setRenamingCategoryId] = useState<string | null>(null);
  const [renameCategoryDraft, setRenameCategoryDraft] = useState('');
  const [categoryRenameStatus, setCategoryRenameStatus] = useState<AsyncStatus>('idle');
  const [categoryRenameError, setCategoryRenameError] = useState<string | null>(null);

  // Category deletion confirmation state
  const [pendingDeleteCategoryId, setPendingDeleteCategoryId] = useState<string | null>(null);
  const [isDeletingCategory, setIsDeletingCategory] = useState(false);
  const [categoryDeleteError, setCategoryDeleteError] = useState<string | null>(null);

  // Refs for deterministic focus retention & lifecycle guards
  const categoryItemRefs = useRef(new Map<string, HTMLElement>());
  const categoryListContainerRef = useRef<HTMLDivElement | null>(null);
  const deleteTriggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pathItemRefs = useRef(new Map<string, HTMLElement>());
  const pathListContainerRef = useRef<HTMLDivElement | null>(null);
  const rescanWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rescanTokenRef = useRef(0);
  const reorderSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Record<SettingsTabId, HTMLElement | null>>({
    general: null,
    library: null,
    'save-editor': null,
    addons: null,
    updates: null,
    system: null,
    mascot: null,
    about: null,
  });

  const jumpToSection = useCallback((id: SettingsTabId) => {
    setActiveTab(id);
    sectionRefs.current[id]?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, []);

  const handleSettingsScroll = useCallback(() => {
    const container = scrollBodyRef.current;
    if (!container) return;
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 8) {
      setActiveTab('about');
      return;
    }
    let current: SettingsTabId = 'general';
    for (const tab of SETTINGS_TABS) {
      const el = sectionRefs.current[tab.id];
      if (el && el.offsetTop - container.offsetTop <= container.scrollTop + 32) {
        current = tab.id;
      }
    }
    setActiveTab(current);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (rescanWatchdogTimerRef.current) {
        clearTimeout(rescanWatchdogTimerRef.current);
        rescanWatchdogTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    if (api?.getAppVersion) {
      Promise.resolve(api.getAppVersion())
        .then((ver) => {
          if (active && isMountedRef.current && typeof ver === 'string') {
            setAppVersion(ver);
          }
        })
        .catch(() => {
          // Non-critical metadata fetch
        });
    }
    const loadLanguages = () => {
      if (!api?.getLanguageState) return;
      Promise.resolve(api.getLanguageState())
        .then((state) => {
          if (!active || !isMountedRef.current || !state) return;
          const items = sortLanguageOptions(state.builtIn, state.installed);
          if (items.length > 0) {
            setInstalledLanguages(items);
          }
        })
        .catch(() => {
          // Non-critical language list fetch
        });
    };

    loadLanguages();

    if (api?.getTranslationConfig) {
      Promise.resolve(api.getTranslationConfig())
        .then((status) => {
          if (active && isMountedRef.current && status) {
            setTranslationConfigStatus(status);
          }
        })
        .catch(() => {
          // Non-critical translation config hydration
        });
    }

    if (api?.getTranslationCacheStats) {
      Promise.resolve(api.getTranslationCacheStats())
        .then((stats) => {
          if (active && isMountedRef.current && stats) {
            setCacheStats(stats);
          }
        })
        .catch(() => {
          // Non-critical cache stats hydration
        });
    }

    const handleLangChanged = (e: Event) => {
      const code = (e as CustomEvent<{ code?: string }>).detail?.code;
      if (typeof code === 'string' && code.trim()) {
        setLanguage(code.trim());
      }
      loadLanguages();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener(LANGUAGE_CHANGED_EVENT, handleLangChanged);
    }

    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(LANGUAGE_CHANGED_EVENT, handleLangChanged);
      }
    };
  }, [isOpen, api]);

  useEffect(() => {
    if (isCreatingCategory) {
      newCategoryInputRef.current?.focus();
    }
  }, [isCreatingCategory]);

  const flattenedCategories = useMemo(() => flattenCategoryTree(categoryTree), [categoryTree]);

  const libraryPaths = config?.libraryPaths ?? [];
  const maxDepth = typeof config?.maxDepth === 'number' ? config.maxDepth : 5;
  const titleDisplayMode = config?.titleDisplayMode ?? 'metadata';
  const displayProductCodes = Boolean(config?.displayProductCodes);
  const autoAllowLargeSaves = Boolean(config?.autoAllowLargeSaves);
  const autoLaunchValue =
    config?.autoLaunch === 'minimized' ? 'minimized' : config?.autoLaunch ? 'on' : 'off';
  const minimizeToTray = Boolean(config?.minimizeToTray);
  const exposeBetaOptions = Boolean(config?.exposeBetaOptions);

  // --- Handlers: General / Interface ---

  const handleThemeChange = (nextTheme: string) => {
    const resolved = applyTheme(nextTheme, resolvedStorage);
    setTheme(resolved);
    showToast('Theme updated');
  };

  const handleLanguageChange = (nextLang: string) => {
    setLanguage(nextLang);
    resolvedStorage?.setItem('yumeshelf_lang', nextLang);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('yumeshelf:language-changed', { detail: { code: nextLang } })
      );
    }
    showToast('Language updated');
  };

  const handleLocationDisplayModeChange = (nextMode: 'parent' | 'full') => {
    resolvedStorage?.setItem('yumeshelf_location_display_mode', nextMode);
    store.setLocationDisplayMode(nextMode);
    const snapshot = store.getSnapshot();
    store.setAllGames(
      annotateGamesForDisplay(
        [...snapshot.allGames],
        snapshot.currentLibraryConfig ?? '',
        nextMode
      )
    );
    showToast('Location display updated');
  };

  const handleUpdateDisplayConfig = async (updates: {
    titleDisplayMode?: 'metadata' | 'legacy_folder';
    displayProductCodes?: boolean;
    autoAllowLargeSaves?: boolean;
  }) => {
    if (isUpdatingConfig) return;
    setIsUpdatingConfig(true);
    try {
      const updatedConfig = await api?.updateLibraryConfig?.(updates);
      const nextConfig: LibraryConfig = updatedConfig ?? {
        ...(config ?? {
          libraryPaths: [],
          libraryPath: '',
          maxDepth: 5,
          autoLaunch: false,
          minimizeToTray: false,
        }),
        ...updates,
      };
      store.setCurrentLibraryConfig(nextConfig);
      const rawGames = await api?.getGames?.();
      if (Array.isArray(rawGames)) {
        store.setAllGames(
          annotateGamesForDisplay(
            rawGames,
            nextConfig,
            store.getSnapshot().locationDisplayMode
          )
        );
      }
      showToast('Display settings updated');
    } catch (err) {
      console.error('[SettingsModal] Failed to update display config:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to update display settings');
    } finally {
      if (isMountedRef.current) {
        setIsUpdatingConfig(false);
      }
    }
  };

  const handleMaxDepthChange = async (nextDepth: number) => {
    if (isUpdatingConfig) return;
    setIsUpdatingConfig(true);
    try {
      const updatedConfig = await api?.updateLibraryConfig?.({ maxDepth: nextDepth });
      const nextConfig: LibraryConfig = updatedConfig ?? {
        ...(config ?? {
          libraryPaths: [],
          libraryPath: '',
          maxDepth: nextDepth,
          autoLaunch: false,
          minimizeToTray: false,
        }),
        maxDepth: nextDepth,
      };
      store.setCurrentLibraryConfig(nextConfig);
      showToast('Max scan depth updated');
    } catch (err) {
      console.error('[SettingsModal] Failed to update max depth:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to update max scan depth');
    } finally {
      if (isMountedRef.current) {
        setIsUpdatingConfig(false);
      }
    }
  };

  // --- Handlers: Library Paths & Rescan Watchdog ---

  const handleAddLibraryPath = async () => {
    if (isMutating || isScanning) return;
    let updatedConfig: LibraryConfig | null = null;
    setIsMutating(true);
    try {
      // 1. Native OS picker runs in Main process; returns null if cancelled
      updatedConfig = (await api?.addLibraryPath?.()) ?? null;
    } catch (err) {
      console.error('[SettingsModal] Failed to add library path:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to add library path');
      return;
    } finally {
      if (isMountedRef.current) setIsMutating(false);
    }

    if (!updatedConfig) return; // User cancelled OS picker; zero timer armed

    // 2. Arm watchdog timer & loading state strictly for subsequent scan
    setIsScanning(true);
    const token = ++rescanTokenRef.current;
    const timeoutMs =
      typeof rescanInactivityTimeoutMs === 'number'
        ? rescanInactivityTimeoutMs <= 0
          ? 0
          : rescanInactivityTimeoutMs
        : 30000;

    if (timeoutMs > 0) {
      rescanWatchdogTimerRef.current = setTimeout(() => {
        if (isMountedRef.current && rescanTokenRef.current === token) {
          setIsScanning(false);
          showToast('Library scan taking longer than expected. Continuing in background...');
        }
      }, timeoutMs);
    }

    try {
      const [games, checkedConfig] = await Promise.all([
        api?.getGames?.() ?? [],
        api?.checkConfig?.() ?? updatedConfig,
      ]);
      const resolvedConfig = checkedConfig ?? updatedConfig;
      if (rescanTokenRef.current === token) {
        store.setCurrentLibraryConfig(resolvedConfig);
        clearIconUrlCache();
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            resolvedConfig,
            store.getSnapshot().locationDisplayMode
          )
        );
        onLibraryPathsUpdated?.(resolvedConfig.libraryPaths);
      }
    } catch (err) {
      if (rescanTokenRef.current === token) {
        console.error('[SettingsModal] Library scan failed:', {
          error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
          stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        });
        showToast('Library scan failed');
      }
    } finally {
      if (rescanWatchdogTimerRef.current) {
        clearTimeout(rescanWatchdogTimerRef.current);
        rescanWatchdogTimerRef.current = null;
      }
      if (isMountedRef.current && rescanTokenRef.current === token) {
        setIsScanning(false);
      }
    }
  };

  const handleRemovePath = async (pathToRemove: string) => {
    if (isMutating || isScanning) return;
    setIsMutating(true);

    const currentPaths = config?.libraryPaths || [];
    const idx = currentPaths.indexOf(pathToRemove);
    const neighbor = currentPaths[idx + 1] ?? currentPaths[idx - 1] ?? null;

    try {
      const updatedConfig = await api?.removeLibraryPath?.(pathToRemove);
      if (updatedConfig) {
        if (isMountedRef.current) {
          if (neighbor && pathItemRefs.current.get(neighbor)) {
            pathItemRefs.current.get(neighbor)?.focus();
          } else {
            pathListContainerRef.current?.focus();
          }
        }
        const [games, tree] = await Promise.all([
          api?.getGames?.() ?? [],
          api?.getCategoryTree?.() ?? [],
        ]);
        store.setCurrentLibraryConfig(updatedConfig);
        store.setCategoryTree(tree);
        clearIconUrlCache();
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            updatedConfig,
            store.getSnapshot().locationDisplayMode
          )
        );
        onLibraryPathsUpdated?.(updatedConfig.libraryPaths);
      }
    } catch (err) {
      console.error('[SettingsModal] Failed to remove library path:', {
        pathToRemove: sanitizeUserPaths(pathToRemove),
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to remove library path');
    } finally {
      if (isMountedRef.current) {
        setIsMutating(false);
      }
    }
  };

  const handleChangePath = async (pathToChange: string) => {
    if (isMutating || isScanning) return;
    setIsMutating(true);
    try {
      const updatedConfig = await api?.changeLibraryPath?.(pathToChange);
      if (updatedConfig) {
        const [games, tree] = await Promise.all([
          api?.getGames?.() ?? [],
          api?.getCategoryTree?.() ?? [],
        ]);
        store.setCurrentLibraryConfig(updatedConfig);
        store.setCategoryTree(tree);
        clearIconUrlCache();
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            updatedConfig,
            store.getSnapshot().locationDisplayMode
          )
        );
        onLibraryPathsUpdated?.(updatedConfig.libraryPaths);
      }
    } catch (err) {
      console.error('[SettingsModal] Failed to change library path:', {
        pathToChange: sanitizeUserPaths(pathToChange),
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to change library path');
    } finally {
      if (isMountedRef.current) {
        setIsMutating(false);
      }
    }
  };

  const handleReorderPaths = async (newPaths: string[]): Promise<void> => {
    if (isMutating || isScanning) {
      throw new Error('Cannot reorder library paths while another operation is in progress');
    }
    setIsMutating(true);
    const seq = ++reorderSeqRef.current;
    try {
      const updatedConfig = await api?.updateLibraryConfig?.({ libraryPaths: newPaths });
      const latestConfig = store.getSnapshot().currentLibraryConfig;
      if (seq === reorderSeqRef.current) {
        const nextConfig =
          updatedConfig ?? (latestConfig ? { ...latestConfig, libraryPaths: newPaths } : null);
        if (nextConfig) {
          store.setCurrentLibraryConfig(nextConfig);
          onLibraryPathsUpdated?.(nextConfig.libraryPaths);
        }
      }
    } finally {
      if (isMountedRef.current) {
        setIsMutating(false);
      }
    }
  };

  const handleAddManualGame = async () => {
    if (isMutating || isScanning) return;
    setIsMutating(true);
    setIsAddingGame(true);
    try {
      const res = await api?.addManualGame?.();
      if (!res || res.canceled) return;
      if (!res.ok) {
        const sanitized = res.error ? sanitizeUserPaths(String(res.error)) : 'Failed to add game';
        console.error('[SettingsModal] Failed to add manual game:', { error: sanitized });
        showToast(sanitized);
        return;
      }
      const games = await api?.getGames?.();
      const snapshot = store.getSnapshot();
      if (Array.isArray(games)) {
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            snapshot.currentLibraryConfig ?? '',
            snapshot.locationDisplayMode
          )
        );
      }
      showToast('Game added to library');
    } catch (err) {
      console.error('[SettingsModal] Failed to add manual game:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to add game');
    } finally {
      if (isMountedRef.current) {
        setIsAddingGame(false);
        setIsMutating(false);
      }
    }
  };

  // --- Handlers: Categories ---

  const validateCategoryName = (rawName: string, excludeId?: string): string | null => {
    const trimmed = rawName.trim();
    if (!trimmed) {
      return 'Category name cannot be empty';
    }
    const lower = trimmed.toLowerCase();
    const isDuplicate = flattenedCategories.some(
      (cat) => cat.id !== excludeId && cat.name.trim().toLowerCase() === lower
    );
    if (isDuplicate) {
      return 'A category with this name already exists';
    }
    return null;
  };

  const handleCreateCategorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (categoryCreateStatus === 'submitting') return;

    const validationError = validateCategoryName(newCategoryName);
    if (validationError) {
      setCategoryCreateError(validationError);
      setCategoryCreateStatus('error');
      showToast(validationError);
      return;
    }

    setCategoryCreateStatus('submitting');
    setCategoryCreateError(null);
    const trimmedName = newCategoryName.trim();

    try {
      const res = await api?.createCategory?.({ name: trimmedName });
      if (!res?.ok) {
        const reason = sanitizeUserPaths(res?.reason || res?.error || 'Failed to create category');
        if (isMountedRef.current) {
          setCategoryCreateStatus('error');
          setCategoryCreateError(reason);
        }
        showToast(reason);
        return;
      }
      const updatedTree = res.tree ?? res.categoryTree;
      if (Array.isArray(updatedTree)) {
        store.setCategoryTree(updatedTree);
        onCategoryTreeUpdated?.(updatedTree);
      }
      if (isMountedRef.current) {
        setCategoryCreateStatus('success');
        setNewCategoryName('');
        setIsCreatingCategory(false);
      }
      showToast('Category created');
    } catch (err) {
      const reason = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
      console.error('[SettingsModal] Failed to create category:', {
        error: reason,
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      if (isMountedRef.current) {
        setCategoryCreateStatus('error');
        setCategoryCreateError(reason || 'Failed to create category');
      }
      showToast(reason || 'Failed to create category');
    }
  };

  const handleRenameCategorySubmit = async (e: React.FormEvent, categoryId: string) => {
    e.preventDefault();
    if (categoryRenameStatus === 'submitting') return;

    const validationError = validateCategoryName(renameCategoryDraft, categoryId);
    if (validationError) {
      setCategoryRenameError(validationError);
      setCategoryRenameStatus('error');
      showToast(validationError);
      return;
    }

    setCategoryRenameStatus('submitting');
    setCategoryRenameError(null);
    const trimmedName = renameCategoryDraft.trim();

    try {
      const res = await api?.renameCategory?.({ categoryId, name: trimmedName });
      if (!res?.ok) {
        const reason = sanitizeUserPaths(res?.reason || res?.error || 'Failed to rename category');
        if (isMountedRef.current) {
          setCategoryRenameStatus('error');
          setCategoryRenameError(reason);
        }
        showToast(reason);
        return;
      }
      const updatedTree = res.tree ?? res.categoryTree;
      if (Array.isArray(updatedTree)) {
        store.setCategoryTree(updatedTree);
        onCategoryTreeUpdated?.(updatedTree);
      }
      if (isMountedRef.current) {
        setCategoryRenameStatus('success');
        setRenamingCategoryId(null);
        setRenameCategoryDraft('');
      }
      showToast('Category renamed');
    } catch (err) {
      const reason = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
      console.error('[SettingsModal] Failed to rename category:', {
        categoryId,
        error: reason,
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      if (isMountedRef.current) {
        setCategoryRenameStatus('error');
        setCategoryRenameError(reason || 'Failed to rename category');
      }
      showToast(reason || 'Failed to rename category');
    }
  };

  const handleRequestDeleteCategory = (categoryId: string) => {
    setPendingDeleteCategoryId(categoryId);
    setCategoryDeleteError(null);
  };

  const handleCancelDeleteCategory = (categoryId: string) => {
    if (isDeletingCategory) return;
    setPendingDeleteCategoryId(null);
    setCategoryDeleteError(null);
    // Restore focus to delete trigger button that opened prompt
    deleteTriggerRefs.current.get(categoryId)?.focus();
  };

  const handleConfirmDeleteCategory = async (categoryId: string, index: number) => {
    if (isDeletingCategory) return;
    setIsDeletingCategory(true);
    setCategoryDeleteError(null);

    // Resolve adjacent surviving category before deletion mutation
    const survivingCategory = flattenedCategories[index + 1] ?? flattenedCategories[index - 1];

    try {
      const res = await api?.deleteCategory?.(categoryId);
      if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to delete category');
      }
      const updatedTree = res?.tree ?? res?.categoryTree;
      if (updatedTree) {
        store.setCategoryTree(updatedTree);
        onCategoryTreeUpdated?.(updatedTree);
      }
      setPendingDeleteCategoryId(null);
      // Symmetrical focus handoff to adjacent surviving row or container fallback
      queueMicrotask(() => {
        if (survivingCategory && categoryItemRefs.current.get(survivingCategory.id)) {
          categoryItemRefs.current.get(survivingCategory.id)?.focus();
        } else {
          categoryListContainerRef.current?.focus();
        }
      });
    } catch (err) {
      console.error('[SettingsModal] Failed to delete category:', {
        categoryId,
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      setCategoryDeleteError(
        sanitizeUserPaths(err instanceof Error ? err.message : 'Failed to delete category')
      );
    } finally {
      setIsDeletingCategory(false);
    }
  };

  // --- Handlers: Updates & System / Mascot ---

  const handleAppUpdateModeChange = async (nextMode: string) => {
    if (typeof api?.updateLibraryConfig !== 'function') {
      if (isMountedRef.current) {
        showToast('Failed to update app update preference');
      }
      return;
    }
    const mode = nextMode as AppUpdatesMode;
    const seq = ++appUpdateSeqRef.current;
    appUpdateInFlightRef.current = true;
    setAppUpdateMode(mode);
    try {
      const updatedConfig = await api.updateLibraryConfig({ appUpdatesMode: mode });
      if (seq !== appUpdateSeqRef.current) return;
      const latestConfig = store.getSnapshot().currentLibraryConfig;
      const resolvedConfig =
        updatedConfig ?? (latestConfig ? { ...latestConfig, appUpdatesMode: mode } : null);
      if (resolvedConfig) {
        store.setCurrentLibraryConfig(resolvedConfig);
      }
      if (isMountedRef.current) {
        showToast('App update preference saved');
      }
    } catch (err) {
      if (seq !== appUpdateSeqRef.current) return;
      console.error('[SettingsModal] Failed to update app update preference:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
      });
      if (isMountedRef.current) {
        setAppUpdateMode(store.getSnapshot().currentLibraryConfig?.appUpdatesMode ?? 'notify');
        showToast('Failed to update app update preference');
      }
    } finally {
      if (seq === appUpdateSeqRef.current) {
        appUpdateInFlightRef.current = false;
      }
    }
  };

  const handleLangPackUpdateModeChange = async (nextMode: string) => {
    if (typeof api?.updateLibraryConfig !== 'function') {
      if (isMountedRef.current) {
        showToast('Failed to update language pack update preference');
      }
      return;
    }
    const mode = nextMode as LanguagePackUpdatesMode;
    const seq = ++langPackUpdateSeqRef.current;
    langPackUpdateInFlightRef.current = true;
    setLangPackUpdateMode(mode);
    try {
      const updatedConfig = await api.updateLibraryConfig({ languagePackUpdatesMode: mode });
      if (seq !== langPackUpdateSeqRef.current) return;
      const latestConfig = store.getSnapshot().currentLibraryConfig;
      const resolvedConfig =
        updatedConfig ??
        (latestConfig ? { ...latestConfig, languagePackUpdatesMode: mode } : null);
      if (resolvedConfig) {
        store.setCurrentLibraryConfig(resolvedConfig);
      }
      if (isMountedRef.current) {
        showToast('Language pack update preference saved');
      }
    } catch (err) {
      if (seq !== langPackUpdateSeqRef.current) return;
      console.error('[SettingsModal] Failed to update language pack update preference:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
      });
      if (isMountedRef.current) {
        setLangPackUpdateMode(
          store.getSnapshot().currentLibraryConfig?.languagePackUpdatesMode ?? 'automatic'
        );
        showToast('Failed to update language pack update preference');
      }
    } finally {
      if (seq === langPackUpdateSeqRef.current) {
        langPackUpdateInFlightRef.current = false;
      }
    }
  };

  const handleCheckForAppUpdate = useCallback(async () => {
    if (isCheckingAppUpdateRef.current) return;
    if (typeof api?.checkForAppUpdate !== 'function') {
      setAppUpdateCheckStatus({ kind: 'error' });
      return;
    }

    isCheckingAppUpdateRef.current = true;
    setAppUpdateCheckStatus({ kind: 'checking' });

    try {
      const result = await api.checkForAppUpdate();
      if (!isMountedRef.current) return;

      if (!result) {
        setAppUpdateCheckStatus({ kind: 'error' });
        return;
      }

      if (result.available) {
        setAppUpdateCheckStatus({
          kind: 'available',
          version: String(result.version || '').trim(),
        });
        return;
      }

      if (result.offline) {
        setAppUpdateCheckStatus({ kind: 'offline' });
        return;
      }

      const fallbackReason = String(result.fallbackReason || '');
      if (
        fallbackReason === 'unsupported-platform' ||
        fallbackReason === 'not-packaged' ||
        fallbackReason === 'manual-installer-required'
      ) {
        setAppUpdateCheckStatus({ kind: 'unsupported', reason: fallbackReason });
        return;
      }

      if (result.error || result.timedOut || fallbackReason === 'error') {
        setAppUpdateCheckStatus({ kind: 'error' });
        return;
      }

      setAppUpdateCheckStatus({ kind: 'up-to-date' });
    } catch {
      if (isMountedRef.current) {
        setAppUpdateCheckStatus({ kind: 'error' });
      }
    } finally {
      isCheckingAppUpdateRef.current = false;
    }
  }, [api]);

  const handleOpenAppUpdateDownloadPage = useCallback(() => {
    void api?.openAppUpdateDownloadPage?.();
  }, [api]);

  const handleAutoLaunchChange = async (value: string) => {
    const nextAutoLaunch: boolean | 'minimized' =
      value === 'minimized' ? 'minimized' : value === 'on';
    try {
      await api?.setAutoLaunch?.(nextAutoLaunch);
      const updatedConfig = await api?.updateLibraryConfig?.({ autoLaunch: nextAutoLaunch });
      if (updatedConfig) {
        store.setCurrentLibraryConfig(updatedConfig);
      }
      showToast('Startup setting updated');
    } catch (err) {
      console.error('[SettingsModal] Failed to update auto-launch:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
      });
      showToast('Failed to update startup setting');
    }
  };

  const handleMinimizeToTrayChange = async (enabled: boolean) => {
    try {
      api?.setMinimizeToTray?.(enabled);
      const updatedConfig = await api?.updateLibraryConfig?.({ minimizeToTray: enabled });
      if (updatedConfig) {
        store.setCurrentLibraryConfig(updatedConfig);
      }
      showToast('Tray setting updated');
    } catch (err) {
      console.error('[SettingsModal] Failed to update minimize to tray:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
      });
      showToast('Failed to update tray setting');
    }
  };

  const handleExposeBetaChange = async (enabled: boolean) => {
    try {
      const updatedConfig = await api?.updateLibraryConfig?.({ exposeBetaOptions: enabled });
      if (updatedConfig) {
        store.setCurrentLibraryConfig(updatedConfig);
      }
      showToast('Beta options setting updated');
    } catch (err) {
      console.error('[SettingsModal] Failed to update beta options:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
      });
      showToast('Failed to update beta options');
    }
  };

  const patchAddonConfig = async (
    patch: Partial<LibraryConfig>,
    successMessage: string,
    failureMessage: string,
    logContext: string
  ) => {
    if (isUpdatingConfigRef.current) return;
    if (!api?.updateLibraryConfig) {
      showToast(failureMessage);
      return;
    }

    isUpdatingConfigRef.current = true;
    setIsUpdatingConfig(true);
    try {
      const nextConfig = await api.updateLibraryConfig(patch);
      const freshConfig = store.getSnapshot().currentLibraryConfig;
      if (nextConfig) {
        store.setCurrentLibraryConfig(nextConfig);
      } else if (freshConfig !== null) {
        store.setCurrentLibraryConfig({ ...freshConfig, ...patch });
      }
      showToast(successMessage);
    } catch (err) {
      console.error(`[SettingsModal] Failed to update ${logContext}:`, {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
      });
      showToast(failureMessage);
    } finally {
      isUpdatingConfigRef.current = false;
      if (isMountedRef.current) {
        setIsUpdatingConfig(false);
      }
    }
  };

  const handleAddonCleanOnExitModeChange = (nextMode: AddonCleanOnExitGlobalMode) =>
    patchAddonConfig(
      { addonCleanOnExitMode: nextMode },
      strings.settings_addons_clean_on_exit_updated,
      strings.settings_addons_clean_on_exit_update_failed,
      'addon clean-on-exit mode'
    );

  const handleMarketplaceAutoFilterByEngineChange = (enabled: boolean) =>
    patchAddonConfig(
      { addonMarketplaceAutoFilterByEngine: enabled },
      strings.settings_addons_preference_updated || 'Add-on preference updated.',
      strings.settings_addons_preference_update_failed || 'Failed to update add-on preference.',
      'addon marketplace auto-filter setting'
    );

  const handleShowIncompatibleByDefaultChange = (enabled: boolean) =>
    patchAddonConfig(
      { addonShowIncompatibleByDefault: enabled },
      strings.settings_addons_preference_updated || 'Add-on preference updated.',
      strings.settings_addons_preference_update_failed || 'Failed to update add-on preference.',
      'addon show-incompatible default setting'
    );

  const persistStandaloneMascotSetting = (key: string, value: string) => {
    if (!resolvedStorage) return;
    try {
      resolvedStorage.setItem(key, value);
    } catch (err) {
      console.warn('[SettingsModal] Failed to persist mascot setting:', {
        key,
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
    }
  };

  const updateMascotPreferences = (patch: MascotPreferencesPatch) => {
    const nextShow = patch.show ?? mascotShow;
    const nextScale =
      patch.scale !== undefined ? normalizeMascotScale(patch.scale, mascotScale) : mascotScale;
    const nextSound =
      patch.sound !== undefined ? normalizeMascotSound(patch.sound) : mascotSound;
    const nextVolume =
      patch.volume !== undefined ? normalizeMascotVolume(patch.volume, mascotVolume) : mascotVolume;
    const nextHideAndSeek: HideAndSeekMode =
      patch.hideAndSeek !== undefined
        ? normalizeHideAndSeekMode(patch.hideAndSeek)
        : hideAndSeek;

    if (mascot) {
      mascot.updatePreferences(patch);
    } else {
      setStandaloneMascotPrefs({
        show: nextShow,
        scale: nextScale,
        sound: nextSound,
        volume: nextVolume,
        hideAndSeek: nextHideAndSeek,
      });

      if (patch.show !== undefined) {
        persistStandaloneMascotSetting(MASCOT_STORAGE_KEYS.show, nextShow ? 'on' : 'off');
      }
      if (patch.scale !== undefined) {
        persistStandaloneMascotSetting(MASCOT_STORAGE_KEYS.scale, String(nextScale));
      }
      if (patch.sound !== undefined) {
        persistStandaloneMascotSetting(MASCOT_STORAGE_KEYS.sound, nextSound);
      }
      if (patch.volume !== undefined) {
        persistStandaloneMascotSetting(MASCOT_STORAGE_KEYS.volume, String(nextVolume));
      }
      if (patch.hideAndSeek !== undefined) {
        persistStandaloneMascotSetting(MASCOT_STORAGE_KEYS.hideAndSeek, nextHideAndSeek);
      }
    }

    onMascotSettingsChanged?.({
      show: nextShow,
      scale: nextScale,
      sound: nextSound,
      volume: nextVolume,
    });
  };

  // --- Handlers: Save Editor Translation & Cache ---

  const handleSaveTranslationConfig = async (
    payload: UpdateSaveEditorTranslationConfigPayload
  ): Promise<SaveEditorTranslationConfigStatus> => {
    if (!api?.updateTranslationConfig) {
      throw new Error('Translation configuration API is unavailable.');
    }
    const nextStatus = await api.updateTranslationConfig(payload);
    if (isMountedRef.current && nextStatus) {
      setTranslationConfigStatus(nextStatus);
    }
    return nextStatus;
  };

  const handleTestTranslationProvider = async (
    payload: TestSaveEditorTranslationPayload
  ): Promise<TestSaveEditorTranslationResult> => {
    if (!api?.testTranslationProvider) {
      throw new Error('Translation test API is unavailable.');
    }
    return api.testTranslationProvider(payload);
  };

  const handleClearTranslationCache = async (): Promise<{
    ok: boolean;
    clearedEntries?: number;
    error?: string;
  }> => {
    if (!api?.clearTranslationCache) {
      return { ok: false, error: 'Translation cache API is unavailable.' };
    }
    const result = await api.clearTranslationCache();
    if (result?.ok && api.getTranslationCacheStats) {
      try {
        const nextStats = await api.getTranslationCacheStats();
        if (isMountedRef.current && nextStats) {
          setCacheStats(nextStats);
        }
      } catch {
        // Non-critical stats refresh
      }
    }
    return result;
  };

  const handleOpenDiscord = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    if (api?.openExternalUrl) {
      void Promise.resolve(api.openExternalUrl(DISCORD_INVITE_URL)).catch((err) => {
        console.warn('[SettingsModal] Failed to open Discord invite URL:', {
          url: sanitizeUserPaths(DISCORD_INVITE_URL),
          error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
          stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        });
      });
    }
  };

  const handleRequestClose = useCallback(() => {
    if (isSaveEditorDirty) {
      setShowUnsavedPrompt(true);
      return;
    }
    onClose();
  }, [isSaveEditorDirty, onClose]);

  const handleKeepEditing = useCallback(() => {
    setShowUnsavedPrompt(false);
  }, []);

  const handleDiscardAndClose = useCallback(() => {
    setShowUnsavedPrompt(false);
    setIsSaveEditorDirty(false);
    onClose();
  }, [onClose]);

  return (
    <>
    <Modal
      isOpen={isOpen}
      onClose={handleRequestClose}
      modalType="settings"
      id="settings-modal"
      className="settings-overlay"
      panelClassName="settings-panel"
      fallbackFocusRef={fallbackFocusRef}
      allowMaximize
      maximizeKey="settings"
    >
      <Modal.Header title={strings.settings || 'Settings'} className="settings-header" />

      <div className="settings-shell">
        <nav
          className="settings-sidebar"
          role="tablist"
          aria-orientation="vertical"
          aria-label="Settings sections"
        >
          {SETTINGS_TABS.map((tab) => {
            const isSelected = activeTab === tab.id;
            const tabLabel =
              tab.id === 'general'
                ? strings.settings_tab_general || tab.label
                : tab.id === 'library'
                  ? exposeBetaOptions
                    ? strings.settings_tab_library || tab.label
                    : strings.settings_tab_library_only || 'Library'
                  : tab.id === 'save-editor'
                    ? strings.settings_tab_save_editor || tab.label
                    : tab.id === 'addons'
                      ? strings.settings_tab_addons || tab.label
                      : tab.id === 'updates'
                      ? strings.settings_tab_updates || tab.label
                      : tab.id === 'system'
                        ? strings.settings_tab_system_only || 'System'
                        : tab.id === 'mascot'
                          ? strings.settings_tab_mascot || 'Yume-chan'
                          : strings.settings_tab_about || 'About';
            return (
              <button
                key={tab.id}
                id={`settings-tab-${tab.id}`}
                type="button"
                role="tab"
                className={`settings-nav-btn${isSelected ? ' active' : ''}`}
                aria-selected={isSelected}
                aria-controls={`settings-panel-${tab.id}`}
                onClick={() => jumpToSection(tab.id)}
              >
                <SettingsSidebarIcon tabId={tab.id} />
                <span>{tabLabel}</span>
              </button>
            );
          })}
          <a
            href={DISCORD_INVITE_URL}
            className="settings-discord-link"
            onClick={handleOpenDiscord}
            target="_blank"
            rel="noopener noreferrer"
          >
            join our discord!
          </a>
        </nav>

        <Modal.Body className="settings-body">
          <div
            ref={scrollBodyRef}
            className="settings-scroll-body"
            onScroll={handleSettingsScroll}
          >
            <section
              ref={(el) => {
                sectionRefs.current.general = el;
              }}
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="general" />
                <span>{strings.settings_tab_general || 'General'}</span>
              </h3>
              <SettingsGeneralTab
                language={language}
                strings={strings}
                theme={theme}
                installedLanguages={installedLanguages}
                onThemeChange={handleThemeChange}
                onLanguageChange={handleLanguageChange}
                onOpenLanguagePack={onOpenLanguagePack}
              />
            </section>

            <div className="favorites-separator-container settings-section-separator" aria-hidden="true">
              <div className="favorites-separator" />
            </div>

            <section
              ref={(el) => {
                sectionRefs.current.system = el;
              }}
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="system" />
                <span>{strings.settings_tab_system_only || 'System'}</span>
              </h3>
              <SettingsSystemTab
                language={language}
                strings={strings}
                autoLaunchValue={autoLaunchValue}
                minimizeToTray={minimizeToTray}
                exposeBetaOptions={exposeBetaOptions}
                onAutoLaunchChange={(value) => void handleAutoLaunchChange(value)}
                onMinimizeToTrayChange={(enabled) => void handleMinimizeToTrayChange(enabled)}
                onExposeBetaChange={(enabled) => void handleExposeBetaChange(enabled)}
              />
            </section>

            <div className="favorites-separator-container settings-section-separator" aria-hidden="true">
              <div className="favorites-separator" />
            </div>

            <section
              ref={(el) => {
                sectionRefs.current.library = el;
              }}
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="library" />
                <span>
                  {exposeBetaOptions
                    ? strings.settings_tab_library || 'Library & Categories'
                    : strings.settings_tab_library_only || 'Library'}
                </span>
              </h3>
              <SettingsLibraryTab
                language={language}
                strings={strings}
                electronAPI={api}
                libraryPaths={libraryPaths}
                folderAliases={config?.folderAliases}
                targetPlatform={targetPlatform}
                exposeBetaOptions={exposeBetaOptions}
                locationDisplayMode={locationDisplayMode}
                titleDisplayMode={titleDisplayMode}
                displayProductCodes={displayProductCodes}
                maxDepth={maxDepth}
                isUpdatingConfig={isUpdatingConfig}
                onLocationDisplayModeChange={handleLocationDisplayModeChange}
                onUpdateDisplayConfig={(updates) => void handleUpdateDisplayConfig(updates)}
                onMaxDepthChange={(nextDepth) => void handleMaxDepthChange(nextDepth)}
                isMutating={isMutating}
                isScanning={isScanning}
                isAddingGame={isAddingGame}
                onAddLibraryPath={handleAddLibraryPath}
                onAddManualGame={handleAddManualGame}
                onOpenPath={(dirPath) => void api?.openPath?.(dirPath)}
                onChangePath={(dirPath) => void handleChangePath(dirPath)}
                onRemovePath={(dirPath) => void handleRemovePath(dirPath)}
                onReorderPaths={handleReorderPaths}
                onShowToast={showToast}
                pathListContainerRef={pathListContainerRef}
                pathItemRefs={pathItemRefs}
                flattenedCategories={flattenedCategories}
                isCreatingCategory={isCreatingCategory}
                newCategoryName={newCategoryName}
                categoryCreateStatus={categoryCreateStatus}
                categoryCreateError={categoryCreateError}
                newCategoryInputRef={newCategoryInputRef}
                onStartCreateCategory={() => {
                  setIsCreatingCategory(true);
                  setCategoryCreateError(null);
                  setCategoryCreateStatus('idle');
                }}
                onCancelCreateCategory={() => {
                  setIsCreatingCategory(false);
                  setNewCategoryName('');
                  setCategoryCreateError(null);
                  setCategoryCreateStatus('idle');
                }}
                onNewCategoryNameChange={(name) => {
                  setNewCategoryName(name);
                  if (categoryCreateError) setCategoryCreateError(null);
                }}
                onCreateCategorySubmit={handleCreateCategorySubmit}
                renamingCategoryId={renamingCategoryId}
                renameCategoryDraft={renameCategoryDraft}
                categoryRenameStatus={categoryRenameStatus}
                categoryRenameError={categoryRenameError}
                onStartRenameCategory={(categoryId, currentName) => {
                  setRenamingCategoryId(categoryId);
                  setRenameCategoryDraft(currentName);
                  setCategoryRenameError(null);
                  setCategoryRenameStatus('idle');
                }}
                onCancelRenameCategory={() => {
                  setRenamingCategoryId(null);
                  setRenameCategoryDraft('');
                  setCategoryRenameError(null);
                  setCategoryRenameStatus('idle');
                }}
                onRenameCategoryDraftChange={(draft) => {
                  setRenameCategoryDraft(draft);
                  if (categoryRenameError) setCategoryRenameError(null);
                }}
                onRenameCategorySubmit={handleRenameCategorySubmit}
                pendingDeleteCategoryId={pendingDeleteCategoryId}
                isDeletingCategory={isDeletingCategory}
                categoryDeleteError={categoryDeleteError}
                onRequestDeleteCategory={handleRequestDeleteCategory}
                onCancelDeleteCategory={handleCancelDeleteCategory}
                onConfirmDeleteCategory={handleConfirmDeleteCategory}
                categoryListContainerRef={categoryListContainerRef}
                categoryItemRefs={categoryItemRefs}
                deleteTriggerRefs={deleteTriggerRefs}
              />
            </section>

            <div className="favorites-separator-container settings-section-separator" aria-hidden="true">
              <div className="favorites-separator" />
            </div>

            <section
              ref={(el) => {
                sectionRefs.current['save-editor'] = el;
              }}
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="save-editor" />
                <span>{strings.settings_tab_save_editor || 'Save Editor'}</span>
              </h3>
              <SettingsSaveEditorTab
                strings={strings}
                uiLanguage={language}
                isOpen={isOpen}
                electronAPI={api}
                autoAllowLargeSaves={autoAllowLargeSaves}
                isUpdatingConfig={isUpdatingConfig}
                translationConfigStatus={translationConfigStatus}
                cacheStats={cacheStats}
                onUpdateDisplayConfig={(updates) => void handleUpdateDisplayConfig(updates)}
                onSaveTranslationConfig={handleSaveTranslationConfig}
                onTestTranslationProvider={handleTestTranslationProvider}
                onClearTranslationCache={handleClearTranslationCache}
                onShowToast={showToast}
                onDirtyChange={setIsSaveEditorDirty}
              />
            </section>

            <div className="favorites-separator-container settings-section-separator" aria-hidden="true">
              <div className="favorites-separator" />
            </div>

            <section
              ref={(el) => {
                sectionRefs.current.addons = el;
              }}
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="addons" />
                <span>{strings.settings_tab_addons || 'Add-ons'}</span>
              </h3>
              <SettingsAddonsTab
                strings={strings}
                addonCleanOnExitMode={config?.addonCleanOnExitMode ?? 'default'}
                marketplaceAutoFilterByEngine={Boolean(config?.addonMarketplaceAutoFilterByEngine)}
                showIncompatibleByDefault={Boolean(config?.addonShowIncompatibleByDefault)}
                isUpdatingConfig={isUpdatingConfig}
                onAddonCleanOnExitModeChange={(nextMode) =>
                  void handleAddonCleanOnExitModeChange(nextMode)
                }
                onMarketplaceAutoFilterByEngineChange={(enabled) =>
                  void handleMarketplaceAutoFilterByEngineChange(enabled)
                }
                onShowIncompatibleByDefaultChange={(enabled) =>
                  void handleShowIncompatibleByDefaultChange(enabled)
                }
                onOpenAddonsManager={onOpenAddonsManager}
              />
            </section>

            <div className="favorites-separator-container settings-section-separator" aria-hidden="true">
              <div className="favorites-separator" />
            </div>

            <section
              ref={(el) => {
                sectionRefs.current.mascot = el;
              }}
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="mascot" />
                <span>{strings.settings_tab_mascot || 'Yume-chan'}</span>
              </h3>
              <SettingsMascotTab
                language={language}
                strings={strings}
                mascotShow={mascotShow}
                hideAndSeek={hideAndSeek}
                mascotScale={mascotScale}
                mascotSound={mascotSound}
                mascotVolume={mascotVolume}
                onUpdateMascotPreferences={updateMascotPreferences}
              />
            </section>

            <div className="favorites-separator-container settings-section-separator" aria-hidden="true">
              <div className="favorites-separator" />
            </div>

            <section
              ref={(el) => {
                sectionRefs.current.updates = el;
              }}
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="updates" />
                <span>{strings.settings_tab_updates || 'Updates'}</span>
              </h3>
              <SettingsUpdatesTab
                language={language}
                strings={strings}
                appUpdateMode={appUpdateMode}
                langPackUpdateMode={langPackUpdateMode}
                onAppUpdateModeChange={(nextMode) => void handleAppUpdateModeChange(nextMode)}
                onLangPackUpdateModeChange={(nextMode) =>
                  void handleLangPackUpdateModeChange(nextMode)
                }
                appUpdateCheckStatus={appUpdateCheckStatus}
                onCheckForAppUpdate={handleCheckForAppUpdate}
                onOpenAppUpdateDownloadPage={handleOpenAppUpdateDownloadPage}
              />
            </section>

            <div className="favorites-separator-container settings-section-separator" aria-hidden="true">
              <div className="favorites-separator" />
            </div>

            <section
              ref={(el) => {
                sectionRefs.current.about = el;
              }}
              id="settings-panel-about"
              role="tabpanel"
              aria-labelledby="settings-tab-about"
              className="settings-section-block"
            >
              <h3 className="settings-section-heading">
                <SettingsSidebarIcon tabId="about" />
                <span>{strings.about_modal_title || 'About & Credits'}</span>
              </h3>
              <AboutContent electronAPI={api} version={appVersion} />
            </section>
          </div>
        </Modal.Body>
      </div>
    </Modal>
    <Modal
      isOpen={showUnsavedPrompt}
      onClose={handleKeepEditing}
      title={strings.save_editor_unsaved_title || 'Unsaved Changes'}
      fallbackFocusRef={fallbackFocusRef}
    >
      <Modal.Header>{strings.save_editor_unsaved_title || 'Unsaved Changes'}</Modal.Header>
      <Modal.Body>
        <p>
          {strings.setting_save_editor_unsaved_confirm ||
            'You have unsaved Save Editor translation changes. Discard them and close Settings?'}
        </p>
      </Modal.Body>
      <Modal.Footer>
        <button type="button" className="secondary-btn" onClick={handleKeepEditing}>
          {strings.setting_save_editor_keep_editing || 'Keep Editing'}
        </button>
        <button type="button" className="danger-btn" onClick={handleDiscardAndClose}>
          {strings.setting_save_editor_discard_and_close || 'Discard & Close'}
        </button>
      </Modal.Footer>
    </Modal>
    </>
  );
}
