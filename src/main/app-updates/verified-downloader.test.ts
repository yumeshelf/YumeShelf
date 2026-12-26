import { describe, it, expect, vi, afterEach } from 'vitest';
import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import type * as http from 'node:http';
import type * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  DEFAULT_PROGRESS_THROTTLE_MS,
  VerifiedArtifactDownloader,
  assertSafeArtifactFileName,
} from './verified-downloader';
import type { DownloadFileOptions } from '../core/http-download';

interface MockClientRequest extends EventEmitter {
  destroyed: boolean;
  destroy: ReturnType<typeof vi.fn>;
  setTimeout: ReturnType<typeof vi.fn>;
  timeoutCallback: (() => void) | null;
}

type MockIncomingMessage = http.IncomingMessage & PassThrough;

function createMockRequest(): MockClientRequest {
  const req = new EventEmitter() as MockClientRequest;
  req.destroyed = false;
  req.timeoutCallback = null;
  req.setTimeout = vi.fn((ms: number, cb?: () => void) => {
    if (ms > 0 && typeof cb === 'function') {
      req.timeoutCallback = cb;
    } else if (ms === 0) {
      req.timeoutCallback = null;
    }
    return req;
  });
  req.destroy = vi.fn(() => {
    req.destroyed = true;
    return req;
  });
  return req;
}

function createMockResponse(
  statusCode: number,
  headers: http.IncomingHttpHeaders = {}
): MockIncomingMessage {
  const res = new PassThrough() as unknown as MockIncomingMessage;
  res.statusCode = statusCode;
  res.headers = headers;
  res.complete = false;
  return res;
}

const VALID_PAYLOAD = Buffer.from('YumeShelf-verified-downloader-fixed-payload');
const VALID_SHA512_BASE64 = crypto.createHash('sha512').update(VALID_PAYLOAD).digest('base64');
const VALID_SHA512_HEX = crypto.createHash('sha512').update(VALID_PAYLOAD).digest('hex');

