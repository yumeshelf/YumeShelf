export interface LibraryLogger {
  debug?(message: string, context?: Readonly<Record<string, unknown>>): void;
  info?(message: string, context?: Readonly<Record<string, unknown>>): void;
  warn?(message: string, context?: Readonly<Record<string, unknown>>): void;
  error?(message: string, context?: Readonly<Record<string, unknown>>): void;
}

export const NOOP_LOGGER: LibraryLogger = Object.freeze({});

export function safeLog(
  logger: LibraryLogger | undefined,
  level: keyof LibraryLogger,
  message: string,
  getContext?: () => Readonly<Record<string, unknown>>
): void {
  if (!logger || logger === NOOP_LOGGER) return;
  const fn = logger[level];
  if (typeof fn !== 'function') return;
  try {
    const context = getContext ? getContext() : undefined;
    fn.call(logger, message, context);
  } catch {
    // Logger failures must never crash domain logic
  }
}

const SENSITIVE_LOG_KEYS = new Set([
  'apikey',
  'key',
  'secret',
  'token',
  'password',
  'usedpassword',
  'es3password',
  'authorization',
  'cookie',
  'credential',
]);

export function isSensitiveLogKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_LOG_KEYS.has(lower) || SENSITIVE_LOG_KEYS.has(lower.replace(/[_-]/g, ''));
}
