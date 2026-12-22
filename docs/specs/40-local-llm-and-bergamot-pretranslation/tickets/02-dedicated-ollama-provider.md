# 02 — Dedicated `ollama` Local LLM Provider in `addon-rpgm-pretranslator`

## Epic
PRD: Local LLM (Ollama) & Offline NMT (Bergamot) Pre-Translation with Provider-Scoped Manifest UI

## Status
planned

## Blocked by
- None — can start immediately *(Epic 38 sidecar & `--source-lang` baseline landed at `addon-rpgm-pretranslator` `v2.0.0` / `1d1ea0d`)*

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Dedicated `ollama` Provider Adapter, Endpoint Guard & CLI Routing**:
  - **Files:**
    - **[NEW]** [`src/translate/providers/ollama.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/providers/ollama.ts)
    - **[MODIFY]** [`src/translate/endpoint-guard.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/endpoint-guard.ts)
    - **[MODIFY]** [`src/translate/providers/openai-compatible.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/providers/openai-compatible.ts)
    - **[MODIFY]** [`src/translate/retry.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/retry.ts)
    - **[MODIFY]** [`src/translate/types.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/translate/types.ts)
    - **[MODIFY]** [`src/cli-args.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli-args.ts)
    - **[MODIFY]** [`src/cli.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli.ts)
    - **[MODIFY]** [`src/actions.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/actions.ts)
  - Register `ollama` as a distinct provider alongside `openai`, `google-gtx`, and `deepl`.
  - In `src/translate/endpoint-guard.ts` (`:172-176`), widen `validateProviderBaseUrl` to accept `'openai' | 'ollama' | 'deepl'` with `allowLoopbackHttp: provider === 'openai' || provider === 'ollama'` and update its JSDoc accordingly; in `src/cli-args.ts` (`:189`), widen `validateProviderUrlOrUsageError` to accept `'ollama'`.
  - In `src/translate/providers/openai-compatible.ts` (`:15-84`), export `DEFAULT_OPENAI_TIMEOUT_MS` (`:15`), `stripMarkdownCodeFence`, `parseOpenAiBatchContent`, and `SYSTEM_INSTRUCTION` so `ollama.ts` reuses the timeout constant, token-shielded batch JSON prompt (`OPENAI_PROMPT_VERSION = 'v2'`), response parser, and bisecting recovery invariant without duplicating them.
  - In `src/translate/retry.ts`, add provider-agnostic `failFastOnConnectionRefused?: boolean` to `FetchTextWithRetryOptions` and export a cycle-safe, depth-bounded helper `export function isConnectionRefusedError(err: unknown): boolean` (`MAX_ERROR_TRAVERSAL_DEPTH = 8`, tracking `seen = new Set<unknown>()`, checking `if (typeof current !== 'object' || current === null || depth > MAX_ERROR_TRAVERSAL_DEPTH || seen.has(current)) return false;` before traversing `errors` via `.some(...)` and `cause` recursively so nested Node 22 undici `TypeError('fetch failed', { cause: new AggregateError([ECONNREFUSED ::1, ECONNREFUSED 127.0.0.1]) })` and circular `cause`/`errors` chains terminate cleanly). In `src/translate/retry.ts:319-341`, place `else if (options?.failFastOnConnectionRefused === true && isConnectionRefusedError(err)) { throw new ProviderError('Provider connection refused', 'TRANSIENT', false, undefined, { cause: err }); }` strictly **after** `callerSignal?.aborted` (`:323`) and `timedOut` (`:325`) so cancellation and timeout semantics are never masked while `ollama` fails fast instead of sleeping through retry backoffs when Ollama is stopped.
  - Default `ollama` to loopback OpenAI-compatible endpoint (`http://127.0.0.1:11434/v1`) with no API key required and `DEFAULT_OPENAI_TIMEOUT_MS` (`90_000` ms, preserving caller `retryPolicy.timeoutMs` override), while permitting an explicit custom endpoint override validated by `validateProviderBaseUrl('ollama', ...)`. The `ollama` branch in `src/cli-args.ts` MUST **never** read `env['OPENAI_API_KEY']` (or any other provider API key), and `src/translate/providers/ollama.ts` MUST **never** accept an `apiKey` option or attach an `Authorization` header to outbound requests. (Keep `collectPreParseSecrets` in `src/cli.ts:109-122` scrubbing `OPENAI_API_KEY` and `DEEPL_API_KEY` from `stderr` as defense-in-depth.)
  - Extract a pure model-name validation helper into `src/utils/validation.ts` (alongside `FORBIDDEN_KEYS` and `CONTROL_CHAR_RE`, zero domain imports; `trimmed.length > 0`, `trimmed.length <= MAX_MODEL_LENGTH` [`1024`], `!CONTROL_CHAR_RE.test(trimmed)`) shared downward by both `src/cli-args.ts:220-235` and `src/translate/providers/ollama.ts` (avoiding cross-imports between `cli-args.ts` and `providers/`): in `src/cli-args.ts`, preserve `openai`'s existing `DEFAULT_OPENAI_MODEL` (`gpt-4o-mini`) fallback when `--model` is omitted (validating via the shared helper only when provided on `openai`, preserving `tests/cli-actions.test.ts:261-271,295-305`), while requiring `--model` on `ollama` (failing fast with `CliUsageError` / exit code `2` and clear guidance such as `e.g. "gemma4:12b"` when omitted or invalid rather than falling back to `DEFAULT_OPENAI_MODEL` / `gpt-4o-mini`). `OllamaProvider`'s constructor validates `options.model` via the same pure helper and maps failures to `new ProviderError(..., 'BAD_REQUEST', false)` (keeping `OllamaProvider` decoupled from `CliUsageError`), and passes any echoed `this.model` in `404` / timeout diagnostics through `this.redact(...)`.

