import React, { useCallback, useMemo, useState } from 'react';
import type {
  FolderSection as FolderSectionModel,
  LibrarySectionsProjection,
} from '../library/library-sections';
import type { LibraryViewItem } from '../library-stacks';
import { useStableItemIds } from '../hooks/useStableItemIds';
import type { UiStorageAdapter } from '../state/ui-runtime-state';
import {
  readVersionedStringList,
  writeVersionedStringList,
} from '../state/versioned-string-list';
import { FolderAccordionToolbar } from './FolderAccordionToolbar';
import { FolderSection } from './FolderSection';

const COLLAPSED_FOLDERS_STORAGE_KEY = 'yumeshelf_collapsed_folders';
const LOG_PREFIX = '[FolderAccordion]';

const defaultStorage: UiStorageAdapter =
  typeof localStorage !== 'undefined'
    ? localStorage
    : {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      };

function readCollapsedFolders(
  storage: UiStorageAdapter,
  nowProvider: () => number = Date.now
): Set<string> {
  return new Set(
    readVersionedStringList(
      storage,
      COLLAPSED_FOLDERS_STORAGE_KEY,
      {
        payloadField: 'collapsed',
        allowLegacyArray: false,
        warnOnNewerVersion: true,
        logPrefix: LOG_PREFIX,
      },
      nowProvider
    )
  );
}

function writeCollapsedFolders(nextSet: ReadonlySet<string>, storage: UiStorageAdapter): void {
  writeVersionedStringList(storage, COLLAPSED_FOLDERS_STORAGE_KEY, Array.from(nextSet), {
    payloadField: 'collapsed',
    logPrefix: LOG_PREFIX,
  });
}

export interface MascotGridSlot {
  readonly targetScope: 'fav' | string; // 'fav' or matching folder section.path
  readonly insertIndex: number;
  readonly renderCard: (sectionScope: string) => React.ReactNode;
}

export interface FolderAccordionProps {
  readonly projection: LibrarySectionsProjection;
  readonly storage?: UiStorageAdapter;
  readonly nowProvider?: () => number;
  readonly renderItem: (item: LibraryViewItem, sectionScope?: string) => React.ReactNode;
  readonly isFiltered?: boolean;
  readonly renderTitle?: (section: FolderSectionModel) => React.ReactNode;
  readonly renderEmptyFolder?: (section: FolderSectionModel) => React.ReactNode;
  readonly isDragActive?: boolean;
  readonly mascotSlot?: MascotGridSlot | null;
  readonly renderSectionContainer?: (
    containerId: string,
    itemIds: readonly string[],
    renderGrid: (droppableRef?: React.Ref<HTMLDivElement>, isOver?: boolean) => React.ReactNode,
    options?: { readonly disabled?: boolean }
  ) => React.ReactNode;
}

/**
 * Renders tab-scoped Favorites and collapsible folder sections with persistent collapse state.
 */
export const FolderAccordion: React.FC<FolderAccordionProps> = ({
  projection,
  storage,
  nowProvider = Date.now,
  renderItem,
  isFiltered = false,
  renderTitle,
  renderEmptyFolder,
  isDragActive = false,
  mascotSlot = null,
  renderSectionContainer,
}) => {
  const resolvedStorage = storage ?? defaultStorage;
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() =>
    readCollapsedFolders(resolvedStorage, nowProvider)
  );

  const handleToggleCollapse = useCallback(
    (folderPath: string) => {
      setCollapsedFolders((prev) => {
        const next = new Set(prev);
        if (next.has(folderPath)) {
          next.delete(folderPath);
        } else {
          next.add(folderPath);
        }
        writeCollapsedFolders(next, resolvedStorage);
        return next;
      });
    },
    [resolvedStorage]
  );

  const handleExpandAll = useCallback(() => {
    setCollapsedFolders(() => {
      const next = new Set<string>();
      writeCollapsedFolders(next, resolvedStorage);
      return next;
    });
  }, [resolvedStorage]);

  const handleCollapseAll = useCallback(() => {
    setCollapsedFolders(() => {
      const next = new Set<string>(
        (projection.folderSections ?? [])
          .filter((section) => section.isCollapsible)
          .map((section) => section.path)
      );
      writeCollapsedFolders(next, resolvedStorage);
      return next;
    });
  }, [projection.folderSections, resolvedStorage]);

  const favorites = projection.favoritesSection ?? [];
  const favItemIds = useStableItemIds(favorites, 'fav');
  const folderSections = projection.folderSections ?? [];
  const hasFavMascotSlot = mascotSlot?.targetScope === 'fav';
  const showFavorites =
    projection.effectiveTabId === 'fav' ||
    (projection.effectiveTabId === 'all' &&
      (favorites.length > 0 || Boolean(isDragActive) || hasFavMascotSlot));
  const showFolders = projection.effectiveTabId !== 'fav';

  const resolvedFolderMascotSlot = useMemo<MascotGridSlot | null>(() => {
    if (!mascotSlot || mascotSlot.targetScope === 'fav') {
      return null;
    }
    if (mascotSlot.targetScope === 'folder:auto') {
      if (folderSections.length === 0) return null;
      const selectedSection =
        folderSections.find((section) => !section.isCollapsible || !collapsedFolders.has(section.path)) ??
        folderSections[0];
      return {
        ...mascotSlot,
        targetScope: selectedSection.path,
      };
    }
    return mascotSlot;
  }, [mascotSlot, folderSections, collapsedFolders]);

  const renderFavGrid = (droppableRef?: React.Ref<HTMLDivElement>, isOver?: boolean) => {
    const renderedFavItems = favorites.map((item) => renderItem(item, 'fav'));
    if (hasFavMascotSlot && mascotSlot) {
      const idx = Math.max(0, Math.min(mascotSlot.insertIndex, renderedFavItems.length));
      renderedFavItems.splice(idx, 0, mascotSlot.renderCard('fav'));
    }
    return (
      <div
        ref={droppableRef}
        id="fav-grid"
        className={`game-grid grid-section drop-zone${isOver ? ' drag-over' : ''}`}
      >
        {renderedFavItems}
      </div>
    );
  };

  return (
    <div id="game-grid-wrapper" className="folder-accordion-container">
      {showFavorites &&
        (renderSectionContainer
          ? renderSectionContainer('fav', favItemIds, renderFavGrid)
          : renderFavGrid())}

      {showFavorites && showFolders && folderSections.length > 0 && (
        <div id="favorites-separator" className="favorites-separator-container">
          <div className="favorites-separator" />
        </div>
      )}

      {showFolders && (
        <>
          {projection.effectiveTabId === 'all' && (
            <FolderAccordionToolbar
              onExpandAll={handleExpandAll}
              onCollapseAll={handleCollapseAll}
            />
          )}
          {folderSections.map((section) => {
            const isExpanded = !section.isCollapsible || !collapsedFolders.has(section.path);
            return (
              <FolderSection
                key={section.path}
                section={section}
                isExpanded={isExpanded}
                onToggleCollapse={handleToggleCollapse}
                renderItem={renderItem}
                isFiltered={isFiltered}
                renderTitle={renderTitle}
                renderEmptyFolder={renderEmptyFolder}
                mascotSlot={resolvedFolderMascotSlot}
                renderSectionContainer={renderSectionContainer}
              />
            );
          })}
        </>
      )}
    </div>
  );
};
