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

  it('allows @yumeshelf/engine/save-patch and exact update-key.ts/sanitize.ts modules (POSIX and Windows paths)', () => {
    const generateBundle = getGuardGenerateBundle();
    const allowedIds = [
      'packages/yume-engine/src/save-patch/index.ts',
      '/repo/packages/yume-engine/src/save-patch/save-patch-dsl.ts',
      'packages\\yume-engine\\src\\save-patch\\arithmetic-expression.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-engine\\src\\save-patch\\field-classifiers.ts',
      'packages/yume-engine/src/save-codecs/update-key.ts',
      '/repo/packages/yume-engine/src/save-codecs/update-key.ts',
      'packages\\yume-engine\\src\\save-codecs\\update-key.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-engine\\src\\save-codecs\\update-key.ts',
      'packages/yume-engine/src/save-codecs/sanitize.ts',
      '/repo/packages/yume-engine/src/save-codecs/sanitize.ts',
      'packages\\yume-engine\\src\\save-codecs\\sanitize.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-engine\\src\\save-codecs\\sanitize.ts',
    ];

    for (const moduleId of allowedIds) {
      expect(() =>
        generateBundle(
          {},
          {
            'assets/saveEditor.js': {
              type: 'chunk',
              modules: { [moduleId]: {} },
            },
          }
        )
      ).not.toThrow();
    }
  });

  it('blocks non-allowlisted @yumeshelf/engine runtime modules and near-miss lookalikes', () => {
    const generateBundle = getGuardGenerateBundle();
    const blockedIds = [
      'packages/yume-engine/src/save-codecs/index.ts',
      '/repo/packages/yume-engine/src/save-codecs/index.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-engine\\src\\save-codecs\\index.ts',
      'packages/yume-engine/src/index.ts',
      '/repo/packages/yume-engine/src/index.ts',
      'packages/yume-engine/src/fs/node-fs-provider.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-engine\\src\\fs\\node-fs-provider.ts',
      'packages/yume-engine/src/save-codecs/update-key.ts.bak',
      '/repo/packages/yume-engine/src/save-codecs/update-key-extra.ts',
      'evil-packages/yume-engine/src/save-codecs/sanitize.ts',
    ];

    for (const moduleId of blockedIds) {
      expect(() =>
        generateBundle(
          {},
          {
            'assets/saveEditor.js': {
              type: 'chunk',
              modules: { [moduleId]: {} },
            },
          }
        )
      ).toThrow(/\[Vite Build Error\]/);
    }
  });

  it('allows exact @yumeshelf/translator bergamot manifest modules (POSIX and Windows paths)', () => {
    const generateBundle = getGuardGenerateBundle();
    const allowedIds = [
      'packages/yume-translator/src/bergamot/manifest-browser.ts',
      '/repo/packages/yume-translator/src/bergamot/manifest-browser.ts',
      'packages\\yume-translator\\src\\bergamot\\manifest-browser.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-translator\\src\\bergamot\\manifest-browser.ts',
      'packages/yume-translator/src/bergamot/model-manifest.ts',
      '/repo/packages/yume-translator/src/bergamot/model-manifest.ts',
      'packages\\yume-translator\\src\\bergamot\\model-manifest.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-translator\\src\\bergamot\\model-manifest.ts',
    ];

    for (const moduleId of allowedIds) {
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
      ).not.toThrow();
    }
  });

  it('blocks @yumeshelf/translator root, /bergamot, /file-cache, worker/manager, and manifest lookalikes', () => {
    const generateBundle = getGuardGenerateBundle();
    const blockedIds = [
      'packages/yume-translator/src/index.ts',
      '/repo/packages/yume-translator/src/index.ts',
      'packages/yume-translator/src/bergamot/index.ts',
      '/repo/packages/yume-translator/src/bergamot/index.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-translator\\src\\bergamot\\index.ts',
      'packages/yume-translator/src/file-cache/index.ts',
      '/repo/packages/yume-translator/src/file-cache/index.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-translator\\src\\file-cache\\index.ts',
      'packages/yume-translator/src/bergamot/bergamot-worker.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-translator\\src\\bergamot\\bergamot-worker.ts',
      'packages/yume-translator/src/bergamot/model-manager.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-translator\\src\\bergamot\\model-manager.ts',
      'packages/yume-translator/src/bergamot/manifest-browser.ts.bak',
      '/repo/packages/yume-translator/src/bergamot/manifest-browser-extra.ts',
      'packages/yume-translator/src/bergamot/model-manifest-extra.ts',
      'evil-packages/yume-translator/src/bergamot/model-manifest.ts',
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
      ).toThrow(/\[Vite Build Error\]/);
    }
  });

  it('orders @yumeshelf/translator/bergamot-manifest alias before @yumeshelf/translator/bergamot', () => {
    const aliases = viteConfig.resolve?.alias as Record<string, string>;
    const keys = Object.keys(aliases);
    const manifestIdx = keys.indexOf('@yumeshelf/translator/bergamot-manifest');
    const bergamotIdx = keys.indexOf('@yumeshelf/translator/bergamot');
    const fileCacheIdx = keys.indexOf('@yumeshelf/translator/file-cache');
    const typesIdx = keys.indexOf('@yumeshelf/translator/types');
    const rootIdx = keys.indexOf('@yumeshelf/translator');

    expect(manifestIdx).toBeGreaterThanOrEqual(0);
    expect(manifestIdx).toBeLessThan(bergamotIdx);
    expect(bergamotIdx).toBeLessThan(fileCacheIdx);
    expect(fileCacheIdx).toBeLessThan(typesIdx);
    expect(typesIdx).toBeLessThan(rootIdx);
  });

  it('allows exact @yumeshelf/library/identity modules (POSIX and Windows paths)', () => {
    const generateBundle = getGuardGenerateBundle();
    const allowedIds = [
      'packages/yume-library/src/identity/index.ts',
      '/repo/packages/yume-library/src/identity/index.ts',
      'packages\\yume-library\\src\\identity\\index.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-library\\src\\identity\\index.ts',
      'packages/yume-library/src/identity/path-subsumption.ts',
      'packages/yume-library/src/identity/object-guards.ts',
      '/repo/packages/yume-library/src/identity/object-guards.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-library\\src\\identity\\path-subsumption.ts',
    ];

    for (const moduleId of allowedIds) {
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
      ).not.toThrow();
    }
  });

  it('blocks @yumeshelf/library root, /node, storage/categories, and identity lookalikes', () => {
    const generateBundle = getGuardGenerateBundle();
    const blockedIds = [
      'packages/yume-library/src/index.ts',
      '/repo/packages/yume-library/src/index.ts',
      'packages\\yume-library\\src\\index.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-library\\src\\index.ts',
      'packages/yume-library/src/node.ts',
      '/repo/packages/yume-library/src/node.ts',
      'packages\\yume-library\\src\\node.ts',
      'D:\\Projects\\YumeShelf-Org\\YumeShelf\\packages\\yume-library\\src\\node.ts',
      'packages/yume-library/src/categories/category-store.ts',
      'packages/yume-library/src/storage/atomic-json-store.ts',
      'packages/yume-library/src/identity-extra/index.ts',
      '/repo/packages/yume-library/src/identity-evil.ts',
      'evil-packages/yume-library/src/identity/index.ts',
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
      ).toThrow(/\[Vite Build Error\].*@yumeshelf\/library/);
    }
  });

  it('orders @yumeshelf/library subpath aliases longest-prefix-first', () => {
    const aliases = viteConfig.resolve?.alias as Record<string, string>;
    const keys = Object.keys(aliases);
    const identityIdx = keys.indexOf('@yumeshelf/library/identity');
    const nodeIdx = keys.indexOf('@yumeshelf/library/node');
    const rootIdx = keys.indexOf('@yumeshelf/library');

    expect(identityIdx).toBeGreaterThanOrEqual(0);
    expect(nodeIdx).toBeGreaterThanOrEqual(0);
    expect(rootIdx).toBeGreaterThanOrEqual(0);
    expect(identityIdx).toBeLessThan(rootIdx);
    expect(nodeIdx).toBeLessThan(rootIdx);
  });
});
