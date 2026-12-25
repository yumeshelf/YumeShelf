/**
 * Shared AbortSignal / AbortError detection helper.
 */
export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted || (err instanceof Error && err.name === 'AbortError'));
}
