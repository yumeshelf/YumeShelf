import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import {
  downloadFile,
  type DownloadFileFs,
  type DownloadFileOptions,
} from '../core/http-download';
import {
  isSubsumedBy,
  normalizePathForPlatform,
  resolvePlatform,
  type PlatformInput,
} from '../../shared/path-subsumption';

export const DEFAULT_PROGRESS_THROTTLE_MS = 300;

export interface VerifiedArtifactDownloaderOptions {
  downloadFileImpl?: typeof downloadFile;
  httpClient?: Pick<typeof http, 'get'>;
  httpsClient?: Pick<typeof https, 'get'>;
  fs?: DownloadFileFs;
  renameFn?: (src: string, dest: string) => Promise<void>;
  now?: () => number;
  progressThrottleMs?: number;
  targetPlatform?: PlatformInput;
}

export interface VerifiedArtifactDownloadRequest {
  url: string;
  fileName: string;
  cacheDir: string;
  expectedSha512: string | null | undefined;
  requireHttps?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (downloaded: number, total: number, bytesPerSecond: number) => void;
}

export interface VerifiedArtifactDownloadResult {
  targetPath: string;
  fileName: string;
  expectedSha512: string;
}

const SHA512_HEX_RE = /^[0-9a-fA-F]{128}$/;

function toPlatformInput(platform: NodeJS.Platform): PlatformInput | undefined {
  if (platform === 'win32' || platform === 'darwin' || platform === 'linux') {
    return platform;
  }
  return undefined;
}

function isCanonicalSha512Base64(value: string): boolean {
  if (!/^[A-Za-z0-9+/]{86}==$/.test(value)) {
    return false;
  }
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === 64 && decoded.toString('base64') === value;
}

function validateAndCanonicalizeSha512(expectedSha512: string | null | undefined): {
  rawExpected: string;
  canonicalBase64: string;
} {
  const rawExpected = typeof expectedSha512 === 'string' ? expectedSha512.trim() : '';
  if (!rawExpected) {
    throw Object.assign(
      new Error('MISSING_CHECKSUM: expected SHA-512 checksum metadata is missing. Download rejected.'),
      { code: 'MISSING_CHECKSUM' }
    );
  }
  if (SHA512_HEX_RE.test(rawExpected)) {
    return {
      rawExpected,
      canonicalBase64: Buffer.from(rawExpected, 'hex').toString('base64'),
    };
  }
  if (isCanonicalSha512Base64(rawExpected)) {
    return {
      rawExpected,
      canonicalBase64: rawExpected,
    };
  }
  throw Object.assign(
    new Error('Invalid sha512 checksum format'),
    { code: 'CHECKSUM_MISMATCH' }
  );
}

export function assertSafeArtifactFileName(fileName: string): string {
  if (
    !fileName ||
    fileName === '.' ||
    fileName === '..' ||
    fileName.trim() !== fileName ||
    /\.$/.test(fileName) ||
    path.posix.basename(fileName) !== fileName ||
    path.win32.basename(fileName) !== fileName ||
    /[/\\:*?"<>|#\x00-\x1f\x7f]/.test(fileName) ||
    /%2e%2e|%2f|%5c|%00|%3a/i.test(fileName)
  ) {
    throw new Error('Invalid update artifact filename');
  }
  return fileName;
}

function createThrottledProgress(
  onProgress: ((downloaded: number, total: number, bytesPerSecond: number) => void) | undefined,
  nowFn: () => number = () => performance.now(),
  intervalMs: number = DEFAULT_PROGRESS_THROTTLE_MS
): (downloaded: number, total: number) => void {
  if (!onProgress) return () => {};
  const effectiveIntervalMs =
    Number.isFinite(intervalMs) && intervalMs > 0
      ? intervalMs
      : DEFAULT_PROGRESS_THROTTLE_MS;
  let lastEmitMs = nowFn();
  let lastBytes = 0;
  return (downloaded: number, total: number) => {
    const now = nowFn();
    const elapsedMs = now - lastEmitMs;
    const isComplete = total > 0 && downloaded >= total;
    if (!isComplete && elapsedMs < effectiveIntervalMs) {
      return;
    }
    const bytesPerSecond = elapsedMs > 0
      ? Math.round(((downloaded - lastBytes) / elapsedMs) * 1000)
      : 0;
    lastEmitMs = now;
    lastBytes = downloaded;
    onProgress(downloaded, total > 0 ? total : downloaded, bytesPerSecond);
  };
}

export class VerifiedArtifactDownloader {
  private readonly downloadFileImpl: typeof downloadFile;
  private readonly httpClient?: Pick<typeof http, 'get'>;
  private readonly httpsClient?: Pick<typeof https, 'get'>;
  private readonly fs?: DownloadFileFs;
  private readonly renameFn?: (src: string, dest: string) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly progressThrottleMs: number;
  private readonly targetPlatform?: PlatformInput;

  constructor(options: VerifiedArtifactDownloaderOptions = {}) {
    this.downloadFileImpl = options.downloadFileImpl ?? downloadFile;
    this.httpClient = options.httpClient;
    this.httpsClient = options.httpsClient;
    this.fs = options.fs;
    this.renameFn = options.renameFn;
    this.nowFn = options.now ?? (() => performance.now());
    this.progressThrottleMs = options.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
    this.targetPlatform = options.targetPlatform;
  }

  async download(request: VerifiedArtifactDownloadRequest): Promise<VerifiedArtifactDownloadResult> {
    const { rawExpected, canonicalBase64 } = validateAndCanonicalizeSha512(request.expectedSha512);
    const safeFileName = assertSafeArtifactFileName(request.fileName);

    const platformInput = this.targetPlatform ?? toPlatformInput(process.platform);
    const pathImpl = resolvePlatform(platformInput) === 'win32' ? path.win32 : path.posix;
    const targetPath = pathImpl.join(request.cacheDir, safeFileName);
    if (
      !isSubsumedBy(targetPath, request.cacheDir, platformInput) ||
      normalizePathForPlatform(targetPath, platformInput) === normalizePathForPlatform(request.cacheDir, platformInput)
    ) {
      throw new Error('Invalid update artifact path');
    }

    const downloadOptions: DownloadFileOptions = {
      requireHttps: request.requireHttps !== false,
      emitUnknownTotalProgress: true,
      verifyDigest: { algorithm: 'sha512', expected: rawExpected },
      timeoutMs: request.timeoutMs,
      signal: request.signal,
      onProgress: createThrottledProgress(request.onProgress, this.nowFn, this.progressThrottleMs),
      httpClient: this.httpClient,
      httpsClient: this.httpsClient,
      fs: this.fs,
      renameFn: this.renameFn,
    };

    await this.downloadFileImpl(request.url, targetPath, downloadOptions);

    return {
      targetPath,
      fileName: safeFileName,
      expectedSha512: canonicalBase64,
    };
  }
}
