import { EventEmitter, getEventListeners } from 'node:events';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { TranslationError } from '../dist/index.js';
import type { TranslationLogger } from '../dist/index.js';
import {
  BergamotWorkerHost,
  type BergamotWorkerProcess,
  type BergamotWorkerRequest,
  type BergamotWorkerResponse,
} from '@yumeshelf/translator/bergamot';

async function advanceTimersAsync(ms: number): Promise<void> {
  mock.timers.tick(ms);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function flushTurns(count = 3): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

class FakeWorkerProcess extends EventEmitter implements BergamotWorkerProcess {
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
  onPostMessage?: (msg: BergamotWorkerRequest, proc: FakeWorkerProcess) => void;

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

function makeLogger() {
  return {
    warn: mock.fn<(message: string, context?: Readonly<Record<string, unknown>>) => void>(),
    error: mock.fn<(message: string, context?: Readonly<Record<string, unknown>>) => void>(),
  } satisfies TranslationLogger;
}

afterEach(() => {
  mock.timers.reset();
});

describe('BergamotWorkerHost pool concurrency & queueing', () => {
  it('enforces synchronous lazy-spawn cap N and queues excess requests FIFO', async () => {
    const procs: FakeWorkerProcess[] = [];
    const dispatchOrder: Array<{ pid: number; text: string }> = [];
    const pendingByText = new Map<string, { proc: FakeWorkerProcess; requestId: string }>();

    const spawnProcess = mock.fn(() => {
      const pid = 100 + procs.length;
      const proc = new FakeWorkerProcess(pid);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          const text = msg.texts[0];
          dispatchOrder.push({ pid, text });
          pendingByText.set(text, { proc: p, requestId: msg.requestId });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 2 });

    const p1 = host.translate('ja-en', '/m/ja-en', ['one']);
    const p2 = host.translate('ja-en', '/m/ja-en', ['two']);
    const p3 = host.translate('ja-en', '/m/ja-en', ['three']);
    const p4 = host.translate('ja-en', '/m/ja-en', ['four']);

    // Synchronous cap before any await
    assert.equal(spawnProcess.mock.callCount(), 2);

    await flushTurns();
    assert.deepEqual(
      dispatchOrder.map((d) => d.text),
      ['one', 'two']
    );

    // Finish 'two' first -> 'three' dispatches on that free slot (FIFO)
    const two = pendingByText.get('two')!;
    two.proc.emitResponse({ type: 'result', requestId: two.requestId, translations: ['TWO'] });
    await flushTurns();
    assert.equal(dispatchOrder[2]?.text, 'three');
    assert.equal(spawnProcess.mock.callCount(), 2);

    // Finish 'one' -> 'four' dispatches on slot 0
    const one = pendingByText.get('one')!;
    one.proc.emitResponse({ type: 'result', requestId: one.requestId, translations: ['ONE'] });
    await flushTurns();
    assert.equal(dispatchOrder[3]?.text, 'four');

    const three = pendingByText.get('three')!;
    const four = pendingByText.get('four')!;
    three.proc.emitResponse({ type: 'result', requestId: three.requestId, translations: ['THREE'] });
    four.proc.emitResponse({ type: 'result', requestId: four.requestId, translations: ['FOUR'] });

    assert.deepEqual(await Promise.all([p1, p2, p3, p4]), [['ONE'], ['TWO'], ['THREE'], ['FOUR']]);
    await host.dispose();
  });

  it('counts stopping surplus slots toward the live-process cap during killGraceMs', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const procs: FakeWorkerProcess[] = [];

    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(200 + procs.length);
      proc.autoExitOnKill = false;
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({
            type: 'result',
            requestId: msg.requestId,
            translations: msg.texts.map((t) => `TR:${t}`),
          });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({
      spawnProcess,
      concurrency: 2,
      killGraceMs: 500,
    });

    // Populate both slots
    const p1 = host.translate('ja-en', '/m/ja-en', ['a']);
    const p2 = host.translate('ja-en', '/m/ja-en', ['b']);
    await advanceTimersAsync(10);
    await Promise.all([p1, p2]);
    assert.equal(spawnProcess.mock.callCount(), 2);

    // Lower cap to 1 -> slot 1 starts stopping (autoExitOnKill=false, so it stays in 'stopping')
    host.setConcurrency(1);
    assert.equal(procs[1].killSpy.mock.callCount(), 1);

    // Raise cap back to 2 while slot 1 is still stopping
    host.setConcurrency(2);
    const p3 = host.translate('ja-en', '/m/ja-en', ['c']);
    const p4 = host.translate('ja-en', '/m/ja-en', ['d']);
    await advanceTimersAsync(10);

    // Must NOT spawn a 3rd worker while slot 1 is still stopping
    assert.equal(spawnProcess.mock.callCount(), 2);
    assert.deepEqual(await Promise.all([p3, p4]), [['TR:c'], ['TR:d']]);

    procs[0].autoExitOnKill = true;
    procs[1].emitExit(0);
    await host.dispose();
  });

  it('ensureReady spawns at most 1 worker, returns immediately when any slot is ready, and retries on eligible slot after cap lowering', async () => {
    const procs: FakeWorkerProcess[] = [];
    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(300 + procs.length);
      procs.push(proc);
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 4 });

    // First ensureReady spawns at most 1 worker even with concurrency: 4
    const ready1 = host.ensureReady();
    const ready2 = host.ensureReady();
    assert.equal(spawnProcess.mock.callCount(), 1);
    procs[0].emitReady();
    await Promise.all([ready1, ready2]);

    // Returns immediately when any slot is ready
    await host.ensureReady();
    assert.equal(spawnProcess.mock.callCount(), 1);

    // Crash slot 0 so slot 0 is idle, occupy? No, trigger surplus starting slot retry:
    // Start a host with concurrency: 2 where slot 0 is stopping, slot 1 is starting via ensureReady
    await host.dispose();

    const procs2: FakeWorkerProcess[] = [];
    const spawn2 = mock.fn(() => {
      const proc = new FakeWorkerProcess(400 + procs2.length);
      proc.autoExitOnKill = false;
      procs2.push(proc);
      return proc;
    });
    const host2 = new BergamotWorkerHost({ spawnProcess: spawn2, concurrency: 2, killGraceMs: 5_000 });
    const t0 = host2.translate('ja-en', '/m/ja-en', ['x']);
    assert.equal(spawn2.mock.callCount(), 1);

    // Trigger stopping on slot 0 (stays stopping) via unload? Use abort+cancel? Even simpler:
    // Start slot 1 while slot 0 is busy, then kill slot 0 -> slot 0 becomes idle; actually let's
    // test via unload? No, unload sets #activeUnloadPromise. Let's use setConcurrency(1) on a surplus
    // starting slot created while slot 0 is in 'stopping' after cancel-escalation.
    mock.timers.enable({ apis: ['setTimeout'] });
    const ac = new AbortController();
    procs2[0].emitReady();
    await advanceTimersAsync(10);
    // Abort request on slot 0 to put slot 0 into 'stopping'
    const host3Procs: FakeWorkerProcess[] = [];
    const host3 = new BergamotWorkerHost({
      spawnProcess: () => {
        const p = new FakeWorkerProcess(500 + host3Procs.length);
        p.autoExitOnKill = false;
        host3Procs.push(p);
        return p;
      },
      concurrency: 2,
      cancelGraceMs: 50,
      killGraceMs: 5_000,
    });
    const req0 = host3.translate('ja-en', '/m/ja-en', ['x'], ac.signal);
    const req0Assert = assert.rejects(
      req0,
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );
    host3Procs[0].emitReady();
    await advanceTimersAsync(10);
    ac.abort();
    await advanceTimersAsync(60);
    await req0Assert;

    // Now slot 0 is 'stopping'. Calling ensureReady() spawns slot 1 (starting with no reserved task).
    const er = host3.ensureReady();
    assert.equal(host3Procs.length, 2);

    // Lower cap to 1 -> tears down surplus starting slot 1 immediately; ensureReady retries on slot 0 once it stops!
    host3.setConcurrency(1);
    assert.equal(host3Procs[1].killSpy.mock.callCount(), 1);
    host3Procs[1].emitExit(0);
    host3Procs[0].emitExit(0);
    await advanceTimersAsync(10);

    // Now slot 0 should have been respawned!
    assert.equal(host3Procs.length, 3);
    host3Procs[2].emitReady();
    await er;

    host3Procs[2].autoExitOnKill = true;
    await host3.dispose();
    procs2[0].autoExitOnKill = true;
    await host2.dispose();
    await assert.rejects(t0, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');
  });

  it('does not spawn a fresh worker when translate() arrives mid-unload', async () => {
    const procs: FakeWorkerProcess[] = [];
    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(600 + procs.length);
      proc.autoExitOnKill = false;
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({ type: 'result', requestId: msg.requestId, translations: ['OK'] });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 2 });
    await host.translate('ja-en', '/m/ja-en', ['init']);
    assert.equal(spawnProcess.mock.callCount(), 1);

    // Slot 0 enters stopping, slot 1 is already idle
    const unloadPromise = host.unload();
    assert.equal(procs[0].killSpy.mock.callCount(), 1);

    // Call arriving mid-unload MUST NOT spawn on idle slot 1
    const midUnloadTranslate = host.translate('ja-en', '/m/ja-en', ['after']);
    await flushTurns();
    assert.equal(spawnProcess.mock.callCount(), 1);

    // Finish unload -> now mid-unload translate proceeds cleanly on respawned worker
    procs[0].emitExit(0);
    await unloadPromise;
    assert.deepEqual(await midUnloadTranslate, ['OK']);
    assert.equal(spawnProcess.mock.callCount(), 2);

    procs[1].autoExitOnKill = true;
    await host.dispose();
  });

  it('aborts queued waiters immediately, cleans up AbortSignal listeners, and never spawns extra workers', async () => {
    const procs: FakeWorkerProcess[] = [];
    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(700 + procs.length);
      procs.push(proc);
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 1 });
    const p1 = host.translate('ja-en', '/m/ja-en', ['first']);

    const ac = new AbortController();
    const pQueued = host.translate('ja-en', '/m/ja-en', ['queued'], ac.signal);
    assert.equal(getEventListeners(ac.signal, 'abort').length, 1);

    ac.abort();
    await assert.rejects(
      pQueued,
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
    assert.equal(spawnProcess.mock.callCount(), 1);

    await host.dispose();
    await assert.rejects(p1, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');
  });

  it('lowers cap deterministically: tears down ready idle surplus immediately, lets in-flight surplus finish then tears down', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const procs: FakeWorkerProcess[] = [];
    const pendingByText = new Map<string, { proc: FakeWorkerProcess; requestId: string }>();

    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(800 + procs.length);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          pendingByText.set(msg.texts[0], { proc: p, requestId: msg.requestId });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 3, idleTimeoutMs: 60_000 });

    const p0 = host.translate('ja-en', '/m/ja-en', ['s0']);
    const p1 = host.translate('ja-en', '/m/ja-en', ['s1']);
    const p2 = host.translate('ja-en', '/m/ja-en', ['s2']);
    await advanceTimersAsync(10);

    // Finish slot 0 and slot 1 so they are ready + idle; leave slot 2 in-flight
    pendingByText.get('s0')!.proc.emitResponse({
      type: 'result',
      requestId: pendingByText.get('s0')!.requestId,
      translations: ['R0'],
    });
    pendingByText.get('s1')!.proc.emitResponse({
      type: 'result',
      requestId: pendingByText.get('s1')!.requestId,
      translations: ['R1'],
    });
    assert.deepEqual(await Promise.all([p0, p1]), [['R0'], ['R1']]);

    // Lower cap from 3 -> 1 without advancing idleTimeoutMs
    host.setConcurrency(1);
    assert.equal(procs[0].killSpy.mock.callCount(), 0); // slot 0 stays alive
    assert.equal(procs[1].killSpy.mock.callCount(), 1); // ready idle surplus slot 1 tears down immediately
    assert.equal(procs[2].killSpy.mock.callCount(), 0); // in-flight surplus slot 2 finishes first

    // Complete slot 2 -> tears down immediately on completion
    pendingByText.get('s2')!.proc.emitResponse({
      type: 'result',
      requestId: pendingByText.get('s2')!.requestId,
      translations: ['R2'],
    });
    assert.deepEqual(await p2, ['R2']);
    assert.equal(procs[2].killSpy.mock.callCount(), 1);

    await advanceTimersAsync(10);
    assert.equal(host.getStatus().loaded, true);
    assert.equal(host.getStatus().pid, 800);
    await host.dispose();
  });

  it('releases synchronous reservation if AbortSignal fires while starting and tears down surplus on ready (or drains/idles if eligible)', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const procs: FakeWorkerProcess[] = [];

    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(900 + procs.length);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({ type: 'result', requestId: msg.requestId, translations: [`OK:${msg.texts[0]}`] });
        }
      };
      procs.push(proc);
      return proc;
    });

    // Case 1: eligible slot drains queued waiter when ready after reserving caller aborted
    const host1 = new BergamotWorkerHost({ spawnProcess, concurrency: 1, idleTimeoutMs: 5_000 });
    const ac1 = new AbortController();
    const pAbort1 = host1.translate('ja-en', '/m/ja-en', ['cancelled'], ac1.signal);
    const pQueued = host1.translate('ja-en', '/m/ja-en', ['next']);

    ac1.abort();
    await assert.rejects(pAbort1, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');

    procs[0].emitReady();
    assert.deepEqual(await pQueued, ['OK:next']);
    await host1.dispose();

    // Case 2: surplus slot tears down immediately when ready after reserving caller aborted
    const host2 = new BergamotWorkerHost({ spawnProcess, concurrency: 2, idleTimeoutMs: 60_000 });
    const p0 = host2.translate('ja-en', '/m/ja-en', ['keep']);
    const ac2 = new AbortController();
    const pSurplus = host2.translate('ja-en', '/m/ja-en', ['drop'], ac2.signal);
    // procs[1] is keep (slot 0), procs[2] is drop (slot 1)
    procs[1].emitReady();
    assert.deepEqual(await p0, ['OK:keep']);

    host2.setConcurrency(1);
    ac2.abort();
    await assert.rejects(pSurplus, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');

    procs[2].emitReady();
    await advanceTimersAsync(10);
    assert.equal(procs[2].killSpy.mock.callCount(), 1);
    await host2.dispose();
  });

  it('propagates setIdleTimeoutMs to all idle ready slots independently', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const procs: FakeWorkerProcess[] = [];

    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(1000 + procs.length);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({ type: 'result', requestId: msg.requestId, translations: msg.texts });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 2, idleTimeoutMs: 10_000 });
    await Promise.all([
      host.translate('ja-en', '/m/ja-en', ['a']),
      host.translate('ja-en', '/m/ja-en', ['b']),
    ]);
    await advanceTimersAsync(10);
    assert.equal(procs.length, 2);

    host.setIdleTimeoutMs(2_000);
    await advanceTimersAsync(1_900);
    assert.equal(procs[0].killSpy.mock.callCount(), 0);
    assert.equal(procs[1].killSpy.mock.callCount(), 0);

    await advanceTimersAsync(200);
    assert.equal(procs[0].killSpy.mock.callCount(), 1);
    assert.equal(procs[1].killSpy.mock.callCount(), 1);
    assert.equal(host.getStatus().loaded, false);
  });

  it('isolates unexpected exit on one slot without killing sibling slot and drains queue to healthy slot', async () => {
    const procs: FakeWorkerProcess[] = [];
    const pendingByText = new Map<string, { proc: FakeWorkerProcess; requestId: string }>();
    const logger = makeLogger();

    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(1100 + procs.length);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          pendingByText.set(msg.texts[0], { proc: p, requestId: msg.requestId });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 2, logger });
    const p0 = host.translate('ja-en', '/m/ja-en', ['s0']);
    const p1 = host.translate('ja-en', '/m/ja-en', ['s1']);
    const p2 = host.translate('ja-en', '/m/ja-en', ['s2']);
    await flushTurns();

    // Crash slot 0 -> only p0 rejects with WORKER_CRASHED; sibling slot 1 is unaffected
    procs[0].emitExit(139);
    await assert.rejects(
      p0,
      (err: unknown) => err instanceof TranslationError && err.code === 'WORKER_CRASHED'
    );
    assert.equal(procs[1].killSpy.mock.callCount(), 0);

    // Queued p2 drains to restarted slot 0
    await flushTurns();
    const s1 = pendingByText.get('s1')!;
    const s2 = pendingByText.get('s2')!;
    s1.proc.emitResponse({ type: 'result', requestId: s1.requestId, translations: ['S1'] });
    s2.proc.emitResponse({ type: 'result', requestId: s2.requestId, translations: ['S2'] });
    assert.deepEqual(await Promise.all([p1, p2]), [['S1'], ['S2']]);
    await host.dispose();
  });

  it('drains queued waiter after worker error and after cancel-escalation finalizeStop', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const procs: FakeWorkerProcess[] = [];

    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(1200 + procs.length);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          if (msg.texts[0] === 'err') {
            p.emitResponse({
              type: 'error',
              requestId: msg.requestId,
              code: 'TRANSLATE_FAILED',
              message: 'boom',
            });
          } else if (msg.texts[0] === 'ok-after-err' || msg.texts[0] === 'ok-after-cancel') {
            p.emitResponse({
              type: 'result',
              requestId: msg.requestId,
              translations: [`DONE:${msg.texts[0]}`],
            });
          }
          // 'hang' never responds
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({
      spawnProcess,
      concurrency: 1,
      cancelGraceMs: 100,
      killGraceMs: 100,
    });

    // 1. After error response
    const pErr = host.translate('ja-en', '/m/ja-en', ['err']);
    const pErrAssert = assert.rejects(pErr, /boom/);
    const pAfterErr = host.translate('ja-en', '/m/ja-en', ['ok-after-err']);
    await advanceTimersAsync(10);
    await pErrAssert;
    assert.deepEqual(await pAfterErr, ['DONE:ok-after-err']);

    // 2. After cancel-escalation
    const ac = new AbortController();
    const pHang = host.translate('ja-en', '/m/ja-en', ['hang'], ac.signal);
    const pHangAssert = assert.rejects(
      pHang,
      (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED'
    );
    const pAfterCancel = host.translate('ja-en', '/m/ja-en', ['ok-after-cancel']);
    await advanceTimersAsync(10);
    ac.abort();
    await advanceTimersAsync(120);
    await pHangAssert;
    assert.deepEqual(await pAfterCancel, ['DONE:ok-after-cancel']);

    await host.dispose();
  });

  it('aggregates getStatus() loaded, first ready pid, and deduplicated loadedPairs across slots', async () => {
    const procs: FakeWorkerProcess[] = [];

    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(1300 + procs.length);
      proc.onPostMessage = (msg, p) => {
        if (msg.type === 'translate') {
          p.emitResponse({
            type: 'result',
            requestId: msg.requestId,
            translations: msg.texts,
            loadedPairs: msg.pairId === 'ja-en' ? ['ja-en', 'en-vi'] : ['zh-en', 'en-vi'],
          });
        }
      };
      procs.push(proc);
      queueMicrotask(() => proc.emitReady());
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 2 });
    assert.deepEqual(host.getStatus(), {
      loaded: false,
      loadedPairs: [],
      pid: null,
      idleTimeoutMs: 300_000,
    });

    await Promise.all([
      host.translate('ja-en', '/m/ja-en', ['a']),
      host.translate('zh-en', '/m/zh-en', ['b']),
    ]);

    const status = host.getStatus();
    assert.equal(status.loaded, true);
    assert.equal(status.pid, 1300);
    assert.deepEqual([...status.loadedPairs].sort(), ['en-vi', 'ja-en', 'zh-en']);
    await host.dispose();
  });

  it('unload() rejects in-flight, starting, and queued requests with ABORTED; dispose() tears down all slots in parallel', async () => {
    const procs: FakeWorkerProcess[] = [];
    const spawnProcess = mock.fn(() => {
      const proc = new FakeWorkerProcess(1400 + procs.length);
      proc.autoExitOnKill = false;
      procs.push(proc);
      return proc;
    });

    const host = new BergamotWorkerHost({ spawnProcess, concurrency: 2 });
    const pInFlight = host.translate('ja-en', '/m/ja-en', ['a']);
    const pStarting = host.translate('ja-en', '/m/ja-en', ['b']);
    const pQueued = host.translate('ja-en', '/m/ja-en', ['c']);

    procs[0].emitReady();
    await flushTurns();

    const unloadPromise = host.unload();
    await assert.rejects(pInFlight, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');
    await assert.rejects(pStarting, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');
    await assert.rejects(pQueued, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');

    // Both slots received kill() in parallel without waiting for slot 0 to exit first
    assert.equal(procs[0].killSpy.mock.callCount(), 1);
    assert.equal(procs[1].killSpy.mock.callCount(), 1);

    procs[0].emitExit(0);
    procs[1].emitExit(0);
    await unloadPromise;

    // Parallel dispose() test
    const d1 = host.translate('ja-en', '/m/ja-en', ['d1']);
    const d2 = host.translate('ja-en', '/m/ja-en', ['d2']);
    const d3 = host.translate('ja-en', '/m/ja-en', ['d3']);
    const disposePromise = host.dispose();

    await assert.rejects(d1, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');
    await assert.rejects(d2, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');
    await assert.rejects(d3, (err: unknown) => err instanceof TranslationError && err.code === 'ABORTED');
    assert.equal(procs[2].killSpy.mock.callCount(), 1);
    assert.equal(procs[3].killSpy.mock.callCount(), 1);
    procs[2].emitExit(0);
    procs[3].emitExit(0);
    await disposePromise;
  });
});
