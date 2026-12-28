import {
  BERGAMOT_DEFAULT_CONCURRENCY,
  BERGAMOT_MAX_CONCURRENCY,
  normalizeBergamotConcurrency,
} from '../config-normalizer.js';
import { TranslationError } from '../errors.js';
import type { TranslationLogger } from '../types.js';
import type { BergamotWorkerRequest, BergamotWorkerResponse } from './bergamot-worker.js';

export const DEFAULT_WORKER_START_TIMEOUT_MS = 15_000;
export const DEFAULT_WORKER_IDLE_TIMEOUT_MS = 300_000;
export const MAX_WORKER_IDLE_TIMEOUT_MS = 3_600_000;
export const DEFAULT_WORKER_CANCEL_GRACE_MS = 1_000;
export const DEFAULT_WORKER_KILL_GRACE_MS = 1_000;

export type BergamotWorkerLifecycleState = 'idle' | 'starting' | 'ready' | 'stopping';

export interface BergamotWorkerProcess {
  readonly pid?: number;
  postMessage(message: unknown): void;
  kill(): boolean;
  on(event: 'message', listener: (message: unknown) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  off(event: 'message', listener: (message: unknown) => void): this;
  off(event: 'exit', listener: (code: number) => void): this;
}

export interface BergamotWorkerStatus {
  readonly loaded: boolean;
  readonly loadedPairs: string[];
  readonly pid: number | null;
  readonly idleTimeoutMs: number;
}

export interface BergamotWorkerHostOptions {
  readonly spawnProcess: (modulePath: string) => BergamotWorkerProcess;
  readonly workerScriptPath?: string;
  readonly forceKillPid?: (pid: number) => void;
  readonly logger?: TranslationLogger;
  readonly sanitizeMessage?: (message: string) => string;
  readonly startTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly cancelGraceMs?: number;
  readonly killGraceMs?: number;
  readonly concurrency?: number;
}

interface PendingRequest {
  readonly requestId: string;
  readonly resolve: (translations: string[]) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
}

interface TranslateTask {
  readonly pairId: string;
  readonly modelDir: string;
  readonly texts: readonly string[];
  readonly signal?: AbortSignal;
  readonly resolve: (translations: string[]) => void;
  readonly reject: (error: Error) => void;
  readonly onAbort?: () => void;
}

interface WorkerSlot {
  readonly index: number;
  state: BergamotWorkerLifecycleState;
  child: BergamotWorkerProcess | null;
  loadedPairs: string[];
  startPromise: Promise<void> | null;
  resolveStart: (() => void) | null;
  rejectStart: ((err: Error) => void) | null;
  stopPromise: Promise<void> | null;
  resolveStop: (() => void) | null;
  startTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  killGraceTimer: ReturnType<typeof setTimeout> | null;
  cancelGraceTimer: ReturnType<typeof setTimeout> | null;
  boundOnMessage: ((message: unknown) => void) | null;
  boundOnExit: ((code: number) => void) | null;
  reserved: boolean;
  pendingTask: TranslateTask | null;
  activeRequest: PendingRequest | null;
  lastStopReason: string | null;
}

function createEmptySlot(index: number): WorkerSlot {
  return {
    index,
    state: 'idle',
    child: null,
    loadedPairs: [],
    startPromise: null,
    resolveStart: null,
    rejectStart: null,
    stopPromise: null,
    resolveStop: null,
    startTimer: null,
    idleTimer: null,
    killGraceTimer: null,
    cancelGraceTimer: null,
    boundOnMessage: null,
    boundOnExit: null,
    reserved: false,
    pendingTask: null,
    activeRequest: null,
    lastStopReason: null,
  };
}

function defaultForceKillPid(pid: number): void {
  process.kill(pid, 'SIGKILL');
}

const NOOP_LOGGER: TranslationLogger = {
  warn: () => {},
  error: () => {},
};

function clampPositiveIdleTimeout(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_WORKER_IDLE_TIMEOUT_MS;
  }
  return Math.min(MAX_WORKER_IDLE_TIMEOUT_MS, Math.max(1, Math.trunc(value)));
}

function cleanupTaskSignal(task: TranslateTask): void {
  if (task.signal && task.onAbort) {
    task.signal.removeEventListener('abort', task.onAbort);
  }
}

function awaitWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(new TranslationError('ABORTED', 'Translation aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new TranslationError('ABORTED', 'Translation aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err) => {
        cleanup();
        reject(err);
      }
    );
  });
}

export class BergamotWorkerHost {
  readonly #workerScriptPath: string;
  readonly #spawnProcess: (modulePath: string) => BergamotWorkerProcess;
  readonly #forceKillPid: (pid: number) => void;
  readonly #logger: TranslationLogger;
  readonly #sanitizeMessage: (message: string) => string;
  readonly #startTimeoutMs: number;
  readonly #cancelGraceMs: number;
  readonly #killGraceMs: number;
  readonly #slots: readonly WorkerSlot[];
  readonly #queue: TranslateTask[] = [];

  #concurrency: number;
  #idleTimeoutMs: number;
  #disposed = false;
  #unloadCount = 0;
  #activeUnloadPromise: Promise<void> | null = null;
  #requestSeq = 0;

  constructor(options: BergamotWorkerHostOptions) {
    this.#workerScriptPath = options.workerScriptPath ?? 'bergamot-worker.js';
    this.#spawnProcess = options.spawnProcess;
    this.#forceKillPid = options.forceKillPid ?? defaultForceKillPid;
    this.#logger = options.logger ?? NOOP_LOGGER;
    this.#sanitizeMessage = options.sanitizeMessage ?? ((message) => message);
    this.#startTimeoutMs = options.startTimeoutMs ?? DEFAULT_WORKER_START_TIMEOUT_MS;
    this.#idleTimeoutMs = clampPositiveIdleTimeout(options.idleTimeoutMs ?? DEFAULT_WORKER_IDLE_TIMEOUT_MS);
    this.#cancelGraceMs = options.cancelGraceMs ?? DEFAULT_WORKER_CANCEL_GRACE_MS;
    this.#killGraceMs = options.killGraceMs ?? DEFAULT_WORKER_KILL_GRACE_MS;
    this.#concurrency = normalizeBergamotConcurrency(options.concurrency ?? BERGAMOT_DEFAULT_CONCURRENCY);
    this.#slots = Array.from({ length: BERGAMOT_MAX_CONCURRENCY }, (_, index) => createEmptySlot(index));
  }

  getStatus(): BergamotWorkerStatus {
    const readySlot = this.#slots.find((slot) => slot.state === 'ready');
    const pairSet = new Set<string>();
    for (const slot of this.#slots) {
      for (const pair of slot.loadedPairs) {
        pairSet.add(pair);
      }
    }
    return {
      loaded: readySlot !== undefined,
      loadedPairs: [...pairSet],
      pid: readySlot?.child?.pid ?? null,
      idleTimeoutMs: this.#idleTimeoutMs,
    };
  }

  setIdleTimeoutMs(idleTimeoutMs: number): void {
    this.#idleTimeoutMs = clampPositiveIdleTimeout(idleTimeoutMs);
    for (const slot of this.#slots) {
      if (slot.state === 'ready' && !slot.reserved && slot.activeRequest === null && slot.idleTimer !== null) {
        this.#armIdleTimer(slot);
      }
    }
  }

  setConcurrency(value: number): void {
    this.#concurrency = normalizeBergamotConcurrency(value);
    for (const slot of this.#slots) {
      if (slot.index < this.#concurrency) {
        continue;
      }
      if (
        (slot.state === 'ready' || slot.state === 'starting') &&
        !slot.reserved &&
        slot.activeRequest === null
      ) {
        void this.#initiateTeardown(slot, 'cap-lowered');
      }
    }
    this.#drainQueue();
  }

