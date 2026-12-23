import { describe, expect, it } from 'vitest';
import type { Plugin } from 'vite';
import viteConfig from '../../../vite.config';

function getGuardGenerateBundle(): (
  options: Record<string, unknown>,
  bundle: Record<string, { type: string; modules: Record<string, unknown> }>
) => void {
  const plugins = (viteConfig.plugins ?? []) as Array<Plugin | Plugin[] | false | null | undefined>;
  const flatPlugins = plugins.flat().filter((p): p is Plugin => Boolean(p && typeof p === 'object'));
  const guard = flatPlugins.find((p) => p.name === 'ban-engine-runtime-in-renderer');
  if (!guard || typeof guard.generateBundle !== 'function') {
    throw new Error('ban-engine-runtime-in-renderer plugin with generateBundle hook not found');
  }
  return guard.generateBundle as unknown as (
    options: Record<string, unknown>,
    bundle: Record<string, { type: string; modules: Record<string, unknown> }>
  ) => void;
}

describe('ban-engine-runtime-in-renderer Vite guard', () => {
  it('allows browser-safe @yumeshelf/i18n root modules in renderer bundles', () => {
    const generateBundle = getGuardGenerateBundle();
    expect(() =>
      generateBundle(
        {},
        {
          'assets/main.js': {
            type: 'chunk',
            modules: {
              '/repo/packages/yume-i18n/src/index.ts': {},
              '/repo/packages/yume-i18n/src/locale-code.ts': {},
            },
          },
        }
      )
    ).not.toThrow();
  });

  it('blocks @yumeshelf/i18n/node with both POSIX and Windows backslash module paths', () => {
    const generateBundle = getGuardGenerateBundle();
    const blockedIds = [
      'packages/yume-i18n/src/node.ts',
      '/repo/packages/yume-i18n/src/node.ts',
      'packages\\yume-i18n\\src\\node.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-i18n\\src\\node.ts',
    ];

    for (const moduleId of blockedIds) {
      expect(() =>
        generateBundle(
          {},
          {
            'assets/main.js': {
              type: 'chunk',
              modules: { [moduleId]: {} },
            },
          }
        )
      ).toThrow(/\[Vite Build Error\].*@yumeshelf\/i18n\/node/);
    }
  });
});
