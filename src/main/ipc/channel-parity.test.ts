import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';

const mockState = vi.hoisted(() => {
  const handleChannels = new Set<string>();
  const onChannels = new Set<string>();
  const importTimeOnChannels = new Set<string>();
  let capturingImports = true;

  const mockIpcMain = {
    handle: vi.fn((channel: string) => {
      handleChannels.add(channel);
    }),
    on: vi.fn((channel: string) => {
      onChannels.add(channel);
      if (capturingImports) {
        importTimeOnChannels.add(channel);
      }
    }),
  };

  return {
    handleChannels,
    onChannels,
    importTimeOnChannels,
    stopCapturingImports: () => {
      capturingImports = false;
    },
    mockIpcMain,
  };
});

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '0.0.0-test',
    getPath: (name: string) => `/tmp/yumeshelf-test/${name}`,
    getAppPath: () => '/tmp/yumeshelf-test/app',
    on: vi.fn(),
  },
  BrowserWindow: vi.fn(),
  Tray: vi.fn(),
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  ipcMain: mockState.mockIpcMain,
  nativeImage: null,
  protocol: { handle: vi.fn() },
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
  shell: { openExternal: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn(), trashItem: vi.fn() },
  dialog: { showMessageBoxSync: vi.fn(), showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
}));

import { createIconPipeline } from '../icon-pipeline/service';
import '../window/main-window';
import { IpcRouter } from './router';
import type { RegisterIpcOptions } from './types';

const DEAD_CHANNELS = [
  'update:download',
  'update:quit-and-install',
  'app:get-full-config',
  'app:relaunch-yumeshelf',
  'exit-app',
  'app:read-backup-history',
  'set-save-folder-override',
] as const;

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const ZERO_ANY_FILES = [
  'src/main.ts',
  'src/preload.ts',
  'src/main/ipc/types.ts',
  'src/main/ipc/ingress-guards.ts',
  'src/main/ipc/controllers/addons.controller.ts',
  'src/main/ipc/controllers/app.controller.ts',
  'src/main/ipc/controllers/bergamot.controller.ts',
  'src/main/ipc/controllers/library.controller.ts',
  'src/main/ipc/controllers/save-editor.controller.ts',
  'src/main/ipc/controllers/save-translation.controller.ts',
  'src/main/ipc/controllers/translation.controller.ts',
  'src/main/startup.ts',
  'src/main/playtime-session-manager.ts',
  'src/main/window/app-lifecycle.ts',
  'src/main/window/broadcast-status.ts',
  'src/main/window/save-editor-window-manager.ts',
  'src/shared/path-sanitizer.ts',
] as const;

