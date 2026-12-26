/// <reference types="node" />
import { describe, it, expect, vi } from 'vitest';
import { createLibraryState } from './index';

describe('createLibraryState config facade integration tests (temp pending Ticket 03.2)', () => {
  it('forwards targetPlatform through createLibraryState facade', async () => {
    let savedDb: any = null;
    const libraryState = createLibraryState({
      defaultGamesDir: 'C:/DefaultGames',
      dbFilePath: 'C:/mock/db.json',
      dialog: {},
      fs: {},
      fsSync: { existsSync: () => true },
      categoryState: {},
      loadDB: async () => ({
        schemaVersion: 1,
        config: {
          libraryPaths: ['D:/Games/A', 'D:/Games/B'],
          libraryPath: 'D:/Games/A'
        },
        games: {}
      }),
      saveDB: async (db: any) => { savedDb = db; }
    });

    const result = await libraryState.updateLibraryConfig({
      libraryPaths: ['d:\\games\\b', 'D:\\GAMES\\A']
    }, 'win32');

    expect(result.libraryPaths).toEqual(['d:\\games\\b', 'D:\\GAMES\\A']);
    expect(savedDb.config.libraryPaths).toEqual(['d:\\games\\b', 'D:\\GAMES\\A']);
  });

  it('forwards folderPickerSeam and does not double-queue removeLibraryPath', async () => {
    let currentDb: any = {
      schemaVersion: 1,
      config: {
        libraryPaths: ['/games/a', '/games/b'],
        libraryPath: '/games/a'
      },
      games: {}
    };
    const folderPickerSeam = vi.fn(async () => ['/facade/selected']);

    const libraryState = createLibraryState({
      defaultGamesDir: '/default',
      dbFilePath: '/mock/db.json',
      dialog: {},
      folderPickerSeam,
      fs: {},
      fsSync: { existsSync: () => true },
      categoryState: {
        loadCategoryState: async () => ({ assignments: {} }),
        saveCategoryState: async () => {}
      },
      loadDB: async () => JSON.parse(JSON.stringify(currentDb)),
      saveDB: async (db: any) => { currentDb = JSON.parse(JSON.stringify(db)); }
    });

    const addResult = await libraryState.addLibraryPath('linux');
    expect(folderPickerSeam).toHaveBeenCalled();
    expect(addResult?.libraryPaths).toEqual(['/games/a', '/games/b', '/facade/selected']);

    const removeResult = await libraryState.removeLibraryPath('/games/a', 'linux');
    expect(removeResult?.libraryPaths).toEqual(['/games/b', '/facade/selected']);
  });
});
