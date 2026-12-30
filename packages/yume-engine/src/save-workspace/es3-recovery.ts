/// <reference types="node" />
import { SaveCodecError } from '../saves/errors.js';
import { normalizeSaveStrategy, UnityAesJsonSaveCodec } from '../save-codecs/index.js';
import { safeLog } from '../save-codecs/safe-log.js';
import { baseName } from '../save-resolvers/path-utils.js';
import type { EngineLogger, SaveCodecOptions } from '../types.js';

export type Es3RecoveryOutcome<T> =
  | { readonly recoveredAs: 'unity-es3'; readonly value: T }
  | { readonly recoveredAs: 'unity-aes-json'; readonly value: T };

export interface Es3RecoveryParams<T> {
  readonly operation: 'loadSave' | 'loadSaveTab' | 'writeSave';
  readonly gameKey: string;
  readonly fileName: string;
  readonly rawBuffer: Buffer;
  readonly activeStrategy: string | undefined;
  readonly initialErr: unknown;
  readonly resolveEs3Candidates?: (signal?: AbortSignal) => Promise<string[]>;
  readonly onEs3CandidateMatched?: (password: string) => void;
  readonly signal?: AbortSignal;
  readonly shouldCancel?: () => boolean;
  readonly logger?: EngineLogger;
  readonly aesFallbackOptions: SaveCodecOptions;
  readonly retryEs3WithPassword: (password: string) => Promise<T>;
  readonly tryUnityAesFallback: (aesOptions: SaveCodecOptions) => Promise<T>;
}

export function createAbortError(message = 'Operation aborted', cause?: unknown): Error {
  const err = cause !== undefined ? new Error(message, { cause }) : new Error(message);
  err.name = 'AbortError';
  return err;
}

export function throwIfCancelled(signal?: AbortSignal, shouldCancel?: () => boolean): void {
  if (signal?.aborted) {
    if (signal.reason instanceof Error && signal.reason.name === 'AbortError') {
      throw signal.reason;
    }
    throw createAbortError('Operation aborted', signal.reason);
  }
  if (shouldCancel?.()) {
    throw createAbortError();
  }
}

export async function recoverFromEs3KeyFailure<T>(
  params: Es3RecoveryParams<T>
): Promise<Es3RecoveryOutcome<T>> {
  const {
    operation,
    gameKey,
    fileName,
    rawBuffer,
    activeStrategy,
    initialErr,
    resolveEs3Candidates,
    onEs3CandidateMatched,
    signal,
    shouldCancel,
    logger,
    aesFallbackOptions,
    retryEs3WithPassword,
    tryUnityAesFallback,
  } = params;

  if (
    !(
      initialErr instanceof SaveCodecError &&
      (initialErr.code === 'ES3_KEY_REQUIRED' || initialErr.code === 'ES3_KEY_INVALID')
    )
  ) {
    throw initialErr;
  }

  const effectiveSignal = signal ?? new AbortController().signal;

  if (resolveEs3Candidates) {
    throwIfCancelled(effectiveSignal, shouldCancel);
    let candidates: string[] = [];
    try {
      candidates = await resolveEs3Candidates(effectiveSignal);
    } catch (extractErr: unknown) {
      if (extractErr instanceof Error && extractErr.name === 'AbortError') {
        throw extractErr;
      }
      throwIfCancelled(effectiveSignal, shouldCancel);
      const errCode = (extractErr as NodeJS.ErrnoException)?.code;
      safeLog(
        logger,
        'warn',
        '[SaveDataEngine] ES3 password candidate extraction failed; suppressing extraction error',
        {
          operation,
          gameKey,
          fileName: baseName(fileName),
          code: typeof errCode === 'string' ? errCode : 'UNKNOWN',
          error: extractErr,
        }
      );
      candidates = [];
    }

    throwIfCancelled(effectiveSignal, shouldCancel);

    for (const candidate of candidates) {
      throwIfCancelled(effectiveSignal, shouldCancel);
      let matchedValue: T;
      try {
        matchedValue = await retryEs3WithPassword(candidate);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw err;
        }
        throwIfCancelled(effectiveSignal, shouldCancel);
        if (
          err instanceof SaveCodecError &&
          (err.code === 'ES3_KEY_INVALID' || err.code === 'ES3_KEY_REQUIRED')
        ) {
          continue;
        }
        throw err;
      }
      throwIfCancelled(effectiveSignal, shouldCancel);
      onEs3CandidateMatched?.(candidate);
      return { recoveredAs: 'unity-es3', value: matchedValue };
    }
  }

  const canTryUnityAes =
    normalizeSaveStrategy(activeStrategy) === 'unity-es3' &&
    !fileName.trim().toLowerCase().endsWith('.es3');
  if (!canTryUnityAes) {
    throw initialErr;
  }

  throwIfCancelled(effectiveSignal, shouldCancel);
  if (!UnityAesJsonSaveCodec.sniff(rawBuffer, aesFallbackOptions)) {
    throw initialErr;
  }

  try {
    const value = await tryUnityAesFallback(aesFallbackOptions);
    throwIfCancelled(effectiveSignal, shouldCancel);
    return { recoveredAs: 'unity-aes-json', value };
  } catch (aesErr: unknown) {
    if (aesErr instanceof Error && aesErr.name === 'AbortError') {
      throw aesErr;
    }
    throwIfCancelled(effectiveSignal, shouldCancel);
    if (aesErr instanceof SaveCodecError && aesErr.code === 'UNITY_AES_KEY_NOT_FOUND') {
      safeLog(
        logger,
        'warn',
        '[SaveDataEngine] Unity AES fallback failed to discover key after ES3 failure; rethrowing ES3 error',
        {
          operation,
          gameKey,
          fileName: baseName(fileName),
          code: aesErr.code,
          error: aesErr,
        }
      );
      throw initialErr;
    }
    throw aesErr;
  }
}
