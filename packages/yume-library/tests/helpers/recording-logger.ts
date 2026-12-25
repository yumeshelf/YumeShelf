import type { LibraryLogger } from '../../src/logger.js';

export interface RecordedLogEntry {
  readonly level: keyof LibraryLogger;
  readonly message: string;
  readonly context: Readonly<Record<string, unknown>> | undefined;
}

export interface RecordingLogger extends LibraryLogger {
  readonly entries: RecordedLogEntry[];
  readonly debugCalls: RecordedLogEntry[];
  readonly infoCalls: RecordedLogEntry[];
  readonly warnCalls: RecordedLogEntry[];
  readonly errorCalls: RecordedLogEntry[];
  clear(): void;
}

export function createRecordingLogger(): RecordingLogger {
  const entries: RecordedLogEntry[] = [];
  const debugCalls: RecordedLogEntry[] = [];
  const infoCalls: RecordedLogEntry[] = [];
  const warnCalls: RecordedLogEntry[] = [];
  const errorCalls: RecordedLogEntry[] = [];

  const record = (
    bucket: RecordedLogEntry[],
    level: keyof LibraryLogger,
    message: string,
    context?: Readonly<Record<string, unknown>>
  ): void => {
    const entry: RecordedLogEntry = { level, message, context };
    entries.push(entry);
    bucket.push(entry);
  };

  return {
    entries,
    debugCalls,
    infoCalls,
    warnCalls,
    errorCalls,
    debug(message, context) {
      record(debugCalls, 'debug', message, context);
    },
    info(message, context) {
      record(infoCalls, 'info', message, context);
    },
    warn(message, context) {
      record(warnCalls, 'warn', message, context);
    },
    error(message, context) {
      record(errorCalls, 'error', message, context);
    },
    clear() {
      entries.length = 0;
      debugCalls.length = 0;
      infoCalls.length = 0;
      warnCalls.length = 0;
      errorCalls.length = 0;
    },
  };
}