- [x] 2. **Actionable Non-Tech Error Diagnostics, Shared Exhaustive Secret Collection & Cache Isolation**:
  - **Files:**
    - **[MODIFY]** [`src/cli-args.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli-args.ts)
    - **[MODIFY]** [`src/cli.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/cli.ts)
    - **[MODIFY]** [`src/storage/translation-cache.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/storage/translation-cache.ts)
    - **[MODIFY]** [`src/actions.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/src/actions.ts)
  - Surface clear, human-readable error messages for common local-LLM failure modes: Ollama server unreachable/not started (`ECONNREFUSED`), requested model not pulled (`404` / model-not-found, showing `ollama pull <model>`), and timeout on slow local hardware. In `src/translate/providers/ollama.ts`, intercept `res.status === 404` directly inside `parseResponse` **before** calling `throwIfHttpError` (rather than matching `err.message.includes('HTTP 404')` after `throwIfHttpError`, since `ProviderError` at `src/translate/types.ts:15-26` has no `status` property) and throw `new ProviderError(..., 'BAD_REQUEST', false)` passing both `this.model` AND any included response-body snippet (`this.redact(res.bodyText).slice(0, 512)`) through `this.redact(...)` so direct callers remain safe outside `src/cli.ts`'s stderr redactor. For timeouts and connection-refused errors, match the actual `ProviderError` contract emitted by `src/translate/retry.ts` (`code: 'TIMEOUT'` or `code: 'TRANSIENT', retryable: false` with exported `isConnectionRefusedError(err)` — `ProviderErrorCode` in `src/translate/types.ts:7-13` has no `'ECONNREFUSED'` variant) around `fetchTextWithRetry` in `ollama.ts`:
    ```ts
    if (err instanceof ProviderError && err.code === 'TIMEOUT') {
      throw new ProviderError(
        `Ollama request timed out for model "${this.redact(this.model)}". Local models can be slow on large batches; try a smaller model or lower --concurrency.`,
        err.code,
        err.retryable,
        undefined,
        { cause: err }
      );
    }
    if (
      err instanceof ProviderError &&
      err.code === 'TRANSIENT' &&
      !err.retryable &&
      isConnectionRefusedError(err)
    ) {
      throw new ProviderError(
        `Could not connect to Ollama at ${this.redact(this.normalizedBaseUrl)}. Make sure Ollama is installed and running, then try again.`,
        err.code,
        false,
        undefined,
        { cause: err }
      );
    }
    throw err;
    ```
    This preserves `code`, `retryable`, and `{ cause: err }` while passing `this.model` and `this.normalizedBaseUrl` through `this.redact(...)` so `src/cli.ts`'s `formatConciseSummaryLine`—which runs unconditionally at all verbosity levels (`src/cli.ts:82-87`), with `-v`/`--debug` additionally prepending `redact(err.stack)`—retains the underlying cause chain. Update `formatSingleErrorNode` / `formatConciseSummaryLine` in `src/cli.ts:33-75` to expand `AggregateError.errors` (both for root-level `AggregateError` and nested `cause` nodes) with a single-owner `visited` cycle guard and depth budget (`depth + 1`, stopping with `[Truncated]` at `MAX_CAUSE_DEPTH = 8`), slicing up to 4 entries with a truncation note when `err.errors.length > 4`, preserving `extractErrorCode(item)` on non-`Error` plain objects (e.g., `{ code: 'ECONNREFUSED' }`), falling back to `err.name || 'AggregateError'` when both `message` and `errors` are empty (avoiding trailing `-> )`), and running the final `summaryLine` through `redact(...)` and `MAX_STDERR_SUMMARY_CHARS`.
  - Extract a single exhaustive `collectProviderSecrets(config: TranslateProviderConfig): string[]` helper next to `TranslateProviderConfig` in `src/cli-args.ts` (eliminating the duplicated non-exhaustive `if / else if` chains at `src/cli.ts:167-172` and `src/actions.ts:124-129`):
    ```ts
    export function collectProviderSecrets(config: TranslateProviderConfig): string[] {
      switch (config.provider) {
        case 'openai':
          return typeof config.apiKey === 'string' && config.apiKey.trim().length > 0
            ? [config.apiKey]
            : [];
        case 'deepl':
          return typeof config.apiKey === 'string' && config.apiKey.trim().length > 0
            ? [config.apiKey]
            : [];
        case 'google-gtx':
        case 'ollama':
          return [];
        default: {
          const _exhaustive: never = config;
          throw new Error(
            `Unhandled provider: ${String((_exhaustive as { provider?: unknown }).provider)}`
          );
        }
      }
    }
    ```
    Update `src/actions.ts:5` from `import type { TranslateCommand } from './cli-args.js';` to also value-import `collectProviderSecrets` (required under `NodeNext`), replace `src/actions.ts:124-129` with `const secrets = collectProviderSecrets(command.providerConfig);`, and replace `src/cli.ts:167-172` with `mergedSecrets.push(...collectProviderSecrets(command.providerConfig))`.
  - Enforce exhaustive `switch` statements carrying a fail-fast `default: { const _exhaustive: never = ...; throw new Error(...); }` guard at all remaining provider union dispatch sites:
    - `runTranslateAction` `modelName` derivation (`src/actions.ts:279-284`, populating `modelName` for `'ollama'` in `.yumeshelf-item.json` descriptors and labels)
    - `computeModelHash` (`src/storage/translation-cache.ts:9-16,54-62`, widening `TranslationCacheKeyInput` to include `'ollama'` alongside `'openai'` and switching on `input.provider` with an explicit `'ollama'` branch `normalizedBaseUrl|modelId|promptVersion` and `default: { const _exhaustive: never = input; throw new Error(...); }`)

