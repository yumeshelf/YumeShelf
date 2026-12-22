import { TranslationError } from '../errors.js';
import { fetchWithRetry, type RetryDeps } from '../retry.js';
import type { ProviderBatchLimits, TranslationProvider } from '../types.js';

const BATCH_EXECUTE_ENDPOINT =
  'https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=MkEWBc&source-path=%2F&rt=c';
const RPC_ID = 'MkEWBc';
const XSSI_PREFIX_RE = /^\)\]\}'\s*/;

const GOOGLE_V2_LIMITS: ProviderBatchLimits = {
  maxItemsPerBatch: 15,
  maxCharsPerBatch: 2000,
  maxItemLength: 300,
  maxConcurrency: 1,
  interChunkDelayMs: 600,
  maxRetries429: 2,
  maxRetriesTransient: 2,
};

export interface GoogleV2ProviderOptions {
  readonly fetchFn?: typeof fetch;
  readonly retryDeps?: RetryDeps;
  readonly perAttemptTimeoutMs?: number;
  readonly maxResponseBytes?: number;
}

function buildGoogleV2Body(text: string, sourceLang: string, targetLang: string): string {
  const rpcArgs = JSON.stringify([[text, sourceLang, targetLang, true], [null]]);
  return new URLSearchParams({
    'f.req': JSON.stringify([[[RPC_ID, rpcArgs, null, 'generic']]]),
  }).toString();
}

function findRpcPayload(envelope: unknown): string | null {
  if (!Array.isArray(envelope)) return null;
  for (const item of envelope) {
    if (Array.isArray(item) && item[0] === 'wrb.fr' && item[1] === RPC_ID && typeof item[2] === 'string') {
      return item[2];
    }
  }
  return null;
}

function extractGoogleV2Text(bodyText: string): string {
  const cleaned = bodyText.replace(XSSI_PREFIX_RE, '');
  let rpcPayload: string | null = null;

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('[')) continue;
    let parsedLine: unknown;
    try {
      parsedLine = JSON.parse(line);
    } catch {
      continue;
    }
    const found = findRpcPayload(parsedLine);
    if (found !== null) {
      rpcPayload = found;
      break;
    }
  }

  if (rpcPayload === null) {
    throw new TranslationError('INVALID_RESPONSE', 'Google Translate V2 response missing MkEWBc payload');
  }

  let inner: unknown;
  try {
    inner = JSON.parse(rpcPayload);
  } catch (err) {
    throw new TranslationError('INVALID_RESPONSE', 'Google Translate V2 returned malformed inner JSON', {
      cause: err,
    });
  }

  const blocks =
    Array.isArray(inner) && Array.isArray(inner[1]) && Array.isArray(inner[1][0])
      ? (inner[1][0] as unknown[])
      : null;
  if (!blocks) {
    throw new TranslationError('INVALID_RESPONSE', 'Google Translate V2 returned unexpected payload shape');
  }

  let joined = '';
  let sawSegment = false;
  for (const block of blocks) {
    if (!Array.isArray(block) || !Array.isArray(block[5])) continue;
    for (const seg of block[5] as unknown[]) {
      if (Array.isArray(seg) && typeof seg[0] === 'string') {
        joined += seg[0];
        sawSegment = true;
      }
    }
  }

  if (!sawSegment) {
    throw new TranslationError('INVALID_RESPONSE', 'Google Translate V2 response contained no translated segments');
  }

  return joined;
}

export class GoogleV2Provider implements TranslationProvider {
  readonly id = 'google-v2' as const;
  readonly limits: ProviderBatchLimits = GOOGLE_V2_LIMITS;

  private readonly fetchFn?: typeof fetch;
  private readonly retryDeps?: RetryDeps;
  private readonly perAttemptTimeoutMs?: number;
  private readonly maxResponseBytes?: number;

  constructor(options?: GoogleV2ProviderOptions) {
    this.fetchFn = options?.fetchFn;
    this.retryDeps = options?.retryDeps;
    this.perAttemptTimeoutMs = options?.perAttemptTimeoutMs;
    this.maxResponseBytes = options?.maxResponseBytes;
  }

  async translateChunk(
    texts: readonly string[],
    options: {
      targetLang: string;
      signal: AbortSignal;
      deadlineMs: number;
      onRateLimit?: (retryAfterMs: number) => void;
    }
  ): Promise<string[]> {
    if (texts.length === 0) return [];

    const query = texts.join('\n');
    const body = buildGoogleV2Body(query, 'auto', options.targetLang);

    const { status, bodyText } = await fetchWithRetry({
      fetchFn: this.fetchFn,
      url: BATCH_EXECUTE_ENDPOINT,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
        },
        body,
        redirect: 'error',
      },
      signal: options.signal,
      deadlineMs: options.deadlineMs,
      maxRetries429: this.limits.maxRetries429,
      maxRetriesTransient: this.limits.maxRetriesTransient,
      perAttemptTimeoutMs: this.perAttemptTimeoutMs,
      maxResponseBytes: this.maxResponseBytes,
      onRateLimit: options.onRateLimit,
      deps: this.retryDeps,
    });

    if (status < 200 || status >= 300) {
      throw new TranslationError('UPSTREAM_ERROR', `Google Translate V2 returned HTTP ${status}`, {
        statusCode: status,
      });
    }

    const joinedText = extractGoogleV2Text(bodyText);

    if (texts.length === 1) {
      return [joinedText];
    }

    const translatedLines = joinedText.split(/\r?\n/);
    if (translatedLines.length !== texts.length) {
      throw new TranslationError(
        'INVALID_RESPONSE',
        `Google Translate V2 line count mismatch: expected ${texts.length}, got ${translatedLines.length}`,
        { bisectCandidate: true }
      );
    }

    return translatedLines;
  }

  async testConnection(options: {
    signal: AbortSignal;
    timeoutMs?: number;
  }): Promise<{ ok: true; latencyMs: number }> {
    const now = this.retryDeps?.now ?? (() => performance.now());
    const timeoutMs = options.timeoutMs ?? 10_000;
    const start = now();
    const deadlineMs = start + timeoutMs;
    const body = buildGoogleV2Body('hello', 'auto', 'en');

    const { status, bodyText } = await fetchWithRetry({
      fetchFn: this.fetchFn,
      url: BATCH_EXECUTE_ENDPOINT,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
        },
        body,
        redirect: 'error',
      },
      signal: options.signal,
      deadlineMs,
      maxRetries429: 0,
      maxRetriesTransient: 0,
      perAttemptTimeoutMs: timeoutMs,
      maxResponseBytes: this.maxResponseBytes,
      deps: this.retryDeps,
    });

    if (status < 200 || status >= 300) {
      throw new TranslationError(
        'UPSTREAM_ERROR',
        `Google Translate V2 connection probe returned HTTP ${status}`,
        { statusCode: status }
      );
    }

    extractGoogleV2Text(bodyText);

    return {
      ok: true,
      latencyMs: Math.max(0, Math.round(now() - start)),
    };
  }
}