describe('VerifiedArtifactDownloader & assertSafeArtifactFileName', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  async function makeTempDir(prefix = 'yumeshelf-vad-'): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  describe('assertSafeArtifactFileName', () => {
    it('accepts a clean artifact filename', () => {
      expect(assertSafeArtifactFileName('YumeShelf-2.1.0.dmg')).toBe('YumeShelf-2.1.0.dmg');
    });

    it.each([
      '',
      '.',
      '..',
      '../outside.exe',
      'sub/file.dmg',
      'sub\\file.dmg',
      'C:YumeShelf.exe',
      'YumeShelf.exe:stream',
      'YumeShelf-2.1.0.dmg?token=SECRET',
      'YumeShelf-2.1.0.dmg#frag',
      'YumeShelf*2.1.0.exe',
      'YumeShelf.exe.',
      'YumeShelf.exe ',
      ' YumeShelf.exe',
      '%2e%2e',
      '%2F',
      '%5c',
      '%00',
      '%3a',
      '%3A',
      'bad\0.exe',
      'bad\r.exe',
      'bad\n.exe',
      'https://evil.example/YumeShelf.dmg?token=SECRET',
    ])('rejects unsafe filename %j without echoing raw input', (unsafeName) => {
      let caught: Error | undefined;
      try {
        assertSafeArtifactFileName(unsafeName);
      } catch (err) {
        caught = err as Error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught?.message).toBe('Invalid update artifact filename');
      if (unsafeName.length > 0) {
        expect(caught?.message).not.toContain('SECRET');
        expect(caught?.message).not.toContain('evil.example');
      }
    });
  });

  it('rejects unsafe filenames pre-network with downloadFileImpl called 0 times', async () => {
    const downloadFileImpl = vi.fn().mockResolvedValue(undefined);
    const downloader = new VerifiedArtifactDownloader({ downloadFileImpl, targetPlatform: 'linux' });

    for (const fileName of [
      '../outside.exe',
      'sub/file.dmg',
      'C:YumeShelf.exe',
      'YumeShelf.exe:stream',
      'YumeShelf-2.1.0.dmg?token=SECRET',
      'YumeShelf-2.1.0.dmg#frag',
      'YumeShelf*2.1.0.exe',
      'YumeShelf.exe.',
      'YumeShelf.exe ',
      '%2e%2e',
      '%2F',
      '%5c',
      '%00',
      '%3a',
      '%3A',
      'bad\0.exe',
      'bad\r.exe',
      'bad\n.exe',
    ]) {
      await expect(
        downloader.download({
          url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
          fileName,
          cacheDir: '/home/Alice/cache',
          expectedSha512: VALID_SHA512_BASE64,
        })
      ).rejects.toThrow('Invalid update artifact filename');
    }

    expect(downloadFileImpl).not.toHaveBeenCalled();
  });

  it('rejects empty or invalid cacheDir paths pre-network', async () => {
    const downloadFileImpl = vi.fn().mockResolvedValue(undefined);
    const downloader = new VerifiedArtifactDownloader({ downloadFileImpl, targetPlatform: 'linux' });

    await expect(
      downloader.download({
        url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
        fileName: 'YumeShelf-2.1.0.dmg',
        cacheDir: '',
        expectedSha512: VALID_SHA512_BASE64,
      })
    ).rejects.toThrow('Invalid update artifact path');

    await expect(
      downloader.download({
        url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
        fileName: 'YumeShelf-2.1.0.dmg',
        cacheDir: '/home/Alice/bad\0cache',
        expectedSha512: VALID_SHA512_BASE64,
      })
    ).rejects.toThrow('Invalid update artifact path');

    expect(downloadFileImpl).not.toHaveBeenCalled();
  });

  it('rejects missing (MISSING_CHECKSUM) and malformed (CHECKSUM_MISMATCH) sha512 pre-network', async () => {
    const downloadFileImpl = vi.fn().mockResolvedValue(undefined);
    const downloader = new VerifiedArtifactDownloader({ downloadFileImpl, targetPlatform: 'linux' });

    for (const missing of [null, undefined, '', '   ']) {
      let caught: (Error & { code?: string }) | undefined;
      try {
        await downloader.download({
          url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.dmg',
          fileName: 'YumeShelf.dmg',
          cacheDir: '/home/Alice/cache',
          expectedSha512: missing,
        });
      } catch (err) {
        caught = err as Error & { code?: string };
      }
      expect(caught?.code).toBe('MISSING_CHECKSUM');
      expect(caught?.message.toLowerCase()).toContain('checksum');
    }

    for (const malformed of [
      'not-a-hash',
      'CORRUPT_SHA512_BASE64_HASH_VAL==',
      'a'.repeat(127),
      'g'.repeat(128),
      `${VALID_SHA512_BASE64.slice(0, -3)}B==`, // non-canonical padding bits
    ]) {
      let caught: (Error & { code?: string }) | undefined;
      try {
        await downloader.download({
          url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.dmg',
          fileName: 'YumeShelf.dmg',
          cacheDir: '/home/Alice/cache',
          expectedSha512: malformed,
        });
      } catch (err) {
        caught = err as Error & { code?: string };
      }
      expect(caught?.code).toBe('CHECKSUM_MISMATCH');
      expect(caught?.message.toLowerCase()).toContain('checksum');
    }

    expect(downloadFileImpl).not.toHaveBeenCalled();
  });

  it('constructs separator-consistent targetPath for win32 and linux targetPlatform and canonicalizes hex sha512', async () => {
    // win32
    {
      const downloadFileImpl = vi.fn().mockResolvedValue(undefined);
      const downloader = new VerifiedArtifactDownloader({ downloadFileImpl, targetPlatform: 'win32' });
      const res = await downloader.download({
        url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.exe',
        fileName: 'YumeShelf.exe',
        cacheDir: 'C:\\Users\\Alice\\cache',
        expectedSha512: VALID_SHA512_HEX,
      });

      expect(downloadFileImpl).toHaveBeenCalledTimes(1);
      const [calledUrl, calledPath, calledOpts] = downloadFileImpl.mock.calls[0] as [
        string,
        string,
        DownloadFileOptions,
      ];
      expect(calledUrl).toBe('https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.exe');
      expect(calledPath).toBe('C:\\Users\\Alice\\cache\\YumeShelf.exe');
      expect(calledOpts.requireHttps).toBe(true);
      expect(calledOpts.emitUnknownTotalProgress).toBe(true);
      expect(calledOpts.verifyDigest).toEqual({ algorithm: 'sha512', expected: VALID_SHA512_HEX });
      expect(res.targetPath).toBe('C:\\Users\\Alice\\cache\\YumeShelf.exe');
      expect(res.expectedSha512).toBe(VALID_SHA512_BASE64);
    }

    // linux
    {
      const downloadFileImpl = vi.fn().mockResolvedValue(undefined);
      const downloader = new VerifiedArtifactDownloader({ downloadFileImpl, targetPlatform: 'linux' });
      const res = await downloader.download({
        url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.AppImage',
        fileName: 'YumeShelf.AppImage',
        cacheDir: '/home/Alice/cache',
        expectedSha512: VALID_SHA512_BASE64,
      });

      expect(downloadFileImpl).toHaveBeenCalledTimes(1);
      const [, calledPath, calledOpts] = downloadFileImpl.mock.calls[0] as [
        string,
        string,
        DownloadFileOptions,
      ];
      expect(calledPath).toBe('/home/Alice/cache/YumeShelf.AppImage');
      expect(calledOpts.requireHttps).toBe(true);
      expect(calledOpts.emitUnknownTotalProgress).toBe(true);
      expect(calledOpts.verifyDigest).toEqual({ algorithm: 'sha512', expected: VALID_SHA512_BASE64 });
      expect(res.targetPath).toBe('/home/Alice/cache/YumeShelf.AppImage');
      expect(res.expectedSha512).toBe(VALID_SHA512_BASE64);
    }
  });

  it('forwards explicit requireHttps: false when caller authorizes dev loopback download', async () => {
    const downloadFileImpl = vi.fn().mockResolvedValue(undefined);
    const downloader = new VerifiedArtifactDownloader({ downloadFileImpl, targetPlatform: 'win32' });
    await downloader.download({
      url: 'http://127.0.0.1:5505/YumeShelf-Setup-3.6.4.exe',
      fileName: 'YumeShelf-Setup-3.6.4.exe',
      cacheDir: 'C:\\Users\\Alice\\cache',
      expectedSha512: VALID_SHA512_BASE64,
      requireHttps: false,
    });

    expect(downloadFileImpl).toHaveBeenCalledTimes(1);
    const [, , calledOpts] = downloadFileImpl.mock.calls[0] as [string, string, DownloadFileOptions];
    expect(calledOpts.requireHttps).toBe(false);
    expect(calledOpts.verifyDigest).toEqual({ algorithm: 'sha512', expected: VALID_SHA512_BASE64 });
  });

  it('throttles known-total progress to 7 exact calls with completion flush using fake monotonic clock', async () => {
    expect(DEFAULT_PROGRESS_THROTTLE_MS).toBe(300);
    let currentTime = 0;
    const progressCalls: Array<[number, number, number]> = [];

    const downloadFileImpl = vi.fn(async (_url: string, _dest: string, opts?: DownloadFileOptions) => {
      for (let i = 1; i <= 100; i++) {
        currentTime += 20;
        opts?.onProgress?.(i * 1024, 102_400);
      }
    });

    const downloader = new VerifiedArtifactDownloader({
      downloadFileImpl,
      now: () => currentTime,
      targetPlatform: 'linux',
    });

    await downloader.download({
      url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.AppImage',
      fileName: 'YumeShelf.AppImage',
      cacheDir: '/home/Alice/cache',
      expectedSha512: VALID_SHA512_BASE64,
      onProgress: (downloaded, total, bytesPerSecond) => {
        progressCalls.push([downloaded, total, bytesPerSecond]);
      },
    });

    expect(progressCalls).toEqual([
      [15_360, 102_400, 51_200],
      [30_720, 102_400, 51_200],
      [46_080, 102_400, 51_200],
      [61_440, 102_400, 51_200],
      [76_800, 102_400, 51_200],
      [92_160, 102_400, 51_200],
      [102_400, 102_400, 51_200],
    ]);
  });

  it('forwards emitUnknownTotalProgress: true and throttles unknown-total progress to 1 exact call', async () => {
    let currentTime = 0;
    const progressCalls: Array<[number, number, number]> = [];

    const downloadFileImpl = vi.fn(async (_url: string, _dest: string, opts?: DownloadFileOptions) => {
      expect(opts?.emitUnknownTotalProgress).toBe(true);
      for (let i = 1; i <= 4; i++) {
        currentTime = i * 100;
        opts?.onProgress?.(i * 1024, 0);
      }
    });

    const downloader = new VerifiedArtifactDownloader({
      downloadFileImpl,
      now: () => currentTime,
      targetPlatform: 'linux',
    });

    await downloader.download({
      url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.AppImage',
      fileName: 'YumeShelf.AppImage',
      cacheDir: '/home/Alice/cache',
      expectedSha512: VALID_SHA512_BASE64,
      onProgress: (downloaded, total, bytesPerSecond) => {
        progressCalls.push([downloaded, total, bytesPerSecond]);
      },
    });

    expect(progressCalls).toEqual([[3_072, 3_072, 10_240]]);
  });

  it('cleans up temp file on digest mismatch, handles inactivity timeout, and handles AbortSignal cancellation end-to-end', async () => {
    // 1. Digest mismatch cleanup
    {
      const cacheDir = await makeTempDir('yumeshelf-vad-mismatch-');
      const httpsClient: Pick<typeof https, 'get'> = {
        get: vi.fn((_u, _o, cb) => {
          const req = createMockRequest();
          const res = createMockResponse(200, { 'content-length': '12' });
          queueMicrotask(() => {
            (cb as (r: http.IncomingMessage) => void)(res);
            res.complete = true;
            res.end(Buffer.from('corrupt-data'));
          });
          return req as unknown as http.ClientRequest;
        }) as unknown as typeof https.get,
      };
      const downloader = new VerifiedArtifactDownloader({ httpsClient });
      let caught: (Error & { code?: string }) | undefined;
      try {
        await downloader.download({
          url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.bin',
          fileName: 'YumeShelf.bin',
          cacheDir,
          expectedSha512: VALID_SHA512_BASE64,
        });
      } catch (err) {
        caught = err as Error & { code?: string };
      }
      expect(caught?.code).toBe('CHECKSUM_MISMATCH');
      expect(await fs.readdir(cacheDir)).toEqual([]);
    }

    // 2. Deterministic inactivity timeout
    {
      const cacheDir = await makeTempDir('yumeshelf-vad-timeout-');
      const req = createMockRequest();
      const httpsClient: Pick<typeof https, 'get'> = {
        get: vi.fn((_u, _o, cb) => {
          const res = createMockResponse(200, { 'content-length': '100' });
          queueMicrotask(() => {
            (cb as (r: http.IncomingMessage) => void)(res);
            res.write(Buffer.from('partial'));
            queueMicrotask(() => req.timeoutCallback?.());
          });
          return req as unknown as http.ClientRequest;
        }) as unknown as typeof https.get,
      };
      const downloader = new VerifiedArtifactDownloader({ httpsClient });
      await expect(
        downloader.download({
          url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.bin',
          fileName: 'YumeShelf.bin',
          cacheDir,
          expectedSha512: VALID_SHA512_BASE64,
          timeoutMs: 500,
        })
      ).rejects.toThrow('timed out');
      expect(await fs.readdir(cacheDir)).toEqual([]);
    }

    // 3. AbortSignal cancellation
    {
      const cacheDir = await makeTempDir('yumeshelf-vad-abort-');
      const controller = new AbortController();
      const req = createMockRequest();
      const httpsClient: Pick<typeof https, 'get'> = {
        get: vi.fn((_u, _o, cb) => {
          const res = createMockResponse(200, { 'content-length': '100' });
          queueMicrotask(() => {
            (cb as (r: http.IncomingMessage) => void)(res);
            res.write(Buffer.from('partial'));
            queueMicrotask(() => controller.abort(new Error('Cancelled by user')));
          });
          return req as unknown as http.ClientRequest;
        }) as unknown as typeof https.get,
      };
      const downloader = new VerifiedArtifactDownloader({ httpsClient });
      await expect(
        downloader.download({
          url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf.bin',
          fileName: 'YumeShelf.bin',
          cacheDir,
          expectedSha512: VALID_SHA512_BASE64,
          signal: controller.signal,
        })
      ).rejects.toThrow('Cancelled by user');
      expect(await fs.readdir(cacheDir)).toEqual([]);
    }
  });
});