  #countLiveSlots(): number {
    let count = 0;
    for (const slot of this.#slots) {
      if (slot.state !== 'idle') {
        count += 1;
      }
    }
    return count;
  }

  #clearStartTimer(slot: WorkerSlot): void {
    if (slot.startTimer !== null) {
      clearTimeout(slot.startTimer);
      slot.startTimer = null;
    }
  }

  #clearIdleTimer(slot: WorkerSlot): void {
    if (slot.idleTimer !== null) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
  }

  #clearKillGraceTimer(slot: WorkerSlot): void {
    if (slot.killGraceTimer !== null) {
      clearTimeout(slot.killGraceTimer);
      slot.killGraceTimer = null;
    }
  }

  #clearCancelGraceTimer(slot: WorkerSlot): void {
    if (slot.cancelGraceTimer !== null) {
      clearTimeout(slot.cancelGraceTimer);
      slot.cancelGraceTimer = null;
    }
  }

  #armIdleTimer(slot: WorkerSlot): void {
    this.#clearIdleTimer(slot);
    if (slot.state !== 'ready' || slot.reserved || slot.activeRequest !== null) {
      return;
    }
    const timer = setTimeout(() => {
      slot.idleTimer = null;
      if (slot.state === 'ready' && !slot.reserved && slot.activeRequest === null) {
        void this.#initiateTeardown(slot, 'idle-timeout');
      }
    }, this.#idleTimeoutMs);
    timer.unref();
    slot.idleTimer = timer;
  }

  #detachChildListeners(slot: WorkerSlot): void {
    if (slot.child) {
      if (slot.boundOnMessage) {
        slot.child.off('message', slot.boundOnMessage);
      }
      if (slot.boundOnExit) {
        slot.child.off('exit', slot.boundOnExit);
      }
    }
    slot.boundOnMessage = null;
    slot.boundOnExit = null;
  }

  #rejectQueuedRequests(error: Error): void {
    const queued = this.#queue.splice(0, this.#queue.length);
    for (const task of queued) {
      cleanupTaskSignal(task);
      task.reject(error);
    }
  }

  #rejectSlotWork(slot: WorkerSlot, error: Error): void {
    const pendingTask = slot.pendingTask;
    slot.pendingTask = null;
    slot.reserved = false;
    if (pendingTask) {
      cleanupTaskSignal(pendingTask);
      pendingTask.reject(error);
    }

    const activeRequest = slot.activeRequest;
    slot.activeRequest = null;
    if (activeRequest) {
      activeRequest.cleanup();
      activeRequest.reject(error);
    }
  }

  #afterSlotBecameIdleOrFree(slot: WorkerSlot): void {
    if (this.#disposed) {
      return;
    }
    if (this.#activeUnloadPromise !== null) {
      return;
    }
    if (slot.state === 'ready') {
      if (slot.index >= this.#concurrency) {
        void this.#initiateTeardown(slot, 'cap-lowered');
        return;
      }
      this.#drainQueue();
      if (slot.state === 'ready' && !slot.reserved && slot.activeRequest === null) {
        this.#armIdleTimer(slot);
      }
      return;
    }
    if (slot.state === 'idle') {
      this.#drainQueue();
    }
  }

  #finalizeStop(slot: WorkerSlot): void {
    this.#clearStartTimer(slot);
    this.#clearIdleTimer(slot);
    this.#clearKillGraceTimer(slot);
    this.#clearCancelGraceTimer(slot);
    this.#detachChildListeners(slot);
    slot.child = null;
    slot.loadedPairs = [];
    slot.reserved = false;
    slot.pendingTask = null;
    slot.activeRequest = null;
    slot.state = 'idle';
    const resolveStop = slot.resolveStop;
    slot.resolveStop = null;
    slot.stopPromise = null;
    resolveStop?.();
    if (!this.#disposed && this.#activeUnloadPromise === null) {
      this.#drainQueue();
    }
  }

  #handleWorkerMessage(slot: WorkerSlot, raw: unknown): void {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) {
      return;
    }
    const msg = raw as BergamotWorkerResponse;

    if (msg.type === 'ready') {
      if (slot.state !== 'starting') {
        return;
      }
      this.#clearStartTimer(slot);
      slot.state = 'ready';
      const resolveStart = slot.resolveStart;
      slot.resolveStart = null;
      slot.rejectStart = null;
      slot.startPromise = null;
      resolveStart?.();

      const pendingTask = slot.pendingTask;
      slot.pendingTask = null;
      if (pendingTask) {
        this.#dispatchToReadySlot(slot, pendingTask);
        return;
      }

      if (slot.reserved || slot.activeRequest !== null) {
        return;
      }
      this.#afterSlotBecameIdleOrFree(slot);
      return;
    }

    if (msg.type === 'result') {
      if (Array.isArray(msg.loadedPairs)) {
        slot.loadedPairs = [...msg.loadedPairs];
      }
      const pending = slot.activeRequest;
      if (!pending || pending.requestId !== msg.requestId) {
        return;
      }
      slot.activeRequest = null;
      slot.reserved = false;
      pending.cleanup();
      pending.resolve([...msg.translations]);
      this.#afterSlotBecameIdleOrFree(slot);
      return;
    }

    if (msg.type === 'error') {
      if (Array.isArray(msg.loadedPairs)) {
        slot.loadedPairs = [...msg.loadedPairs];
      }
      const pending = slot.activeRequest;
      if (!pending || pending.requestId !== msg.requestId) {
        return;
      }
      slot.activeRequest = null;
      slot.reserved = false;
      pending.cleanup();
      const safeMessage = this.#sanitizeMessage(msg.message);
      const code = msg.code === 'ABORTED' ? 'ABORTED' : 'UPSTREAM_ERROR';
      pending.reject(new TranslationError(code, safeMessage));
      this.#afterSlotBecameIdleOrFree(slot);
    }
  }

  #handleWorkerExit(slot: WorkerSlot, exitCode: number): void {
    if (slot.state === 'stopping') {
      this.#finalizeStop(slot);
      return;
    }

    if (slot.state !== 'starting' && slot.state !== 'ready') {
      return;
    }

    const pid = slot.child?.pid ?? null;
    const loadedPairs = [...slot.loadedPairs];
    const pendingRequests = slot.activeRequest ? 1 : 0;

    this.#logger.error('[bergamot-worker] Unexpected worker exit', {
      exitCode,
      pid,
      loadedPairs,
      pendingRequests,
    });

    this.#clearStartTimer(slot);
    this.#clearIdleTimer(slot);
    this.#clearKillGraceTimer(slot);
    this.#clearCancelGraceTimer(slot);
    this.#detachChildListeners(slot);
    slot.child = null;
    slot.loadedPairs = [];
    slot.state = 'idle';

    const crashErr = new TranslationError(
      'WORKER_CRASHED',
      this.#sanitizeMessage(`Bergamot worker exited unexpectedly with code ${exitCode}`)
    );

    const rejectStart = slot.rejectStart;
    slot.resolveStart = null;
    slot.rejectStart = null;
    slot.startPromise = null;
    rejectStart?.(crashErr);

    this.#rejectSlotWork(slot, crashErr);
    this.#afterSlotBecameIdleOrFree(slot);
  }

  #initiateTeardown(slot: WorkerSlot, reason: string): Promise<void> {
    if (slot.state === 'idle') {
      return Promise.resolve();
    }
    if (slot.state === 'stopping' && slot.stopPromise) {
      return slot.stopPromise;
    }

    slot.lastStopReason = reason;
    this.#clearStartTimer(slot);
    this.#clearIdleTimer(slot);
    this.#clearCancelGraceTimer(slot);

    slot.state = 'stopping';

    const abortErr = new TranslationError('ABORTED', `Bergamot worker stopped (${reason})`);
    const rejectStart = slot.rejectStart;
    slot.resolveStart = null;
    slot.rejectStart = null;
    slot.startPromise = null;
    rejectStart?.(abortErr);

    this.#rejectSlotWork(slot, abortErr);

    const child = slot.child;
    if (!child) {
      this.#finalizeStop(slot);
      return Promise.resolve();
    }

    const stopPromise = new Promise<void>((resolve) => {
      slot.resolveStop = resolve;
    });
    slot.stopPromise = stopPromise;

    if (reason === 'unload' || reason === 'dispose' || reason === 'idle-timeout' || reason === 'cap-lowered') {
      try {
        child.postMessage({ type: 'shutdown' } satisfies BergamotWorkerRequest);
      } catch {
        // Ignore IPC send errors during teardown
      }
    }

    try {
      child.kill();
    } catch {
      // Proceed to grace timer / SIGKILL fallback
    }

    // If child.kill() synchronously triggered exit and finalized stop, do not arm grace timer.
    if (slot.state !== 'stopping') {
      return stopPromise;
    }

    const timer = setTimeout(() => {
      slot.killGraceTimer = null;
      if (slot.state !== 'stopping') {
        return;
      }
      const pid = slot.child?.pid;
      this.#logger.warn('[bergamot-worker] Escalating to SIGKILL after grace timeout', {
        pid: pid ?? null,
        reason,
      });

      if (typeof pid !== 'number') {
        this.#finalizeStop(slot);
        return;
      }

      try {
        this.#forceKillPid(pid);
      } catch (err) {
        if ((err as NodeJS.ErrnoException | undefined)?.code === 'ESRCH') {
          this.#finalizeStop(slot);
          return;
        }
        this.#logger.error('[bergamot-worker] Failed to SIGKILL worker process', {
          pid,
          error: this.#sanitizeMessage(err instanceof Error ? err.message : String(err)),
        });
        this.#finalizeStop(slot);
      }
    }, this.#killGraceMs);
    timer.unref();
    slot.killGraceTimer = timer;

    return stopPromise;
  }

  #startSlot(slot: WorkerSlot): Promise<void> {
    slot.state = 'starting';
    slot.lastStopReason = null;

    const startPromise = new Promise<void>((resolve, reject) => {
      slot.resolveStart = resolve;
      slot.rejectStart = reject;
    });
    slot.startPromise = startPromise;

    const child = this.#spawnProcess(this.#workerScriptPath);
    slot.child = child;
    slot.boundOnMessage = (msg) => this.#handleWorkerMessage(slot, msg);
    slot.boundOnExit = (code) => this.#handleWorkerExit(slot, code);
    child.on('message', slot.boundOnMessage);
    child.on('exit', slot.boundOnExit);

    const startTimer = setTimeout(() => {
      slot.startTimer = null;
      if (slot.state !== 'starting') {
        return;
      }
      const pid = slot.child?.pid ?? null;
      this.#logger.error('[bergamot-worker] Worker startup timed out', {
        pid,
        startTimeoutMs: this.#startTimeoutMs,
      });
      const timeoutErr = new TranslationError(
        'WORKER_CRASHED',
        `Bergamot worker startup timed out after ${this.#startTimeoutMs}ms`
      );
      const rejectStart = slot.rejectStart;
      slot.resolveStart = null;
      slot.rejectStart = null;
      slot.startPromise = null;
      rejectStart?.(timeoutErr);
      this.#rejectSlotWork(slot, timeoutErr);
      void this.#initiateTeardown(slot, 'startup-timeout');
    }, this.#startTimeoutMs);
    startTimer.unref();
    slot.startTimer = startTimer;

    return startPromise;
  }

  #dispatchToReadySlot(slot: WorkerSlot, task: TranslateTask): void {
    cleanupTaskSignal(task);

    if (this.#disposed) {
      slot.reserved = false;
      task.reject(new TranslationError('ABORTED', 'Bergamot worker host has been disposed'));
      return;
    }
    if (task.signal?.aborted) {
      slot.reserved = false;
      task.reject(new TranslationError('ABORTED', 'Translation aborted'));
      this.#afterSlotBecameIdleOrFree(slot);
      return;
    }

    const child = slot.child;
    if (!child || slot.state !== 'ready') {
      slot.reserved = false;
      task.reject(new TranslationError('WORKER_CRASHED', 'Bergamot worker is not ready'));
      this.#afterSlotBecameIdleOrFree(slot);
      return;
    }

    this.#clearIdleTimer(slot);

    const requestId = `req-${++this.#requestSeq}`;
    const signal = task.signal;

    const cleanup = () => {
      this.#clearCancelGraceTimer(slot);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (slot.activeRequest?.requestId !== requestId) {
        return;
      }
      try {
        child.postMessage({ type: 'cancel', requestId } satisfies BergamotWorkerRequest);
      } catch {
        // Ignore postMessage errors if worker already died
      }
      const timer = setTimeout(() => {
        if (slot.cancelGraceTimer === timer) {
          slot.cancelGraceTimer = null;
        }
        if (slot.activeRequest?.requestId === requestId) {
          void this.#initiateTeardown(slot, 'cancel-escalation');
        }
      }, this.#cancelGraceMs);
      timer.unref();
      slot.cancelGraceTimer = timer;
    };

    slot.reserved = false;
    slot.activeRequest = {
      requestId,
      resolve: task.resolve,
      reject: task.reject,
      cleanup,
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      child.postMessage({
        type: 'translate',
        requestId,
        pairId: task.pairId,
        modelDir: task.modelDir,
        texts: [...task.texts],
      } satisfies BergamotWorkerRequest);
    } catch (err) {
      slot.activeRequest = null;
      cleanup();
      task.reject(
        new TranslationError(
          'WORKER_CRASHED',
          this.#sanitizeMessage(err instanceof Error ? err.message : String(err))
        )
      );
      this.#afterSlotBecameIdleOrFree(slot);
    }
  }

  #findFreeReadySlot(): WorkerSlot | null {
    for (const slot of this.#slots) {
      if (
        slot.index < this.#concurrency &&
        slot.state === 'ready' &&
        !slot.reserved &&
        slot.activeRequest === null
      ) {
        return slot;
      }
    }
    return null;
  }

  #findEligibleIdleSlot(): WorkerSlot | null {
    if (this.#countLiveSlots() >= this.#concurrency) {
      return null;
    }
    for (const slot of this.#slots) {
      if (slot.index < this.#concurrency && slot.state === 'idle') {
        return slot;
      }
    }
    return null;
  }

  #attachStartAbortHandler(slot: WorkerSlot, task: TranslateTask): TranslateTask {
    if (!task.signal) {
      return task;
    }
    const onAbort = () => {
      if (slot.pendingTask !== boundTask) {
        return;
      }
      slot.pendingTask = null;
      slot.reserved = false;
      cleanupTaskSignal(boundTask);
      boundTask.reject(new TranslationError('ABORTED', 'Translation aborted'));
    };
    const boundTask: TranslateTask = { ...task, onAbort };
    task.signal.addEventListener('abort', onAbort, { once: true });
    return boundTask;
  }

  #drainQueue(): void {
    if (this.#disposed || this.#activeUnloadPromise !== null) {
      return;
    }

    while (this.#queue.length > 0) {
      const readySlot = this.#findFreeReadySlot();
      if (readySlot) {
        const task = this.#queue.shift()!;
        readySlot.reserved = true;
        this.#clearIdleTimer(readySlot);
        this.#dispatchToReadySlot(readySlot, task);
        continue;
      }

      const idleSlot = this.#findEligibleIdleSlot();
      if (idleSlot) {
        const rawTask = this.#queue.shift()!;
        cleanupTaskSignal(rawTask);
        if (rawTask.signal?.aborted) {
          rawTask.reject(new TranslationError('ABORTED', 'Translation aborted'));
          continue;
        }
        const boundTask = this.#attachStartAbortHandler(idleSlot, rawTask);
        idleSlot.reserved = true;
        idleSlot.pendingTask = boundTask;
        void this.#startSlot(idleSlot).catch(() => {
          // Handled via slot rejection / finalizeStop
        });
        continue;
      }

      break;
    }
  }

  async ensureReady(signal?: AbortSignal): Promise<void> {
    if (this.#disposed) {
      throw new TranslationError('ABORTED', 'Bergamot worker host has been disposed');
    }
    if (signal?.aborted) {
      throw new TranslationError('ABORTED', 'Translation aborted');
    }

    while (true) {
      if (this.#disposed) {
        throw new TranslationError('ABORTED', 'Bergamot worker host has been disposed');
      }
      if (signal?.aborted) {
        throw new TranslationError('ABORTED', 'Translation aborted');
      }
      if (this.#activeUnloadPromise !== null) {
        await awaitWithAbortSignal(this.#activeUnloadPromise, signal);
        continue;
      }

      if (this.#slots.some((slot) => slot.state === 'ready')) {
        return;
      }

      const startingSlot = this.#slots.find(
        (slot) => slot.index < this.#concurrency && slot.state === 'starting' && slot.startPromise !== null
      );
      if (startingSlot && startingSlot.startPromise) {
        try {
          await awaitWithAbortSignal(startingSlot.startPromise, signal);
          continue;
        } catch (err) {
          if (
            !this.#disposed &&
            this.#activeUnloadPromise === null &&
            startingSlot.lastStopReason === 'cap-lowered'
          ) {
            continue;
          }
          throw err;
        }
      }

      const idleSlot = this.#findEligibleIdleSlot();
      if (idleSlot) {
        const startPromise = this.#startSlot(idleSlot);
        try {
          await awaitWithAbortSignal(startPromise, signal);
          continue;
        } catch (err) {
          if (
            !this.#disposed &&
            this.#activeUnloadPromise === null &&
            idleSlot.lastStopReason === 'cap-lowered'
          ) {
            continue;
          }
          throw err;
        }
      }

      const stoppingSlot = this.#slots.find((slot) => slot.state === 'stopping' && slot.stopPromise !== null);
      if (stoppingSlot && stoppingSlot.stopPromise) {
        await awaitWithAbortSignal(stoppingSlot.stopPromise, signal);
        continue;
      }

      throw new TranslationError('WORKER_CRASHED', 'No Bergamot worker slot is available');
    }
  }

  async translate(
    pairId: string,
    modelDir: string,
    texts: readonly string[],
    signal?: AbortSignal
  ): Promise<string[]> {
    if (this.#disposed) {
      throw new TranslationError('ABORTED', 'Bergamot worker host has been disposed');
    }
    if (signal?.aborted) {
      throw new TranslationError('ABORTED', 'Translation aborted');
    }

    while (this.#activeUnloadPromise !== null) {
      await awaitWithAbortSignal(this.#activeUnloadPromise, signal);
      if (this.#disposed) {
        throw new TranslationError('ABORTED', 'Bergamot worker host has been disposed');
      }
      if (signal?.aborted) {
        throw new TranslationError('ABORTED', 'Translation aborted');
      }
    }

    return await new Promise<string[]>((resolve, reject) => {
      const baseTask: TranslateTask = { pairId, modelDir, texts, signal, resolve, reject };

      const readySlot = this.#findFreeReadySlot();
      if (readySlot) {
        readySlot.reserved = true;
        this.#clearIdleTimer(readySlot);
        this.#dispatchToReadySlot(readySlot, baseTask);
        return;
      }

      const idleSlot = this.#findEligibleIdleSlot();
      if (idleSlot) {
        const boundTask = this.#attachStartAbortHandler(idleSlot, baseTask);
        idleSlot.reserved = true;
        idleSlot.pendingTask = boundTask;
        void this.#startSlot(idleSlot).catch(() => {
          // Handled via slot rejection / finalizeStop
        });
        return;
      }

      // Queue in host-level FIFO queue
      if (signal) {
        const onAbort = () => {
          const idx = this.#queue.indexOf(queuedTask);
          if (idx === -1) {
            return;
          }
          this.#queue.splice(idx, 1);
          cleanupTaskSignal(queuedTask);
          queuedTask.reject(new TranslationError('ABORTED', 'Translation aborted'));
        };
        const queuedTask: TranslateTask = { ...baseTask, onAbort };
        signal.addEventListener('abort', onAbort, { once: true });
        this.#queue.push(queuedTask);
      } else {
        this.#queue.push(baseTask);
      }
    });
  }

  unload(): Promise<void> {
    this.#rejectQueuedRequests(new TranslationError('ABORTED', 'Bergamot worker stopped (unload)'));
    const teardowns = this.#slots.map((slot) => this.#initiateTeardown(slot, 'unload'));
    this.#unloadCount += 1;
    const currentUnload = (this.#activeUnloadPromise ?? Promise.resolve())
      .then(() => Promise.allSettled(teardowns))
      .then(() => {})
      .finally(() => {
        this.#unloadCount -= 1;
        if (this.#unloadCount === 0) {
          this.#activeUnloadPromise = null;
          if (!this.#disposed) {
            this.#drainQueue();
          }
        }
      });
    this.#activeUnloadPromise = currentUnload;
    return currentUnload;
  }

  dispose(): Promise<void> {
    this.#disposed = true;
    this.#rejectQueuedRequests(new TranslationError('ABORTED', 'Bergamot worker host has been disposed'));
    return Promise.allSettled(
      this.#slots.map((slot) => this.#initiateTeardown(slot, 'dispose'))
    ).then(() => {});
  }
}
