/**
 * Non-reentrant FIFO concurrency limiter with AbortSignal cancellation support.
 */
export interface ConcurrencyLimiter {
  run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

interface QueuedWaiter {
  cancelled: boolean;
  start: () => void;
}

function createAbortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('This operation was aborted', 'AbortError');
}

export function createConcurrencyLimiter(limit: number): ConcurrencyLimiter {
  const effectiveLimit = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 16;
  let active = 0;
  const queue: QueuedWaiter[] = [];

  const releasePermit = (): void => {
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (next.cancelled) {
        continue;
      }
      // Hand the permit directly to the next live waiter without changing active count.
      next.start();
      return;
    }
    active--;
  };

  const run = <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (signal?.aborted) {
      return Promise.reject(createAbortReason(signal));
    }

    if (active < effectiveLimit) {
      active++;
      return new Promise<T>((resolve, reject) => {
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            releasePermit();
          });
      });
    }

    return new Promise<T>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        cancelled: false,
        start: () => {},
      };

      const onAbort = (): void => {
        waiter.cancelled = true;
        const idx = queue.indexOf(waiter);
        if (idx !== -1) {
          queue.splice(idx, 1);
        }
        signal?.removeEventListener('abort', onAbort);
        reject(createAbortReason(signal));
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      waiter.start = (): void => {
        let started = false;
        try {
          if (waiter.cancelled) {
            return;
          }
          if (signal?.aborted) {
            reject(createAbortReason(signal));
            return;
          }
          started = true;
          Promise.resolve()
            .then(fn)
            .then(resolve, reject)
            .finally(() => {
              signal?.removeEventListener('abort', onAbort);
              releasePermit();
            });
        } finally {
          if (!started) {
            signal?.removeEventListener('abort', onAbort);
            releasePermit();
          }
        }
      };

      queue.push(waiter);
    });
  };

  return { run };
}
