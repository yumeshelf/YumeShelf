import { describe, expect, it, vi } from 'vitest';
import { createCategoryState } from '../category-state';
import { createSanitizedLibraryHostLogger } from './library-host-logger';

describe('createSanitizedLibraryHostLogger', () => {
  it('suppresses sink errors and invokes injectable target', () => {
    const warn = vi.fn(() => {
      throw new Error('broken pipe');
    });
    const logger = createSanitizedLibraryHostLogger({ target: { warn } });
    expect(() => logger.warn?.('hello')).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('redacts all 10 separator-insensitive sensitive keys and skips prototype keys', () => {
    const info = vi.fn();
    const logger = createSanitizedLibraryHostLogger({ target: { info } });
    const rawContext = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","es3Password":"a","es3_password":"b","es3-password":"c","usedPassword":"d","authorization":"e","cookie":"f","credential":"g","apiKey":"h","key":"i","secret":"j","token":"k","password":"l","safe":"ok"}'
    ) as Record<string, unknown>;

    logger.info?.('audit', rawContext);
    expect(info).toHaveBeenCalledTimes(1);
    const sanitized = info.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.hasOwn(sanitized, '__proto__')).toBe(false);
    expect(Object.hasOwn(sanitized, 'constructor')).toBe(false);
    expect(Object.hasOwn(sanitized, 'prototype')).toBe(false);
    expect(sanitized.es3Password).toBe('[REDACTED]');
    expect(sanitized.es3_password).toBe('[REDACTED]');
    expect(sanitized['es3-password']).toBe('[REDACTED]');
    expect(sanitized.usedPassword).toBe('[REDACTED]');
    expect(sanitized.authorization).toBe('[REDACTED]');
    expect(sanitized.cookie).toBe('[REDACTED]');
    expect(sanitized.credential).toBe('[REDACTED]');
    expect(sanitized.apiKey).toBe('[REDACTED]');
    expect(sanitized.key).toBe('[REDACTED]');
    expect(sanitized.secret).toBe('[REDACTED]');
    expect(sanitized.token).toBe('[REDACTED]');
    expect(sanitized.password).toBe('[REDACTED]');
    expect(sanitized.safe).toBe('ok');
  });

  it('normalizes *ErrorChain fields, redacts secrets before path sanitization, and breaks circular refs', () => {
    const errorSink = vi.fn();
    const logger = createSanitizedLibraryHostLogger({ target: { error: errorSink } });

    const rootErr = new Error('Open C:\\Users\\alice\\db.json failed with apiKey=sk-1234567890abcdef1234567890');
    const backupErr = new Error('Backup /home/bob/db.bak failed');
    const rollbackErr = new Error('Rollback /Users/charlie/db.json failed');
    const originalErr = new Error('Original fail');
    const circular: Record<string, unknown> = { label: 'node' };
    circular.self = circular;

    logger.error?.(
      'Failed in C:\\Users\\alice\\app Authorization: Bearer sk-1234567890abcdef1234567890',
      {
        error: rootErr,
        backupError: backupErr,
        rollbackError: rollbackErr,
        originalError: originalErr,
        cause: 'raw-cause C:\\Users\\alice\\cause.txt',
        unreadableDirs: ['C:\\Users\\alice\\locked'],
        configuredRoots: ['/home/bob/games'],
        circular,
      }
    );

    const [safeMessage, safeCtx] = errorSink.mock.calls[0] as [string, Record<string, unknown>];
    expect(safeMessage).toContain('<USER_DIR>');
    expect(safeMessage).not.toContain('alice');
    expect(safeMessage).not.toContain('sk-1234567890abcdef1234567890');

    expect(Object.hasOwn(safeCtx, 'error')).toBe(false);
    expect(Array.isArray(safeCtx.errorChain)).toBe(true);
    const firstChain = (safeCtx.errorChain as Array<{ message: string }>)[0];
    expect(firstChain.message).toContain('<USER_DIR>');
    expect(firstChain.message).not.toContain('sk-1234567890abcdef1234567890');

    expect(Array.isArray(safeCtx.backupErrorChain)).toBe(true);
    expect(Array.isArray(safeCtx.rollbackErrorChain)).toBe(true);
    expect(Array.isArray(safeCtx.originalErrorChain)).toBe(true);
    expect(Array.isArray(safeCtx.cause)).toBe(true);
    expect((safeCtx.cause as Array<{ message: string }>)[0].message).toContain('<USER_DIR>');

    expect((safeCtx.unreadableDirs as string[])[0]).toContain('<USER_DIR>');
    expect((safeCtx.configuredRoots as string[])[0]).toContain('<USER_DIR>');
    expect((safeCtx.circular as Record<string, unknown>).self).toBe('[Circular]');

    errorSink.mockClear();
    logger.error?.('str err', { error: 'Failed at /home/bob/file with api_key=sk-1234567890abcdef1234567890' });
    const strCtx = errorSink.mock.calls[0][1] as Record<string, unknown>;
    expect(typeof strCtx.error).toBe('string');
    expect(strCtx.error).toContain('<USER_DIR>');
    expect(strCtx.error).not.toContain('sk-1234567890abcdef1234567890');
  });

  it('wires createCategoryState safely when options.fs is null', async () => {
    const service = createCategoryState({ fs: null, stateFile: '' });
    expect(service.isDegraded()).toBe(false);
    const state = await service.loadCategoryState();
    expect(state.version).toBe(1);
    expect(state.tree).toEqual([]);
  });
});
