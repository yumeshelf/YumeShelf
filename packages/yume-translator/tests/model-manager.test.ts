import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  BERGAMOT_MODEL_MANIFEST,
  BergamotModelManager,
  MAX_REDIRECTS,
  PAIR_ID_REGEX,
  SHA256_HEX_REGEX,
  assertAllowlistedHttpsUrl,
  fetchWithAllowlistedRedirects,
  isSafeArtifactFilename,
  planBergamotRoute,
  type BergamotModelManagerFs,
  type BergamotModelManifestEntry,
} from '@yumeshelf/translator/bergamot';

function sha256Hex(data: Uint8Array | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

async function advanceTimersAsync(ms: number): Promise<void> {
  mock.timers.tick(ms);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

class InMemoryWritableStream extends Writable {
  readonly #chunks: Buffer[] = [];
  readonly #onCommit: (buf: Buffer) => void;
  readonly #onWriteHook?: (chunk: Buffer) => boolean;

  constructor(onCommit: (buf: Buffer) => void, onWriteHook?: (chunk: Buffer) => boolean) {
    super({ autoDestroy: true });
    this.#onCommit = onCommit;
    this.#onWriteHook = onWriteHook;
  }

  override write(
    chunk: unknown,
    encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
    cb?: (error: Error | null | undefined) => void
  ): boolean {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    if (this.#onWriteHook) {
      this.#chunks.push(buf);
      const result = this.#onWriteHook(buf);
      if (typeof encodingOrCb === 'function') encodingOrCb(null);
      else if (typeof cb === 'function') cb(null);
      return result;
    }
    return super.write(buf, encodingOrCb as BufferEncoding, cb);
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    this.#chunks.push(Buffer.from(chunk));
    callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (!this.destroyed) {
      this.#onCommit(Buffer.concat(this.#chunks));
    }
    callback();
  }

  resumeDrain(): void {
    this.emit('drain');
  }
}

class MemoryFs implements BergamotModelManagerFs {
  readonly #path: typeof path.posix | typeof path.win32;
  readonly dirs = new Set<string>();
  readonly files = new Map<string, Buffer>();
  readonly calls: string[] = [];
  rmBehavior?: (targetPath: string, attempt: number) => Promise<void> | void;
  renameBehavior?: (oldPath: string, newPath: string) => Promise<void> | void;
  writeStreamFactory?: (filePath: string, commit: (buf: Buffer) => void) => InMemoryWritableStream;
  #rmAttempt = 0;

  constructor(platform: NodeJS.Platform = 'linux') {
    this.#path = platform === 'win32' ? path.win32 : path.posix;
  }

  #norm(p: string): string {
    return this.#path.resolve(p);
  }

  async mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<void> {
    this.calls.push(`mkdir:${dirPath}`);
    const resolved = this.#norm(dirPath);
    if (options?.recursive) {
      let cur = resolved;
      while (true) {
        this.dirs.add(cur);
        const parent = this.#path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
      return;
    }
    this.dirs.add(resolved);
  }

  async readdir(dirPath: string): Promise<string[]> {
    this.calls.push(`readdir:${dirPath}`);
    const resolved = this.#norm(dirPath);
    if (!this.dirs.has(resolved)) {
      throw makeErrno('ENOENT', `ENOENT: no such directory '${resolved}'`);
    }
    const prefix = resolved.endsWith(this.#path.sep) ? resolved : `${resolved}${this.#path.sep}`;
    const children = new Set<string>();
    for (const d of this.dirs) {
      if (d.startsWith(prefix)) {
        const rest = d.slice(prefix.length);
        const first = rest.split(this.#path.sep)[0];
        if (first) children.add(first);
      }
    }
    for (const f of this.files.keys()) {
      if (f.startsWith(prefix)) {
        const rest = f.slice(prefix.length);
        const first = rest.split(this.#path.sep)[0];
        if (first) children.add(first);
      }
    }
    return [...children].sort();
  }

  async stat(targetPath: string): Promise<{ size: number; isDirectory(): boolean; isFile(): boolean }> {
    this.calls.push(`stat:${targetPath}`);
    const resolved = this.#norm(targetPath);
    const file = this.files.get(resolved);
    if (file !== undefined) {
      return {
        isDirectory: () => false,
        isFile: () => true,
        size: file.byteLength,
      };
    }
    if (this.dirs.has(resolved)) {
      return {
        isDirectory: () => true,
        isFile: () => false,
        size: 0,
      };
    }
    throw makeErrno('ENOENT', `ENOENT: no such file or directory '${resolved}'`);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    this.calls.push(`rename:${oldPath}->${newPath}`);
    if (this.renameBehavior) {
      await this.renameBehavior(oldPath, newPath);
    }
    const src = this.#norm(oldPath);
    const dst = this.#norm(newPath);
    if (!this.dirs.has(src) && !this.files.has(src)) {
      throw makeErrno('ENOENT', `ENOENT: cannot rename '${src}'`);
    }
    if (this.dirs.has(dst) || this.files.has(dst)) {
      throw makeErrno('EEXIST', `EEXIST: destination already exists '${dst}'`);
    }

    const srcPrefix = `${src}${this.#path.sep}`;
    if (this.dirs.has(src)) {
      const movedDirs: string[] = [];
      for (const d of this.dirs) {
        if (d === src || d.startsWith(srcPrefix)) {
          movedDirs.push(d);
        }
      }
      for (const d of movedDirs) {
        this.dirs.delete(d);
        this.dirs.add(d === src ? dst : `${dst}${d.slice(src.length)}`);
      }
      const movedFiles: Array<[string, Buffer]> = [];
      for (const [f, buf] of this.files.entries()) {
        if (f.startsWith(srcPrefix)) {
          movedFiles.push([f, buf]);
        }
      }
      for (const [f, buf] of movedFiles) {
        this.files.delete(f);
        this.files.set(`${dst}${f.slice(src.length)}`, buf);
      }
      return;
    }

    const buf = this.files.get(src)!;
    this.files.delete(src);
    this.files.set(dst, buf);
  }

  async rm(targetPath: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    this.calls.push(`rm:${targetPath}`);
    this.#rmAttempt += 1;
    if (this.rmBehavior) {
      await this.rmBehavior(targetPath, this.#rmAttempt);
    }
    const resolved = this.#norm(targetPath);
    const exists = this.dirs.has(resolved) || this.files.has(resolved);
    if (!exists) {
      if (options?.force) return;
      throw makeErrno('ENOENT', `ENOENT: cannot remove '${resolved}'`);
    }
    const prefix = `${resolved}${this.#path.sep}`;
    for (const d of [...this.dirs]) {
      if (d === resolved || d.startsWith(prefix)) {
        this.dirs.delete(d);
      }
    }
    for (const f of [...this.files.keys()]) {
      if (f === resolved || f.startsWith(prefix)) {
        this.files.delete(f);
      }
    }
  }

  createWriteStream(filePath: string): Writable {
    this.calls.push(`createWriteStream:${filePath}`);
    const resolved = this.#norm(filePath);
    const commit = (buf: Buffer) => {
      this.files.set(resolved, buf);
    };
    if (this.writeStreamFactory) {
      return this.writeStreamFactory(resolved, commit);
    }
    return new InMemoryWritableStream(commit);
  }
}

function makeStreamResponse(
  chunks: Uint8Array[],
  status = 200,
  headers?: Record<string, string>
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(body, { status, headers });
}

function buildTestManifest(
  payloadA = Buffer.from('model-bytes-hello'),
  payloadB = Buffer.from('vocab-bytes')
): {
  manifest: readonly BergamotModelManifestEntry[];
  payloads: Record<string, Buffer>;
} {
  const urlA = 'https://storage.googleapis.com/moz-fx-translations-data/ja-en/model.jaen.bin.gz';
  const urlB = 'https://storage.googleapis.com/moz-fx-translations-data/ja-en/vocab.jaen.spm.gz';
  const manifest: BergamotModelManifestEntry[] = [
    {
      pairId: 'ja-en',
      from: 'ja',
      to: 'en',
      version: 'test-v1',
      license: 'MPL-2.0',
      totalBytes: payloadA.byteLength + payloadB.byteLength,
      artifacts: [
        {
          role: 'model',
          filename: 'model.jaen.bin.gz',
          url: urlA,
          bytes: payloadA.byteLength,
          sha256: sha256Hex(payloadA),
        },
        {
          role: 'vocab',
          filename: 'vocab.jaen.spm.gz',
          url: urlB,
          bytes: payloadB.byteLength,
          sha256: sha256Hex(payloadB),
        },
      ],
    },
  ];
  return {
    manifest,
    payloads: {
      [urlA]: payloadA,
      [urlB]: payloadB,
    },
  };
}

afterEach(() => {
  mock.timers.reset();
});

describe('BERGAMOT_MODEL_MANIFEST schema invariants', () => {
  it('validates all pinned entries have https allowlisted URLs, 64-hex SHA-256, safe filenames, and consistent totals', () => {
    assert.ok(BERGAMOT_MODEL_MANIFEST.length >= 6);

    const pairIds = new Set<string>();
    for (const entry of BERGAMOT_MODEL_MANIFEST) {
      assert.equal(PAIR_ID_REGEX.test(entry.pairId), true);
      assert.equal(entry.pairId, `${entry.from}-${entry.to}`);
      assert.equal(pairIds.has(entry.pairId), false);
      pairIds.add(entry.pairId);

      assert.ok(entry.version.trim().length > 0);
      assert.ok(entry.license.trim().length > 0);
      assert.ok(entry.artifacts.length >= 2);

      let sumBytes = 0;
      const filenames = new Set<string>();
      for (const artifact of entry.artifacts) {
        const parsed = assertAllowlistedHttpsUrl(artifact.url);
        assert.equal(parsed.protocol, 'https:');
        assert.equal(SHA256_HEX_REGEX.test(artifact.sha256), true);
        assert.equal(isSafeArtifactFilename(artifact.filename), true);
        assert.equal(filenames.has(artifact.filename), false);
        filenames.add(artifact.filename);
        assert.ok(artifact.bytes > 0);
        sumBytes += artifact.bytes;
      }
      assert.equal(entry.totalBytes, sumBytes);
    }

    assert.equal(pairIds.has('ja-en'), true);
    assert.equal(pairIds.has('zh-en'), true);
    assert.equal(pairIds.has('en-vi'), true);
  });
});

describe('planBergamotRoute', () => {
  it('normalizes BCP-47 region/case/whitespace and resolves direct, pivot, missing, noop, and unsupported routes', () => {
    assert.deepEqual(planBergamotRoute('ja-JP', 'en-US', ['ja-en']), {
      kind: 'direct',
      pairs: ['ja-en'],
    });

    assert.deepEqual(planBergamotRoute('  JA-jp ', ' en-US\n', ['ja-en']), {
      kind: 'direct',
      pairs: ['ja-en'],
    });

    assert.deepEqual(planBergamotRoute('ja', 'zh-CN', ['ja-en', 'en-zh']), {
      kind: 'pivot',
      pairs: ['ja-en', 'en-zh'],
    });

    assert.deepEqual(planBergamotRoute('ja', 'vi-VN', ['ja-en']), {
      kind: 'missing',
      requiredPairs: ['ja-en', 'en-vi'],
      missingPairs: ['en-vi'],
      isPivot: true,
    });

    assert.deepEqual(planBergamotRoute('ja', 'zh-CN', []), {
      kind: 'missing',
      requiredPairs: ['ja-en', 'en-zh'],
      missingPairs: ['ja-en', 'en-zh'],
      isPivot: true,
    });

    assert.deepEqual(planBergamotRoute('ja-JP', 'en-US', []), {
      kind: 'missing',
      requiredPairs: ['ja-en'],
      missingPairs: ['ja-en'],
      isPivot: false,
    });
  });

  it('guards empty/whitespace subtags before identity check and never emits en-en pivots', () => {
    assert.deepEqual(planBergamotRoute('', '', ['ja-en']), {
      kind: 'unsupported',
      sourceLang: '',
      targetLang: '',
    });
    assert.deepEqual(planBergamotRoute('   ', '  \n ', []), {
      kind: 'unsupported',
      sourceLang: '   ',
      targetLang: '  \n ',
    });
    assert.deepEqual(planBergamotRoute('ja', '   ', ['ja-en']), {
      kind: 'unsupported',
      sourceLang: 'ja',
      targetLang: '   ',
    });

    assert.deepEqual(planBergamotRoute('en', 'en', []), { kind: 'noop' });
    assert.deepEqual(planBergamotRoute('  EN-us ', 'en-GB', []), { kind: 'noop' });
    assert.deepEqual(planBergamotRoute('ja-JP', 'ja', []), { kind: 'noop' });

    assert.deepEqual(planBergamotRoute('en', 'xx', ['en-vi']), {
      kind: 'unsupported',
      sourceLang: 'en',
      targetLang: 'xx',
    });
    assert.deepEqual(planBergamotRoute('xx', 'en', ['ja-en']), {
      kind: 'unsupported',
      sourceLang: 'xx',
      targetLang: 'en',
    });
  });
});

describe('assertAllowlistedHttpsUrl & fetchWithAllowlistedRedirects', () => {
  it('rejects http:, credentials, non-default ports, and non-allowlisted hosts', () => {
    assert.throws(() => assertAllowlistedHttpsUrl('http://storage.googleapis.com/a'), /protocol/i);
    assert.throws(
      () => assertAllowlistedHttpsUrl('https://user:pass@storage.googleapis.com/a'),
      /credentials/i
    );
    assert.throws(
      () => assertAllowlistedHttpsUrl('https://storage.googleapis.com:8443/a'),
      /port/i
    );
    assert.throws(() => assertAllowlistedHttpsUrl('https://evil.example.com/a'), /host/i);
    assert.equal(
      assertAllowlistedHttpsUrl('https://storage.googleapis.com/a').hostname,
      'storage.googleapis.com'
    );
  });

  it('follows allowlisted https 302 redirects and cancels 3xx bodies', async () => {
    const cancelSpy = mock.fn(async () => undefined);
    const redirectBody = new ReadableStream<Uint8Array>({
      cancel: cancelSpy,
    });
    let callIdx = 0;
    const fetchMock = mock.fn<typeof fetch>(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(redirectBody, {
          status: 302,
          headers: { location: 'https://objects.githubusercontent.com/model.bin.gz' },
        });
      }
      return makeStreamResponse([Buffer.from('ok')]);
    });

    const res = await fetchWithAllowlistedRedirects(
      fetchMock,
      'https://github.com/mozilla/firefox-translations-models/raw/main/model.bin.gz'
    );

    assert.equal(res.ok, true);
    assert.equal(cancelSpy.mock.callCount(), 1);
    assert.equal(fetchMock.mock.callCount(), 2);
    assert.equal(
      fetchMock.mock.calls[0].arguments[0],
      'https://github.com/mozilla/firefox-translations-models/raw/main/model.bin.gz'
    );
    assert.equal(fetchMock.mock.calls[0].arguments[1]?.redirect, 'manual');
    assert.equal(
      fetchMock.mock.calls[1].arguments[0],
      'https://objects.githubusercontent.com/model.bin.gz'
    );
    assert.equal(fetchMock.mock.calls[1].arguments[1]?.redirect, 'manual');
  });

  it('rejects 302 redirect to http:// or non-allowlisted host BEFORE calling fetchImpl on the target', async () => {
    const fetchHttpDowngrade = mock.fn<typeof fetch>(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: 'http://storage.googleapis.com/downgrade.bin' },
      });
    });

    await assert.rejects(
      fetchWithAllowlistedRedirects(fetchHttpDowngrade, 'https://github.com/model.bin'),
      /protocol/i
    );
    assert.equal(fetchHttpDowngrade.mock.callCount(), 1);

    const fetchSsrf = mock.fn<typeof fetch>(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      });
    });

    await assert.rejects(
      fetchWithAllowlistedRedirects(fetchSsrf, 'https://github.com/model.bin'),
      /host/i
    );
    assert.equal(fetchSsrf.mock.callCount(), 1);
  });

  it('rejects redirect chains exceeding MAX_REDIRECTS and cleans up .tmp', async () => {
    const { manifest } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    const fetchLoop = mock.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      return new Response(null, {
        status: 302,
        headers: { location: `${url}?hop=next` },
      });
    });

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchLoop,
      manifest,
    });

    await assert.rejects(
      manager.downloadModel('ja-en'),
      new RegExp(`maximum redirect hops \\(${MAX_REDIRECTS}\\)`, 'i')
    );
    assert.equal(fetchLoop.mock.callCount(), MAX_REDIRECTS + 1);
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
  });

  it('cancels response body deterministically on non-2xx HTTP status', async () => {
    const cancelSpy = mock.fn(async () => undefined);
    const errBody = new ReadableStream<Uint8Array>({ cancel: cancelSpy });
    const fetchErr = mock.fn<typeof fetch>(async () => new Response(errBody, { status: 503 }));

    await assert.rejects(
      fetchWithAllowlistedRedirects(fetchErr, 'https://storage.googleapis.com/model.bin'),
      /HTTP 503/
    );
    assert.equal(cancelSpy.mock.callCount(), 1);
  });
});

