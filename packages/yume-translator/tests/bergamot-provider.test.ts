import { EventEmitter, getEventListeners } from 'node:events';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { TranslationError, TranslationPipeline } from '../dist/index.js';
import type { TranslationLogger } from '../dist/index.js';
import {
  BERGAMOT_MODEL_MANIFEST,
  BergamotTranslationProvider,
  BergamotWorkerHost,
  MAX_LOADED_MODELS,
  createBergamotWorkerMessageHandler,
  resolveBergamotWasmAssets,
  type BergamotLoadedModel,
  type BergamotModelListItem,
  type BergamotWorkerProcess,
  type BergamotWorkerRequest,
  type BergamotWorkerResponse,
} from '@yumeshelf/translator/bergamot';

const winUserDirRegex =
  /(?:[a-zA-Z]:(?:\\\\|\\|\/)(?:Users|Documents and Settings)(?:\\\\|\\|\/)[^\\\/":,;*?<>|\r\n]+)(?=(?:\\\\|\\|\/|"|'|`|\)|\]|:|,|;|\r?\n|$))/gi;
const macUserDirRegex =
  /(?:\/Users\/[^/":,;*?<>|\r\n]+)(?=(?:\/|"|'|`|\)|\]|:|,|;|\r?\n|$))/gi;
const linuxUserDirRegex =
  /(?:\/home\/[^/":,;*?<>|\r\n]+)(?=(?:\/|"|'|`|\)|\]|:|,|;|\r?\n|$))/g;

function sanitizeMessage(text: string): string {
  return text
    .replace(winUserDirRegex, '<USER_DIR>')
    .replace(macUserDirRegex, '<USER_DIR>')
    .replace(linuxUserDirRegex, '<USER_DIR>');
}

async function advanceTimersAsync(ms: number): Promise<void> {
  mock.timers.tick(ms);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function flushTurns(count = 2): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class FakeUtilityProcess extends EventEmitter implements BergamotWorkerProcess {
  readonly pid?: number;
  readonly sentMessages: BergamotWorkerRequest[] = [];
  readonly killSpy = mock.fn<() => boolean>(() => {
    if (this.autoExitOnKill) {
      queueMicrotask(() => this.emitExit(0));
    }
    return true;
  });
  autoExitOnKill = true;
  #exited = false;
  onPostMessage?: (msg: BergamotWorkerRequest, proc: FakeUtilityProcess) => void;

  constructor(pid?: number) {
    super();
    this.pid = pid;
  }

  postMessage(message: unknown): void {
    const req = message as BergamotWorkerRequest;
    this.sentMessages.push(req);
    this.onPostMessage?.(req, this);
  }

  kill(): boolean {
    return this.killSpy();
  }

  emitReady(): void {
    this.emit('message', { type: 'ready' } satisfies BergamotWorkerResponse);
  }

  emitResponse(res: BergamotWorkerResponse): void {
    this.emit('message', res);
  }

  emitExit(code: number): void {
    if (this.#exited) return;
    this.#exited = true;
    this.emit('exit', code);
  }
}

function makeFakeModelManager(installedPairs: readonly string[]) {
  const installedSet = new Set(installedPairs);
  return {
    manifest: BERGAMOT_MODEL_MANIFEST,
    listModels: mock.fn(async (): Promise<BergamotModelListItem[]> =>
      BERGAMOT_MODEL_MANIFEST.map((entry) => ({
        pairId: entry.pairId,
        from: entry.from,
        to: entry.to,
        version: entry.version,
        license: entry.license,
        totalBytes: entry.totalBytes,
        state: installedSet.has(entry.pairId)
          ? { kind: 'installed' as const, sizeBytes: entry.totalBytes }
          : { kind: 'not-installed' as const },
      }))
    ),
    getInstalledModelFiles: mock.fn(async (pairId: string) => {
      if (!installedSet.has(pairId)) return null;
      return {
        pairId,
        dir: `/models/${pairId}`,
        sizeBytes: 1000,
        files: { model: `/models/${pairId}/model.bin.gz` },
      };
    }),
  };
}

function makeLogger() {
  return {
    warn: mock.fn<(message: string, context?: Readonly<Record<string, unknown>>) => void>(),
    error: mock.fn<(message: string, context?: Readonly<Record<string, unknown>>) => void>(),
  } satisfies TranslationLogger;
}

afterEach(() => {
  mock.timers.reset();
});

describe('resolveBergamotWasmAssets', () => {
  it('resolves unpackaged dev paths and rewrites packaged app.asar paths across POSIX and Windows separators', () => {
    assert.deepEqual(
      resolveBergamotWasmAssets('/repo/node_modules/@browsermt/bergamot-translator/package.json'),
      {
        workerScriptPath:
          '/repo/node_modules/@browsermt/bergamot-translator/worker/bergamot-translator-worker.js',
        wasmPath:
          '/repo/node_modules/@browsermt/bergamot-translator/worker/bergamot-translator-worker.wasm',
      }
    );

    assert.deepEqual(
      resolveBergamotWasmAssets(
        '/opt/YumeShelf/resources/app.asar/node_modules/@browsermt/bergamot-translator/package.json'
      ),
      {
        workerScriptPath:
          '/opt/YumeShelf/resources/app.asar.unpacked/node_modules/@browsermt/bergamot-translator/worker/bergamot-translator-worker.js',
        wasmPath:
          '/opt/YumeShelf/resources/app.asar.unpacked/node_modules/@browsermt/bergamot-translator/worker/bergamot-translator-worker.wasm',
      }
    );

    assert.deepEqual(
      resolveBergamotWasmAssets(
        'C:\\Program Files\\YumeShelf\\resources\\app.asar\\node_modules\\@browsermt\\bergamot-translator\\package.json'
      ),
      {
        workerScriptPath:
          'C:\\Program Files\\YumeShelf\\resources\\app.asar.unpacked\\node_modules\\@browsermt\\bergamot-translator\\worker\\bergamot-translator-worker.js',
        wasmPath:
          'C:\\Program Files\\YumeShelf\\resources\\app.asar.unpacked\\node_modules\\@browsermt\\bergamot-translator\\worker\\bergamot-translator-worker.wasm',
      }
    );

    // Unrelated segments containing app.asar prefix are not mutated
    assert.deepEqual(
      resolveBergamotWasmAssets(
        '/opt/my-app.asar.bak/node_modules/@browsermt/bergamot-translator/package.json'
      ),
      {
        workerScriptPath:
          '/opt/my-app.asar.bak/node_modules/@browsermt/bergamot-translator/worker/bergamot-translator-worker.js',
        wasmPath:
          '/opt/my-app.asar.bak/node_modules/@browsermt/bergamot-translator/worker/bergamot-translator-worker.wasm',
      }
    );
  });
});

describe('bergamot-worker LRU model cache & message handler', () => {
  it('caps loaded models at MAX_LOADED_MODELS = 2, evicts and disposes oldest pair before loading 3rd, and reports loadedPairs', async () => {
    assert.equal(MAX_LOADED_MODELS, 2);
    const disposedOrder: string[] = [];
    const responses: BergamotWorkerResponse[] = [];

    const handler = createBergamotWorkerMessageHandler({
      loadModel: async (pairId): Promise<BergamotLoadedModel> => ({
        translate: (texts) => texts.map((t) => `[${pairId}]${t}`),
        dispose: () => {
          disposedOrder.push(pairId);
        },
      }),
      postMessage: (res) => responses.push(res),
    });

    await handler.handleMessage({
      type: 'translate',
      requestId: 'r1',
      pairId: 'ja-en',
      modelDir: '/m/ja-en',
      texts: ['あ'],
    });
    await handler.handleMessage({
      type: 'translate',
      requestId: 'r2',
      pairId: 'en-vi',
      modelDir: '/m/en-vi',
      texts: ['a'],
    });
    assert.deepEqual(handler.getLoadedPairs(), ['ja-en', 'en-vi']);
    assert.deepEqual(disposedOrder, []);

    // Loading 3rd pair must evict and dispose 'ja-en'
    await handler.handleMessage({
      type: 'translate',
      requestId: 'r3',
      pairId: 'zh-en',
      modelDir: '/m/zh-en',
      texts: ['中'],
    });
    assert.deepEqual(disposedOrder, ['ja-en']);
    assert.deepEqual(handler.getLoadedPairs(), ['en-vi', 'zh-en']);
    assert.equal(responses[2].type, 'result');
    if (responses[2].type === 'result') {
      assert.equal(responses[2].requestId, 'r3');
      assert.deepEqual(responses[2].loadedPairs, ['en-vi', 'zh-en']);
    }
  });

  it('deduplicates concurrent same-pair loads and prevents evicting models currently in use', async () => {
    const loadCalls: string[] = [];
    const disposed: string[] = [];
    const responses: BergamotWorkerResponse[] = [];
    const releaseTranslates: Record<string, Array<() => void>> = {
      'ja-en': [],
      'en-vi': [],
      'zh-en': [],
    };
    const loadStarted: Record<string, ReturnType<typeof createDeferred>> = {
      'ja-en': createDeferred(),
      'en-vi': createDeferred(),
      'zh-en': createDeferred(),
    };
    const loadGate: Record<string, ReturnType<typeof createDeferred>> = {
      'ja-en': createDeferred(),
      'en-vi': createDeferred(),
      'zh-en': createDeferred(),
    };
    const translateStarted: Record<string, ReturnType<typeof createDeferred>> = {
      'ja-en': createDeferred(),
      'en-vi': createDeferred(),
      'zh-en': createDeferred(),
    };

    const handler = createBergamotWorkerMessageHandler({
      maxLoadedModels: 2,
      loadModel: async (pairId): Promise<BergamotLoadedModel> => {
        loadCalls.push(pairId);
        loadStarted[pairId]?.resolve();
        await loadGate[pairId]?.promise;
        return {
          translate: async (texts) => {
            translateStarted[pairId]?.resolve();
            await new Promise<void>((resolve) => {
              releaseTranslates[pairId]?.push(resolve);
            });
            return texts.map((t) => `[${pairId}]${t}`);
          },
          dispose: () => {
            disposed.push(pairId);
          },
        };
      },
      postMessage: (res) => responses.push(res),
    });

    // Two concurrent requests for the same pair should only load once
    const p1 = handler.handleMessage({
      type: 'translate',
      requestId: 'r1',
      pairId: 'ja-en',
      modelDir: '/m/ja-en',
      texts: ['あ'],
    });
    const p2 = handler.handleMessage({
      type: 'translate',
      requestId: 'r2',
      pairId: 'ja-en',
      modelDir: '/m/ja-en',
      texts: ['い'],
    });
    const p3 = handler.handleMessage({
      type: 'translate',
      requestId: 'r3',
      pairId: 'en-vi',
      modelDir: '/m/en-vi',
      texts: ['a'],
    });

    await Promise.all([loadStarted['ja-en'].promise, loadStarted['en-vi'].promise]);
    loadGate['ja-en'].resolve();
    loadGate['en-vi'].resolve();

    await Promise.all([translateStarted['ja-en'].promise, translateStarted['en-vi'].promise]);
    assert.equal(loadCalls.filter((id) => id === 'ja-en').length, 1);
    assert.equal(handler.getLoadedPairs().length, 2);

    // 3rd distinct pair must wait while both loaded models are in use (no eviction yet)
    const p4 = handler.handleMessage({
      type: 'translate',
      requestId: 'r4',
      pairId: 'zh-en',
      modelDir: '/m/zh-en',
      texts: ['中'],
    });
    await flushTurns(2);
    assert.deepEqual(disposed, []);
    assert.equal(loadCalls.includes('zh-en'), false);

    // Releasing en-vi allows zh-en to evict en-vi while ja-en is still in use
    for (const release of releaseTranslates['en-vi']) release();
    await p3;
    await loadStarted['zh-en'].promise;
    loadGate['zh-en'].resolve();
    await translateStarted['zh-en'].promise;
    assert.deepEqual(disposed, ['en-vi']);
    assert.deepEqual(handler.getLoadedPairs(), ['ja-en', 'zh-en']);

    for (const release of releaseTranslates['ja-en']) release();
    for (const release of releaseTranslates['zh-en']) release();
    await Promise.all([p1, p2, p4]);
    assert.equal(responses.filter((r) => r.type === 'result').length, 4);
  });

  it('includes loadedPairs on error responses and updates BergamotWorkerHost tracking even on error', async () => {
    const responses: BergamotWorkerResponse[] = [];
    const handler = createBergamotWorkerMessageHandler({
      loadModel: async (): Promise<BergamotLoadedModel> => ({
        translate: async () => {
          throw new Error('WASM decode error');
        },
        dispose: () => {},
      }),
      postMessage: (res) => responses.push(res),
    });

    await handler.handleMessage({
      type: 'translate',
      requestId: 'err-1',
      pairId: 'ja-en',
      modelDir: '/m/ja-en',
      texts: ['あ'],
    });
    assert.equal(responses[0].type, 'error');
    if (responses[0].type === 'error') {
      assert.equal(responses[0].requestId, 'err-1');
      assert.equal(responses[0].code, 'TRANSLATE_FAILED');
      assert.deepEqual(responses[0].loadedPairs, ['ja-en']);
    }

    // Verify BergamotWorkerHost updates loadedPairs on error responses
    const host = new BergamotWorkerHost({
      spawnProcess: () => {
        const proc = new FakeUtilityProcess(3030);
        proc.onPostMessage = (msg, p) => {
          if (msg.type === 'translate') {
            p.emitResponse({
              type: 'error',
              requestId: msg.requestId,
              code: 'TRANSLATE_FAILED',
              message: 'WASM decode error',
              loadedPairs: ['ja-en'],
            });
          }
        };
        queueMicrotask(() => proc.emitReady());
        return proc;
      },
    });

    await assert.rejects(host.translate('ja-en', '/m/ja-en', ['あ']), /WASM decode error/);
    assert.deepEqual(host.getStatus().loadedPairs, ['ja-en']);
    await host.dispose();
  });
});

describe('BergamotWorkerHost lifecycle, teardown & diagnostics', () => {
  it('enforces single-flight spawn for concurrent translate() calls and updates loadedPairs from worker responses', async () => {
    const procs: FakeUtilityProcess[] = [];
    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(1001);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({
            type: 'result',
            requestId: msg.requestId,
            translations: msg.texts.map((t) => `TR:${t}`),
            loadedPairs: [msg.pairId],
          });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess });
    const [r1, r2] = await Promise.all([
      host.translate('ja-en', '/m/ja-en', ['金']),
      host.translate('ja-en', '/m/ja-en', ['銀']),
    ]);

    assert.equal(spawnProcess.mock.callCount(), 1);
    assert.deepEqual(r1, ['TR:金']);
    assert.deepEqual(r2, ['TR:銀']);
    const status = host.getStatus();
    assert.equal(status.loaded, true);
    assert.deepEqual(status.loadedPairs, ['ja-en']);
    assert.equal(status.pid, 1001);

    await host.dispose();
  });

  it('rejects pre-aborted AbortSignal with ABORTED without spawning a worker', async () => {
    const spawnProcess = mock.fn(() => new FakeUtilityProcess(1002));
    const host = new BergamotWorkerHost({ spawnProcess });
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      host.translate('ja-en', '/m/ja-en', ['金'], controller.signal),
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );
    assert.equal(spawnProcess.mock.callCount(), 0);
  });

  it('rejects with WORKER_CRASHED when worker exits before ready and logs sanitized error diagnostics', async () => {
    const logger = makeLogger();
    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(2002);
      queueMicrotask(() => proc.emitExit(137));
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, logger });
    await assert.rejects(
      host.translate('ja-en', '/m/ja-en', ['金']),
      (err: unknown) => err instanceof TranslationError && err.code === 'WORKER_CRASHED'
    );

    assert.ok(
      logger.error.mock.calls.some((call) => {
        const [msg, ctx] = call.arguments;
        return (
          msg === '[bergamot-worker] Unexpected worker exit' &&
          ctx?.exitCode === 137 &&
          ctx?.pid === 2002 &&
          ctx?.pendingRequests === 0
        );
      })
    );
  });

  it('times out worker startup at startTimeoutMs, escalates through stopping, rejects WORKER_CRASHED, and allows clean respawn', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const logger = makeLogger();
    let spawnCount = 0;

    const spawnProcess = mock.fn(() => {
      spawnCount += 1;
      const proc = new FakeUtilityProcess(3000 + spawnCount);
      if (spawnCount === 2) {
        proc.onPostMessage = (msg, p) => {
          if (msg.type === 'translate') {
            p.emitResponse({
              type: 'result',
              requestId: msg.requestId,
              translations: msg.texts.map((t) => `OK:${t}`),
              loadedPairs: [msg.pairId],
            });
          }
        };
        queueMicrotask(() => proc.emitReady());
      }
      // First spawn never emits ready
      return proc;
    });

    const host = new BergamotWorkerHost({
      spawnProcess,
      logger,
      startTimeoutMs: 5_000,
      killGraceMs: 500,
    });

    const first = host.translate('ja-en', '/m/ja-en', ['金']);
    const firstAssert = assert.rejects(
      first,
      (err: unknown) => err instanceof TranslationError && err.code === 'WORKER_CRASHED'
    );

    await advanceTimersAsync(5_000);
    await firstAssert;

    // Flush microtask for child.kill() -> exit
    await advanceTimersAsync(10);

    assert.ok(
      logger.error.mock.calls.some((call) => {
        const [msg, ctx] = call.arguments;
        return (
          msg === '[bergamot-worker] Worker startup timed out' &&
          ctx?.pid === 3001 &&
          ctx?.startTimeoutMs === 5_000
        );
      })
    );

    // Subsequent call cleanly respawns
    const second = await host.translate('ja-en', '/m/ja-en', ['金']);
    assert.deepEqual(second, ['OK:金']);
    assert.equal(spawnProcess.mock.callCount(), 2);
    await host.dispose();
  });

  it('rejects in-flight translate() with ABORTED (not WORKER_CRASHED) on unload(), and blocks post-dispose spawns', async () => {
    const procs: FakeUtilityProcess[] = [];
    const translateDispatched = createDeferred();
    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(4001);
      proc.onPostMessage = (msg) => {
        if (msg.type === 'translate') {
          translateDispatched.resolve();
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess });
    const inFlight = host.translate('ja-en', '/m/ja-en', ['金']);

    // Wait for worker ready + translate message dispatched
    await translateDispatched.promise;
    const unloadPromise = host.unload();

    await assert.rejects(
      inFlight,
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );
    await unloadPromise;
    assert.equal(host.getStatus().loaded, false);

    await host.dispose();
    await assert.rejects(
      host.translate('ja-en', '/m/ja-en', ['金']),
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );
    assert.equal(spawnProcess.mock.callCount(), 1);
  });

  it('cleans up AbortSignal listeners across multiple sequential chunks (zero listener leaks)', async () => {
    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(5001);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({
            type: 'result',
            requestId: msg.requestId,
            translations: msg.texts.map((t) => `T:${t}`),
          });
        }
      };
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess });
    const controller = new AbortController();

    for (let i = 0; i < 5; i++) {
      await host.translate('ja-en', '/m/ja-en', [`item-${i}`], controller.signal);
    }

    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    await host.dispose();
  });

  it('sanitizes user paths in worker error responses', async () => {
    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(5100);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({
            type: 'error',
            requestId: msg.requestId,
            code: 'MODEL_LOAD_FAILED',
            message:
              'Failed to open C:\\Users\\alice\\AppData\\Roaming\\YumeShelf\\models\\ja-en\\model.bin',
          });
        }
      };
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, sanitizeMessage });
    await assert.rejects(host.translate('ja-en', '/m/ja-en', ['金']), (err: unknown) => {
      if (!(err instanceof TranslationError)) return false;
      assert.ok(err.message.includes('<USER_DIR>'));
      assert.ok(!err.message.includes('alice'));
      return true;
    });
    await host.dispose();
  });

  it('recovers cleanly with respawn after unexpected mid-flight crash', async () => {
    const logger = makeLogger();
    let count = 0;
    const spawnProcess = mock.fn(() => {
      count += 1;
      const proc = new FakeUtilityProcess(6000 + count);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          if (count === 1) {
            p.emitExit(139);
          } else {
            p.emitResponse({
              type: 'result',
              requestId: msg.requestId,
              translations: ['Gold'],
              loadedPairs: ['ja-en'],
            });
          }
        }
      };
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, logger });

    await assert.rejects(
      host.translate('ja-en', '/m/ja-en', ['金']),
      (err: unknown) => err instanceof TranslationError && err.code === 'WORKER_CRASHED'
    );
    assert.ok(
      logger.error.mock.calls.some((call) => {
        const [msg, ctx] = call.arguments;
        return (
          msg === '[bergamot-worker] Unexpected worker exit' &&
          ctx?.exitCode === 139 &&
          ctx?.pid === 6001 &&
          ctx?.pendingRequests === 1
        );
      })
    );

    const recovered = await host.translate('ja-en', '/m/ja-en', ['金']);
    assert.deepEqual(recovered, ['Gold']);
    assert.equal(spawnProcess.mock.callCount(), 2);
    await host.dispose();
  });

  it('escalates two-stage teardown (zero-arg child.kill() -> killGraceMs -> forceKillPid) and handles ESRCH cleanly', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const logger = makeLogger();
    const procs: FakeUtilityProcess[] = [];

    const forceKillPid = mock.fn((_pid: number) => {
      throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    });

    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(7001);
      proc.autoExitOnKill = false; // Simulate hung worker ignoring SIGTERM
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({
      spawnProcess,
      forceKillPid,
      logger,
      cancelGraceMs: 200,
      killGraceMs: 300,
    });

    const controller = new AbortController();
    const reqPromise = host.translate('ja-en', '/m/ja-en', ['金'], controller.signal);
    await advanceTimersAsync(10);

    // Abort mid-flight on hung worker
    controller.abort();
    const reqAssert = assert.rejects(
      reqPromise,
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );

    // Advance past cancelGraceMs (200ms) -> triggers stage 1 child.kill() with 0 args
    await advanceTimersAsync(200);
    await reqAssert;
    assert.equal(procs[0].killSpy.mock.callCount(), 1);
    assert.equal(procs[0].killSpy.mock.calls[0].arguments.length, 0);

    // Advance past killGraceMs (300ms) -> triggers stage 2 forceKillPid(7001) with ESRCH
    await advanceTimersAsync(300);
    assert.ok(forceKillPid.mock.calls.some((call) => call.arguments[0] === 7001));
    assert.ok(
      logger.warn.mock.calls.some((call) => {
        const [msg, ctx] = call.arguments;
        return (
          msg === '[bergamot-worker] Escalating to SIGKILL after grace timeout' &&
          ctx?.pid === 7001 &&
          ctx?.reason === 'cancel-escalation'
        );
      })
    );
    assert.equal(host.getStatus().loaded, false);
  });

  it('auto-unloads on idle timeout, resets on activity, and reschedules armed timer on setIdleTimeoutMs()', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const procs: FakeUtilityProcess[] = [];
    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(8001);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({
            type: 'result',
            requestId: msg.requestId,
            translations: msg.texts,
          });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({
      spawnProcess,
      idleTimeoutMs: 10_000,
    });

    await host.translate('ja-en', '/m/ja-en', ['金']);
    assert.equal(host.getStatus().loaded, true);

    // Reschedule armed idle timer from 10_000ms down to 2_000ms
    host.setIdleTimeoutMs(2_000);
    assert.equal(host.getStatus().idleTimeoutMs, 2_000);

    await advanceTimersAsync(1_900);
    assert.equal(host.getStatus().loaded, true);

    await advanceTimersAsync(200);
    assert.equal(procs[0].killSpy.mock.callCount(), 1);
    assert.equal(host.getStatus().loaded, false);
  });
});