function parsePreloadChannels(preloadSource: string): {
  invokeChannels: Set<string>;
  sendChannels: Set<string>;
} {
  const invokeChannels = new Set<string>();
  const sendChannels = new Set<string>();

  const invokeRegex = /ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g;
  const sendRegex = /ipcRenderer\.send\(\s*['"]([^'"]+)['"]/g;

  for (const match of preloadSource.matchAll(invokeRegex)) {
    invokeChannels.add(match[1]);
  }
  for (const match of preloadSource.matchAll(sendRegex)) {
    sendChannels.add(match[1]);
  }

  return { invokeChannels, sendChannels };
}

function registerAllMainChannels(): {
  handleChannels: Set<string>;
  onChannels: Set<string>;
} {
  mockState.stopCapturingImports();
  mockState.handleChannels.clear();
  mockState.onChannels.clear();

  for (const ch of mockState.importTimeOnChannels) {
    mockState.onChannels.add(ch);
  }

  const options = {
    app: {
      isPackaged: false,
      getVersion: () => '0.0.0-test',
      getPath: (name: string) => `/tmp/yumeshelf-test/${name}`,
      getAppPath: () => '/tmp/yumeshelf-test/app',
      on: vi.fn(),
    },
    ipcMain: mockState.mockIpcMain as unknown as IpcMain,
    appUpdateServices: {},
    categoryState: {},
    languagePackServices: {},
    libraryState: {
      resolveLibraryConfig: vi.fn(async () => ({ libraryPaths: [] })),
    },
    playtimeSessionManager: {},
    saveFolderResolver: { resolveSaveFolder: vi.fn() },
    saveEditorService: {},
    startupServices: {},
    defaultGamesDir: '/games',
    paths: {
      indexHtmlPath: '/app/dist/renderer/index.html',
      saveEditorHtmlPath: '/app/dist/renderer/save-editor.html',
      preloadPath: '/app/dist/preload.js',
      mainWindowIconPath: '/app/assets/icon.png',
    },
  } as unknown as RegisterIpcOptions;

  const router = new IpcRouter(options);
  router.registerAll();

  const iconPipeline = createIconPipeline({
    app: {
      getPath: (name: string) => `/tmp/yumeshelf-test/${name}`,
      getAppPath: () => '/tmp/yumeshelf-test/app',
      getFileIcon: vi.fn(async () => null),
    },
    protocol: { handle: vi.fn() },
    ipcMain: mockState.mockIpcMain,
    sourceRootDir: '/tmp/yumeshelf-test/src',
  });
  iconPipeline.registerIpcHandler({
    senderGuardOptions: {
      paths: options.paths,
      platform: process.platform,
      isPackaged: false,
    },
  });

  return {
    handleChannels: new Set(mockState.handleChannels),
    onChannels: new Set(mockState.onChannels),
  };
}

describe('IPC channel parity & composition root strictness', () => {
  it('captures set-minimize-to-tray from main-window module import', () => {
    expect(mockState.importTimeOnChannels.has('set-minimize-to-tray')).toBe(true);
  });

  it('maintains 1-to-1 channel parity between main registrations and src/preload.ts', () => {
    const preloadSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'preload.ts'), 'utf8');
    const { invokeChannels, sendChannels } = parsePreloadChannels(preloadSource);
    const { handleChannels, onChannels } = registerAllMainChannels();

    const missingInvoke = [...invokeChannels].filter((ch) => !handleChannels.has(ch)).sort();
    const extraInvoke = [...handleChannels].filter((ch) => !invokeChannels.has(ch)).sort();
    const missingSend = [...sendChannels].filter((ch) => !onChannels.has(ch)).sort();
    const extraSend = [...onChannels].filter((ch) => !sendChannels.has(ch)).sort();

    expect(missingInvoke, 'Preload invoke channels missing in main').toEqual([]);
    expect(extraInvoke, 'Main handle channels unexposed in preload').toEqual([]);
    expect(missingSend, 'Preload send channels missing in main').toEqual([]);
    expect(extraSend, 'Main on channels unexposed in preload').toEqual([]);
  });

  it('does not register any of the 7 removed dead IPC channels', () => {
    const { handleChannels, onChannels } = registerAllMainChannels();

    for (const deadChannel of DEAD_CHANNELS) {
      expect(handleChannels.has(deadChannel), `Dead handle channel registered: ${deadChannel}`).toBe(false);
      expect(onChannels.has(deadChannel), `Dead on channel registered: ${deadChannel}`).toBe(false);
    }
  });

  it('keeps explicit any out of composition root files and open index bags out of ipc.d.ts', () => {
    const anyPattern = /:\s*any\b|\bas\s+any\b|<any>/;
    const violations: string[] = [];

    for (const relPath of ZERO_ANY_FILES) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (anyPattern.test(line)) {
          violations.push(`${relPath}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations).toEqual([]);

    const ipcDts = fs.readFileSync(path.join(REPO_ROOT, 'src', 'shared', 'types', 'ipc.d.ts'), 'utf8');
    expect(ipcDts).not.toMatch(/\[\s*key\s*:\s*string\s*\]\s*:\s*unknown/);
  });
});