describe('BergamotModelManager', () => {
  it('performs zero filesystem I/O in constructor and treats sweepStaleTempFiles ENOENT as a clean no-op', async () => {
    const memFs = new MemoryFs('linux');
    const warnSpy = mock.method(console, 'warn', () => {});

    try {
      const manager = new BergamotModelManager({
        userDataDir: '/app-data',
        targetPlatform: 'linux',
        fs: memFs,
      });

      assert.equal(memFs.calls.length, 0);
      await assert.doesNotReject(manager.sweepStaleTempFiles());
      assert.equal(warnSpy.mock.callCount(), 0);
    } finally {
      warnSpy.mock.restore();
    }
  });

  it('sweeps stale *.tmp and orphaned *.bak.* entries while preserving installed models', async () => {
    const memFs = new MemoryFs('linux');
    await memFs.mkdir('/app-data/translation-models/bergamot/ja-en', { recursive: true });
    await memFs.mkdir('/app-data/translation-models/bergamot/ja-en.tmp', { recursive: true });
    await memFs.mkdir('/app-data/translation-models/bergamot/zh-en.bak.12345', { recursive: true });
    memFs.files.set('/app-data/translation-models/bergamot/ja-en/model.bin', Buffer.from('ok'));
    memFs.files.set(
      '/app-data/translation-models/bergamot/ja-en.tmp/partial.bin',
      Buffer.from('bad')
    );
    memFs.files.set(
      '/app-data/translation-models/bergamot/zh-en.bak.12345/old.bin',
      Buffer.from('old')
    );

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
    });

    await manager.sweepStaleTempFiles();

    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en'), true);
    assert.equal(memFs.files.has('/app-data/translation-models/bergamot/ja-en/model.bin'), true);
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/zh-en.bak.12345'), false);
  });

  it('downloads, verifies SHA-256, reports all 3 listModels() BergamotModelState variants, and deletes cleanly (MultiOS win32 & linux)', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const { manifest, payloads } = buildTestManifest();
      const memFs = new MemoryFs(platform);
      const userDataDir =
        platform === 'win32'
          ? 'C:\\Users\\Test\\AppData\\Roaming\\YumeShelf'
          : '/home/test/.config/YumeShelf';

      let releaseSecondChunk!: () => void;
      const firstChunkDelivered = new Promise<void>((resolve) => {
        releaseSecondChunk = resolve;
      });
      let resumeStream!: () => void;
      const pauseGate = new Promise<void>((resolve) => {
        resumeStream = resolve;
      });

      const fetchMock = mock.fn<typeof fetch>(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        const buf = payloads[url];
        if (!buf) return new Response(null, { status: 404 });

        if (url.includes('model.jaen')) {
          const part1 = buf.subarray(0, 5);
          const part2 = buf.subarray(5);
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(part1);
              await pauseGate;
              controller.enqueue(part2);
              controller.close();
            },
          });
          return new Response(stream, { status: 200 });
        }
        return makeStreamResponse([buf]);
      });

      const manager = new BergamotModelManager({
        userDataDir,
        targetPlatform: platform,
        fs: memFs,
        fetch: fetchMock,
        manifest,
      });

      // 1. Before download: not-installed
      const before = await manager.listModels();
      assert.equal(before.length, 1);
      assert.deepEqual(before[0].state, { kind: 'not-installed' });

      const progressEvents: number[] = [];
      const downloadPromise = manager.downloadModel('ja-en', {
        onProgress: (p) => {
          progressEvents.push(p.downloadedBytes);
          if (p.downloadedBytes >= 5) {
            releaseSecondChunk();
          }
        },
      });

      // 2. Mid-flight: downloading
      await firstChunkDelivered;
      const mid = await manager.listModels();
      assert.deepEqual(mid[0].state, {
        kind: 'downloading',
        downloadedBytes: 5,
        totalBytes: manifest[0].totalBytes,
        percent: Math.round((5 / manifest[0].totalBytes) * 100),
      });

      resumeStream();
      const installed = await downloadPromise;
      assert.equal(installed.pairId, 'ja-en');
      assert.equal(installed.sizeBytes, manifest[0].totalBytes);
      assert.equal(progressEvents[progressEvents.length - 1], manifest[0].totalBytes);

      // 3. After atomic rename: installed
      const after = await manager.listModels();
      assert.deepEqual(after[0].state, {
        kind: 'installed',
        sizeBytes: manifest[0].totalBytes,
      });

      // 4. After deleteModel: reverts to not-installed
      await manager.deleteModel('ja-en');
      const afterDelete = await manager.listModels();
      assert.deepEqual(afterDelete[0].state, { kind: 'not-installed' });
      assert.equal(await manager.getInstalledModelFiles('ja-en'), null);
    }
  });

  it('rejects byte-ceiling overruns and cleans up .tmp', async () => {
    const { manifest, payloads } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    const urlA = manifest[0].artifacts[0].url;
    const oversized = Buffer.concat([payloads[urlA], Buffer.from('EXTRA')]);

    const fetchMock = mock.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === urlA) return makeStreamResponse([oversized]);
      return makeStreamResponse([payloads[url]]);
    });

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchMock,
      manifest,
    });

    await assert.rejects(manager.downloadModel('ja-en'), /exceeded byte ceiling/i);
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en'), false);
  });

  it('rejects SHA-256 mismatch and removes all .tmp artifacts', async () => {
    const { manifest, payloads } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    const urlA = manifest[0].artifacts[0].url;
    const corrupted = Buffer.from(payloads[urlA]);
    corrupted[0] ^= 0xff;

    const fetchMock = mock.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === urlA) return makeStreamResponse([corrupted]);
      return makeStreamResponse([payloads[url]]);
    });

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchMock,
      manifest,
    });

    await assert.rejects(manager.downloadModel('ja-en'), /SHA-256 mismatch/i);
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
    assert.equal(await manager.getInstalledModelFiles('ja-en'), null);
  });

  it('aborts hung fetchImpl on requestTimeoutMs using fake timers', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const { manifest } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    let markFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });

    const fetchHung = mock.fn<typeof fetch>((_input, init) => {
      markFetchStarted();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('aborted'));
        });
      });
    });

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchHung,
      manifest,
      requestTimeoutMs: 5_000,
    });

    const promise = manager.downloadModel('ja-en');
    const assertion = assert.rejects(promise, /Request timed out after 5000ms/i);
    await fetchStarted;
    await advanceTimersAsync(5_000);
    await assertion;
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
  });

  it('aborts stalled stream on idleReadTimeoutMs with zero unhandled rejections using fake timers', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const { manifest } = buildTestManifest();
      const memFs = new MemoryFs('linux');
      const cancelSpy = mock.fn(async () => undefined);
      let markChunkReceived!: () => void;
      const chunkReceived = new Promise<void>((resolve) => {
        markChunkReceived = resolve;
      });

      const fetchStalled = mock.fn<typeof fetch>(async () => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Buffer.from('mod'));
          },
          cancel: cancelSpy,
        });
        return new Response(body, { status: 200 });
      });

      const manager = new BergamotModelManager({
        userDataDir: '/app-data',
        targetPlatform: 'linux',
        fs: memFs,
        fetch: fetchStalled,
        manifest,
        idleReadTimeoutMs: 2_000,
      });

      const promise = manager.downloadModel('ja-en', {
        onProgress: (p) => {
          if (p.downloadedBytes >= 3) {
            markChunkReceived();
          }
        },
      });
      const assertion = assert.rejects(promise, /stalled after 2000ms/i);
      await chunkReceived;
      await new Promise<void>((resolve) => setImmediate(resolve));
      await advanceTimersAsync(2_000);
      await assertion;

      assert.ok(cancelSpy.mock.callCount() > 0);
      assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
      assert.equal(unhandled.length, 0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('enforces stream backpressure (waits for drain when write returns false) and aborts promptly while paused on drain', async () => {
    const payloadA = Buffer.from('chunk-1-chunk-2');
    const payloadB = Buffer.from('vocab');
    const { manifest, payloads } = buildTestManifest(payloadA, payloadB);

    // Part A: waits for 'drain' before proceeding to next chunk
    {
      const memFs = new MemoryFs('linux');
      const createdStreams: InMemoryWritableStream[] = [];
      let writeCount = 0;
      let markFirstWriteHit!: () => void;
      const firstWriteHit = new Promise<void>((resolve) => {
        markFirstWriteHit = resolve;
      });
      memFs.writeStreamFactory = (_filePath, commit) => {
        const ws = new InMemoryWritableStream(commit, () => {
          writeCount += 1;
          if (writeCount === 1) {
            markFirstWriteHit();
            return false; // Return false on first write to trigger backpressure
          }
          return true;
        });
        createdStreams.push(ws);
        return ws;
      };

      const fetchMock = mock.fn<typeof fetch>(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('model.jaen')) {
          return makeStreamResponse([payloadA.subarray(0, 7), payloadA.subarray(7)]);
        }
        return makeStreamResponse([payloads[url]]);
      });

      const manager = new BergamotModelManager({
        userDataDir: '/app-data',
        targetPlatform: 'linux',
        fs: memFs,
        fetch: fetchMock,
        manifest,
      });

      const downloadPromise = manager.downloadModel('ja-en');
      await firstWriteHit;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(writeCount, 1);

      createdStreams[0].resumeDrain();
      const installed = await downloadPromise;
      assert.equal(installed.pairId, 'ja-en');
      assert.equal(writeCount, 3); // 2 chunks for model + 1 chunk for vocab
    }

    // Part B: aborts promptly when AbortSignal fires while paused on 'drain'
    {
      const memFs = new MemoryFs('linux');
      let pausedOnFirstWrite!: () => void;
      const firstWriteHit = new Promise<void>((resolve) => {
        pausedOnFirstWrite = resolve;
      });
      memFs.writeStreamFactory = (_filePath, commit) => {
        return new InMemoryWritableStream(commit, () => {
          pausedOnFirstWrite();
          return false; // Never drains
        });
      };

      const fetchMock = mock.fn<typeof fetch>(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        return makeStreamResponse([payloads[url]]);
      });

      const manager = new BergamotModelManager({
        userDataDir: '/app-data',
        targetPlatform: 'linux',
        fs: memFs,
        fetch: fetchMock,
        manifest,
      });

      const controller = new AbortController();
      const promise = manager.downloadModel('ja-en', { signal: controller.signal });
      await firstWriteHit;
      controller.abort(new Error('user-cancelled-on-drain'));

      await assert.rejects(promise, /abort|user-cancelled-on-drain/i);
      assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
    }
  });

  it('cleans up .tmp and releases lock when onProgress callback throws', async () => {
    const { manifest, payloads } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    const fetchMock = mock.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      return makeStreamResponse([payloads[url]]);
    });

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchMock,
      manifest,
    });

    await assert.rejects(
      manager.downloadModel('ja-en', {
        onProgress: () => {
          throw new Error('progress-ui-boom');
        },
      }),
      /progress-ui-boom/
    );

    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);

    // Lock must be released so retry succeeds
    const retryInstalled = await manager.downloadModel('ja-en');
    assert.equal(retryInstalled.pairId, 'ja-en');
  });

  it('rejects path-traversal pairId inputs across downloadModel, deleteModel, and getInstalledModelFiles', async () => {
    const memFs = new MemoryFs('linux');
    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
    });

    const badIds = ['../evil', 'ja-en/../../etc', 'JA-EN', 'a-b', 'ja-en\\..\\x', ''];
    for (const badId of badIds) {
      await assert.rejects(manager.downloadModel(badId), /Invalid Bergamot model pairId/i);
      await assert.rejects(manager.deleteModel(badId), /Invalid Bergamot model pairId/i);
      await assert.rejects(
        manager.getInstalledModelFiles(badId),
        /Invalid Bergamot model pairId/i
      );
    }
  });

  it('enforces unified activePairOps lock across download-vs-download, delete-during-download, and download-during-delete', async () => {
    const { manifest, payloads } = buildTestManifest();
    const memFs = new MemoryFs('linux');

    let releaseDownload!: () => void;
    const downloadGate = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    let downloadStarted!: () => void;
    const downloadStartedPromise = new Promise<void>((resolve) => {
      downloadStarted = resolve;
    });

    const fetchMock = mock.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('model.jaen')) {
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            downloadStarted();
            await downloadGate;
            controller.enqueue(payloads[url]);
            controller.close();
          },
        });
        return new Response(body, { status: 200 });
      }
      return makeStreamResponse([payloads[url]]);
    });

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchMock,
      manifest,
    });

    const firstDownload = manager.downloadModel('ja-en');
    await downloadStartedPromise;

    await assert.rejects(manager.downloadModel('ja-en'), /downloading/i);
    await assert.rejects(manager.deleteModel('ja-en'), /downloading/i);

    releaseDownload();
    await firstDownload;

    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    let deleteStarted!: () => void;
    const deleteStartedPromise = new Promise<void>((resolve) => {
      deleteStarted = resolve;
    });
    memFs.rmBehavior = async () => {
      deleteStarted();
      await deleteGate;
    };

    const deletePromise = manager.deleteModel('ja-en');
    await deleteStartedPromise;

    await assert.rejects(manager.downloadModel('ja-en'), /deleting/i);
    await assert.rejects(manager.deleteModel('ja-en'), /deleting/i);

    releaseDelete();
    await deletePromise;

    memFs.rmBehavior = undefined;
    assert.equal(await manager.getInstalledModelFiles('ja-en'), null);
  });

  it('cancels mid-stream via AbortSignal, releases lock, and cleans up .tmp', async () => {
    const { manifest } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    let chunkSent!: () => void;
    const chunkSentPromise = new Promise<void>((resolve) => {
      chunkSent = resolve;
    });

    const fetchMock = mock.fn<typeof fetch>(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from('part'));
          chunkSent();
        },
      });
      return new Response(body, { status: 200 });
    });

    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchMock,
      manifest,
    });

    const controller = new AbortController();
    const promise = manager.downloadModel('ja-en', { signal: controller.signal });
    await chunkSentPromise;
    controller.abort(new Error('cancelled-by-user'));

    await assert.rejects(promise, /cancelled-by-user/);
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
    assert.deepEqual((await manager.listModels())[0].state, { kind: 'not-installed' });
  });

  it('retries transient EBUSY/EPERM errors on deleteModel with bounded backoff via injected sleep seam', async () => {
    const { manifest, payloads } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    const fetchMock = mock.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      return makeStreamResponse([payloads[url]]);
    });
    const sleepCalls: number[] = [];
    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchMock,
      manifest,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    await manager.downloadModel('ja-en');

    let deleteCalls = 0;
    memFs.rmBehavior = async () => {
      deleteCalls += 1;
      if (deleteCalls === 1) throw makeErrno('EBUSY', 'resource busy');
      if (deleteCalls === 2) throw makeErrno('EPERM', 'operation not permitted');
    };

    await assert.doesNotReject(manager.deleteModel('ja-en'));
    assert.equal(deleteCalls, 3);
    assert.deepEqual(sleepCalls, [50, 100]);
    assert.equal(await manager.getInstalledModelFiles('ja-en'), null);
  });

  it('atomically swaps existing installation via backup sibling and rolls back on swap failure', async () => {
    const { manifest, payloads } = buildTestManifest();
    const memFs = new MemoryFs('linux');
    const fetchMock = mock.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      return makeStreamResponse([payloads[url]]);
    });
    const manager = new BergamotModelManager({
      userDataDir: '/app-data',
      targetPlatform: 'linux',
      fs: memFs,
      fetch: fetchMock,
      manifest,
      now: () => 1700000000000,
    });

    await manager.downloadModel('ja-en');
    assert.notEqual(await manager.getInstalledModelFiles('ja-en'), null);

    await manager.downloadModel('ja-en');
    assert.equal(
      memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.bak.1700000000000'),
      false
    );
    assert.notEqual(await manager.getInstalledModelFiles('ja-en'), null);

    memFs.renameBehavior = async (oldPath, newPath) => {
      if (oldPath.endsWith('ja-en.tmp') && newPath.endsWith('/ja-en')) {
        throw makeErrno('EACCES', 'simulated swap failure');
      }
    };

    await assert.rejects(manager.downloadModel('ja-en'), /simulated swap failure/);
    memFs.renameBehavior = undefined;
    assert.equal(memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.tmp'), false);
    assert.equal(
      memFs.dirs.has('/app-data/translation-models/bergamot/ja-en.bak.1700000000000'),
      false
    );
    assert.notEqual(await manager.getInstalledModelFiles('ja-en'), null);
  });
});