describe('BergamotTranslationProvider & FileTranslationCache integration', () => {
  it('exposes single-threaded ProviderBatchLimits and handles empty/noop pass-through with zero worker spawns', async () => {
    const spawnProcess = mock.fn(() => new FakeUtilityProcess(8500));
    const workerHost = new BergamotWorkerHost({ spawnProcess });
    const modelManager = makeFakeModelManager(['ja-en']);
    const provider = new BergamotTranslationProvider({ modelManager, workerHost });

    assert.equal(provider.limits.maxConcurrency, 1);
    assert.equal(provider.limits.sortByLength, true);
    assert.equal(provider.limits.interChunkDelayMs, 0);
    assert.ok(provider.limits.maxItemsPerBatch <= 50);

    provider.setMaxConcurrency(3);
    assert.equal(provider.limits.maxConcurrency, 3);
    provider.setMaxConcurrency(99);
    assert.equal(provider.limits.maxConcurrency, 4);
    provider.setMaxConcurrency(0);
    assert.equal(provider.limits.maxConcurrency, 1);
    provider.setMaxConcurrency(2.8);
    assert.equal(provider.limits.maxConcurrency, 2);
    const snapshot = provider.limits as { maxConcurrency: number };
    snapshot.maxConcurrency = 99;
    assert.equal(provider.limits.maxConcurrency, 2);
    provider.setMaxConcurrency(1);

    const controller = new AbortController();
    assert.deepEqual(
      await provider.translateChunk([], {
        targetLang: 'en',
        signal: controller.signal,
        deadlineMs: Date.now() + 5000,
      }),
      []
    );

    const noopProvider = new BergamotTranslationProvider({
      modelManager,
      workerHost,
      detectSourceLang: () => 'en-US',
    });
    assert.deepEqual(
      await noopProvider.translateChunk(['Health', 'Mana'], {
        targetLang: 'en',
        signal: controller.signal,
        deadlineMs: Date.now() + 5000,
      }),
      ['Health', 'Mana']
    );
    assert.equal(spawnProcess.mock.callCount(), 0);
  });

  it('executes direct single-hop and two-hop English pivot translation preserving 1-to-1 ordering', async () => {
    const calls: Array<{ pairId: string; texts: readonly string[] }> = [];
    const spawnProcess = mock.fn(() => {
      const proc = new FakeUtilityProcess(9001);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          calls.push({ pairId: msg.pairId, texts: msg.texts });
          const translations =
            msg.pairId === 'ja-en'
              ? msg.texts.map((t) => (t === 'ゴールド' ? 'Gold' : 'Sword'))
              : msg.texts.map((t) => (t === 'Gold' ? 'Vàng' : 'Kiếm'));
          p.emitResponse({
            type: 'result',
            requestId: msg.requestId,
            translations,
            loadedPairs: [msg.pairId],
          });
        }
      };
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const workerHost = new BergamotWorkerHost({ spawnProcess });
    const modelManager = makeFakeModelManager(['ja-en', 'en-vi']);
    const provider = new BergamotTranslationProvider({ modelManager, workerHost });
    const controller = new AbortController();

    const direct = await provider.translateChunk(['ゴールド', '剣'], {
      targetLang: 'en',
      signal: controller.signal,
      deadlineMs: Date.now() + 5000,
    });
    assert.deepEqual(direct, ['Gold', 'Sword']);

    const pivot = await provider.translateChunk(['ゴールド', '剣'], {
      targetLang: 'vi',
      signal: controller.signal,
      deadlineMs: Date.now() + 5000,
    });
    assert.deepEqual(pivot, ['Vàng', 'Kiếm']);
    assert.deepEqual(
      calls.slice(-2).map((c) => c.pairId),
      ['ja-en', 'en-vi']
    );

    await workerHost.dispose();
  });

  it('fails fast with INVALID_RESPONSE when pivot hop 1 returns wrong length without dispatching hop 2', async () => {
    const translateSpy = mock.fn(async () => ['OnlyOne']);
    const workerHost = {
      ensureReady: mock.fn(async () => {}),
      translate: translateSpy,
    };
    const modelManager = makeFakeModelManager(['ja-en', 'en-vi']);
    const provider = new BergamotTranslationProvider({ modelManager, workerHost });

    await assert.rejects(
      provider.translateChunk(['ゴールド', '剣'], {
        targetLang: 'vi',
        signal: new AbortController().signal,
        deadlineMs: Date.now() + 5000,
      }),
      (err: unknown) => err instanceof TranslationError && err.code === 'INVALID_RESPONSE'
    );

    assert.equal(translateSpy.mock.callCount(), 1);
    const args = translateSpy.mock.calls[0].arguments as unknown[];
    assert.equal(args[0], 'ja-en');
    assert.equal(args[1], '/models/ja-en');
    assert.deepEqual(args[2], ['ゴールド', '剣']);
    assert.ok(args[3] instanceof AbortSignal);
  });

  it('honors AbortSignal between pivot hops without dispatching hop 2', async () => {
    const controller = new AbortController();
    const translateSpy = mock.fn(async () => {
      controller.abort();
      return ['Gold'];
    });
    const workerHost = {
      ensureReady: mock.fn(async () => {}),
      translate: translateSpy,
    };
    const modelManager = makeFakeModelManager(['ja-en', 'en-vi']);
    const provider = new BergamotTranslationProvider({ modelManager, workerHost });

    await assert.rejects(
      provider.translateChunk(['ゴールド'], {
        targetLang: 'vi',
        signal: controller.signal,
        deadlineMs: Date.now() + 5000,
      }),
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );

    assert.equal(translateSpy.mock.callCount(), 1);
  });

  it('throws MODEL_MISSING with exact missingPairs for missing direct or pivot models, and validates testConnection()', async () => {
    let clock = 100;
    const workerHost = {
      ensureReady: mock.fn(async () => {
        clock += 25;
      }),
      translate: mock.fn(async () => []),
    };

    // Missing pivot half
    const partialManager = makeFakeModelManager(['ja-en']);
    const partialProvider = new BergamotTranslationProvider({
      modelManager: partialManager,
      workerHost,
      now: () => clock,
    });

    await assert.rejects(
      partialProvider.translateChunk(['ゴールド'], {
        targetLang: 'vi',
        signal: new AbortController().signal,
        deadlineMs: Date.now() + 5000,
      }),
      (err: unknown) => {
        if (!(err instanceof TranslationError)) return false;
        assert.equal(err.code, 'MODEL_MISSING');
        assert.deepEqual(err.missingPairs, ['en-vi']);
        return true;
      }
    );

    // testConnection succeeds when at least one model is installed
    const connOk = await partialProvider.testConnection({ signal: new AbortController().signal });
    assert.deepEqual(connOk, { ok: true, latencyMs: 25 });

    // testConnection throws MODEL_MISSING when zero models installed
    const emptyManager = makeFakeModelManager([]);
    const emptyProvider = new BergamotTranslationProvider({
      modelManager: emptyManager,
      workerHost,
    });
    await assert.rejects(
      emptyProvider.testConnection({ signal: new AbortController().signal }),
      (err: unknown) => err instanceof TranslationError && err.code === 'MODEL_MISSING'
    );
  });

  it('bypasses worker spawn completely on FileTranslationCache hits', async () => {
    const spawnProcess = mock.fn(() => new FakeUtilityProcess(9500));
    const workerHost = new BergamotWorkerHost({ spawnProcess });
    const modelManager = makeFakeModelManager(['ja-en']);
    const provider = new BergamotTranslationProvider({ modelManager, workerHost });

    const cache = {
      getMany: mock.fn(async () => new Map([['ゴールド', 'Gold']])),
      setMany: mock.fn(async () => {}),
    };

    const pipeline = new TranslationPipeline({ provider, cache });
    const result = await pipeline.translateBatch(['ゴールド'], { targetLang: 'en' });

    assert.deepEqual(result, { ゴールド: 'Gold' });
    assert.equal(spawnProcess.mock.callCount(), 0);
  });
});