- [x] 3. **Automated Tests**:
  - **Files:**
    - **[MODIFY]** [`tests/providers.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/providers.test.ts)
    - **[MODIFY]** [`tests/cli-actions.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/cli-actions.test.ts)
    - **[MODIFY]** [`tests/translation-cache.test.ts`](file:///D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator/tests/translation-cache.test.ts)
  - Anchor `'ollama'` SSRF assertions alongside existing provider endpoint-guard tests in `tests/providers.test.ts` (`:845-848`) verifying loopback HTTP is allowed while non-loopback plaintext `http://` endpoints (e.g., `http://192.168.1.10:11434/v1`) and IMDS/link-local literals (`169.254.0.0/16`, `0.0.0.0/8`, `::/128`, `fe80::/10`, `fd00:ec2::254`, `::ffff:0:0/96`) are rejected (preserving `https://` LAN Ollama servers).
  - Test credential isolation and `--model` validation in `tests/providers.test.ts` and `tests/cli-actions.test.ts`: (a) when `OPENAI_API_KEY` is set in `env`, invoking `--provider ollama` sends zero `Authorization` header (via loopback mock HTTP server for default loopback, and via injected `fetchFn` into `OllamaProvider` or `expect('apiKey' in parsed.providerConfig).toBe(false)` from `parseCliArgs` for a custom `https://` endpoint to avoid TLS cert failures in headless CI), and (b) both `--provider ollama --model` in `parseCliArgs` (`CliUsageError`) and direct `new OllamaProvider({ model })` construction (`ProviderError` with `code: 'BAD_REQUEST'`, `retryable: false`) reject empty/whitespace strings, control characters (`\r`, `\n`, `\0`, ESC), and strings exceeding `MAX_MODEL_LENGTH` (`1024`).
  - Test `failFastOnConnectionRefused` deterministically in `tests/providers.test.ts` by injecting both `fetchFn` and `retryPolicy: { maxAttempts: 3, baseDelayMs: 500, sleepFn }` and asserting `err instanceof ProviderError`, `err.retryable === false`, `err.cause === originalError`, `expect(fetchFn).toHaveBeenCalledTimes(1)`, and `expect(sleepFn).not.toHaveBeenCalled()` across all four error shapes (direct `err.code = 'ECONNREFUSED'`, wrapped `err.cause = { code: 'ECONNREFUSED' }`, flat `new AggregateError([{ code: 'ECONNREFUSED' }])`, and real Node 22 undici dual-stack `new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('connect ECONNREFUSED ::1:11434'), { code: 'ECONNREFUSED' }), Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' })]) })`), plus: (a) a circular `cause` guard test confirming `fetchTextWithRetry` terminates without `RangeError` and retries `maxAttempts` times via `sleepFn`, (b) a depth-bound test with a `cause` chain of depth `9` (`> MAX_ERROR_TRAVERSAL_DEPTH = 8`) ending in `ECONNREFUSED` confirming traversal stops at depth `8` and retries `maxAttempts` times, and (c) a paired negative control test confirming `failFastOnConnectionRefused: false` (or omitted) still retries `maxAttempts` times and invokes `sleepFn`.
  - Test `collectProviderSecrets` directly in `tests/cli-actions.test.ts` covering every `TranslateProviderConfig` branch (`openai` with/without `apiKey`, `deepl`, `google-gtx`, `ollama`) including padded and whitespace-only `apiKey` inputs, and extend `createFatalCrashHandler` / `stderr` formatting tests in `tests/cli-actions.test.ts:438-542` to verify: (a) Node 22 undici `TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('connect ECONNREFUSED ::1:11434'), { code: 'ECONNREFUSED' }), Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' })]) })` preserves `ECONNREFUSED` and inner loopback failure details after redaction with zero trailing `-> )`; (b) an `AggregateError` with `> 4` entries renders only the first 4 entries plus a truncation note; (c) an empty `new AggregateError([])` renders a non-empty label rather than `-> )`; and (d) a secret embedded inside an `AggregateError.errors` entry is redacted to `[REDACTED]` via `createSecretRedactor`.
  - Test successful batch translation against a mock local Ollama loopback server, bisecting fallback on malformed model output, missing-model (`404`), timeout (`TIMEOUT`), and connection-refused (`OllamaProvider.translateBatch` against a connection-refused `fetchFn`) diagnostics deterministically (injecting a `fetchFn` that rejects on `init.signal` abort for timeout and rejects with `ECONNREFUSED` for connection-refused, `retryPolicy: { maxAttempts: 1, timeoutMs: 25, sleepFn }` or `vi.useFakeTimers()` with `vi.useRealTimers()` in `afterEach`, and `redact: createSecretRedactor({ secrets: [sentinel] })` with `sentinel.trim().length >= 4` inside `model` / `baseUrl` — asserting `err instanceof ProviderError`, expected `code` [`'BAD_REQUEST'` for `404`, `'TIMEOUT'` for timeout, `'TRANSIENT'` + `retryable: false` + `{ cause: originalRetryError }` for connection-refused], actionable guidance [including Ollama-is-not-running message on connection-refused], `[REDACTED]` present, and raw `sentinel` absent on `404` [including a secret sentinel echoed in `res.bodyText`], `TIMEOUT`, and connection-refused), empty `--model` rejection, `.yumeshelf-item.json` `modelName` population, and cache isolation between `ollama` and `openai`.

## Acceptance Criteria
- [x] Running `translate --provider ollama --model <name>` targets `http://127.0.0.1:11434/v1` by default without requiring `OPENAI_API_KEY`, never reads `env['OPENAI_API_KEY']` or attaches an `Authorization` header even when `OPENAI_API_KEY` is set.
- [x] `validateProviderBaseUrl` and `validateProviderUrlOrUsageError` accept `'ollama'`, allowing loopback HTTP while rejecting non-loopback plaintext `http://` and IMDS/link-local SSRF targets (preserving `https://` LAN Ollama servers).
- [x] A pure model-name validation helper (`trimmed.length > 0`, `MAX_MODEL_LENGTH = 1024`, `CONTROL_CHAR_RE`) is shared across `src/cli-args.ts` (preserving `openai`'s `DEFAULT_OPENAI_MODEL` / `gpt-4o-mini` fallback when `--model` is omitted and validating only when provided, keeping `tests/cli-actions.test.ts:261-271,295-305` intact verbatim; requiring `--model` on `ollama` and failing fast with `CliUsageError` / exit code `2` when omitted or invalid) and `OllamaProvider`'s constructor (`ProviderError(..., 'BAD_REQUEST', false)`, verified directly in `tests/providers.test.ts`), and echoed `this.model` in diagnostics passes through `this.redact(...)`.
- [x] Connection-refused (`ECONNREFUSED`) exports and uses cycle-safe, depth-bounded `isConnectionRefusedError` (`MAX_ERROR_TRAVERSAL_DEPTH = 8`, placed after `callerSignal?.aborted` and `timedOut` in `src/translate/retry.ts`) and fails fast without retry backoff (`err instanceof ProviderError`, `err.code === 'TRANSIENT'`, `err.retryable === false`, `err.cause === originalError`, `fetchFn` called once, `sleepFn` not called across direct `err.code`, `err.cause`, flat `AggregateError`, and Node 22 undici `TypeError('fetch failed', { cause: AggregateError([...]) })`; circular `cause`, depth `9` `cause` chain, and `failFastOnConnectionRefused: false`/omitted all retry `maxAttempts` times cleanly); `src/cli.ts` (`formatSingleErrorNode` / `formatConciseSummaryLine`) expands `AggregateError.errors` (root and `cause`, bounded by `visited`, `MAX_CAUSE_DEPTH = 8`, and max 4 entries with truncation note, handling plain `{ code }` objects and empty `AggregateError([])`) so Node 22 undici `ECONNREFUSED` causes survive redaction on `stderr` with zero trailing `-> )` (verified in `tests/cli-actions.test.ts`); model-not-found (`404`) responses are intercepted directly on `res.status === 404` inside `ollama.ts` `parseResponse` before `throwIfHttpError` (throwing `ProviderError(..., 'BAD_REQUEST', false)` with both `this.model` and any response-body snippet `this.redact(res.bodyText).slice(0, 512)` passed through `this.redact(...)`), and `ollama.ts` catches `err instanceof ProviderError && err.code === 'TIMEOUT'` as well as `err instanceof ProviderError && err.code === 'TRANSIENT' && !err.retryable && isConnectionRefusedError(err)` to re-wrap with `{ cause: err }` and distinct, actionable non-technical diagnostic messages while passing echoed `this.model` and `this.normalizedBaseUrl` through `this.redact(...)` (verified in `tests/providers.test.ts` via real `createSecretRedactor({ secrets: [sentinel] })` confirming `[REDACTED]` present and raw sentinel absent across `model`, `normalizedBaseUrl`, and `404` `res.bodyText`, plus `OllamaProvider.translateBatch` connection-refused `code: 'TRANSIENT'`, `retryable: false`, `{ cause }` assertions).
- [x] `collectProviderSecrets` in `src/cli-args.ts` (consumed by both `src/cli.ts` and `src/actions.ts`), `actions.ts` (`modelName`), and `translation-cache.ts` (`computeModelHash`) use exhaustive `switch` + `never` guards with zero non-exhaustive `if` / `'default'` fallthroughs; cache entries and `.yumeshelf-item.json` metadata (`provider: "ollama"` + `modelName`) remain isolated from `openai`, `google-gtx`, and `deepl`.
- [x] Execute automated verification command: `pnpm run build && pnpm run typecheck && pnpm test` in `addon-rpgm-pretranslator`.

## Verification Command
```bash
pnpm --dir D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator run build && pnpm --dir D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator run typecheck && pnpm --dir D:/Projects/YumeShelf-Org/addon-rpgm-pretranslator test
```
