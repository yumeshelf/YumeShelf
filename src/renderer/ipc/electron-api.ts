import { IpcDomainError, type IpcWireResponse } from '../../shared/ipc-error';
import type { ElectronAPI, IpcBridgeAPI } from '../../shared/types/ipc';

const NON_INVOKE_KEYS: ReadonlySet<string> = new Set<keyof ElectronAPI>([
  'launchYume',
  'revealGame',
  'openPath',
  'openFolder',
  'openSaveEditorWindow',
  'setMinimizeToTray',
  'onBootStatus',
  'onAppUpdateStatus',
  'onGameStopped',
  'onGamePlaytimeUpdated',
  'onSaveLoadProgress',
  'onTranslateProgress',
  'onBergamotDownloadProgress',
  'onAddonInstallProgress',
  'onAddonTaskEvent',
]);

function isIpcWireResponse(value: unknown): value is IpcWireResponse<unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    '__yumeshelfIpc' in value &&
    ((value as { __yumeshelfIpc?: unknown }).__yumeshelfIpc === 'ok' ||
      (value as { __yumeshelfIpc?: unknown }).__yumeshelfIpc === 'err')
  );
}

function unwrapWireResponse<T>(response: unknown): T {
  if (!isIpcWireResponse(response)) {
    throw new IpcDomainError({
      code: 'IPC_INTERNAL_ERROR',
      domain: 'ipc',
      name: 'IpcDomainError',
      message: 'Malformed IPC wire response',
    });
  }
  if (response.__yumeshelfIpc === 'err') {
    throw new IpcDomainError(response.error);
  }
  return response.data as T;
}

export function createRendererElectronApi(bridge: IpcBridgeAPI): ElectronAPI {
  const api: Record<string, unknown> = {};
  for (const key of Object.keys(bridge) as Array<keyof IpcBridgeAPI>) {
    const member = bridge[key];
    if (typeof member !== 'function') {
      api[key] = member;
      continue;
    }
    if (NON_INVOKE_KEYS.has(key)) {
      api[key] = member.bind(bridge);
      continue;
    }
    api[key] = async (...args: unknown[]): Promise<unknown> => {
      const response = await (member as (...callArgs: unknown[]) => Promise<unknown>).apply(
        bridge,
        args
      );
      return unwrapWireResponse(response);
    };
  }
  return api as unknown as ElectronAPI;
}

export function ensureRendererElectronApi(
  targetWin: Window | undefined = typeof window !== 'undefined' ? window : undefined
): ElectronAPI | undefined {
  if (!targetWin) {
    return undefined;
  }
  if (targetWin.electronAPI) {
    return targetWin.electronAPI;
  }
  if (!targetWin.__yumeshelfBridge) {
    return undefined;
  }
  const hydrated = createRendererElectronApi(targetWin.__yumeshelfBridge);
  targetWin.electronAPI = hydrated;
  return hydrated;
}
