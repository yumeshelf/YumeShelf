import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { redactSecrets } from '@yumeshelf/translator';
import type { IpcTransportErrorCode } from '../../shared/ipc-error';
import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import type { AppPathsInstance } from '../core/app-paths';
import { isAllowedWindowNavigation } from '../window/navigation-guard';

export interface SenderGuardOptions {
  readonly paths?: Pick<AppPathsInstance, 'indexHtmlPath' | 'saveEditorHtmlPath'>;
  readonly platform?: NodeJS.Platform;
  readonly devServerUrl?: string;
  readonly isPackaged?: boolean;
}

export class IpcIngressError extends Error {
  readonly code: IpcTransportErrorCode;

  constructor(code: IpcTransportErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'IpcIngressError';
    this.code = code;
    Object.setPrototypeOf(this, IpcIngressError.prototype);
  }
}

export function assertAllowedSenderFrame(
  event: IpcMainInvokeEvent | IpcMainEvent | undefined,
  channel: string,
  options?: SenderGuardOptions
): void {
  if (!options) {
    console.warn(`[IPC][${channel}] Rejected request because sender guard options are missing`);
    throw new IpcIngressError('IPC_DISALLOWED_SENDER_FRAME', 'disallowed-sender-frame');
  }

  const frameUrl = event?.senderFrame?.url;
  if (typeof frameUrl !== 'string' || !frameUrl) {
    console.warn(`[IPC][${channel}] Rejected request with missing sender frame URL`);
    throw new IpcIngressError('IPC_DISALLOWED_SENDER_FRAME', 'disallowed-sender-frame');
  }

  const indexHtmlPath = options.paths?.indexHtmlPath;
  const saveEditorHtmlPath = options.paths?.saveEditorHtmlPath;
  const devServerUrl = options.isPackaged
    ? undefined
    : (options.devServerUrl ?? process.env.VITE_DEV_SERVER_URL);

  if (!indexHtmlPath && !saveEditorHtmlPath && !devServerUrl) {
    console.warn(`[IPC][${channel}] Rejected request because no allowed origin is configured`);
    throw new IpcIngressError('IPC_DISALLOWED_SENDER_FRAME', 'disallowed-sender-frame');
  }

  const allowedByIndex = indexHtmlPath
    ? isAllowedWindowNavigation(frameUrl, {
        devServerUrl,
        allowedHtmlPath: indexHtmlPath,
        platform: options.platform,
      })
    : false;
  const allowedBySaveEditor = saveEditorHtmlPath
    ? isAllowedWindowNavigation(frameUrl, {
        devServerUrl,
        allowedHtmlPath: saveEditorHtmlPath,
        platform: options.platform,
      })
    : false;
  const allowedByDevOnly =
    !indexHtmlPath && !saveEditorHtmlPath && devServerUrl
      ? isAllowedWindowNavigation(frameUrl, {
          devServerUrl,
          platform: options.platform,
        })
      : false;

  if (!allowedByIndex && !allowedBySaveEditor && !allowedByDevOnly) {
    console.warn(
      `[IPC][${channel}] Rejected request from disallowed frame:`,
      sanitizeUserPaths(redactSecrets(frameUrl))
    );
    throw new IpcIngressError('IPC_DISALLOWED_SENDER_FRAME', 'disallowed-sender-frame');
  }
}
