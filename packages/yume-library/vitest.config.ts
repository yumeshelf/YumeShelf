import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/exports-smoke.test.ts'],
  },
  resolve: {
    alias: {
      '@yumeshelf/library/identity': path.resolve(__dirname, './src/identity/index.ts'),
      '@yumeshelf/library/node': path.resolve(__dirname, './src/node.ts'),
      '@yumeshelf/library': path.resolve(__dirname, './src/index.ts'),
      '@yumeshelf/engine/save-patch': path.resolve(__dirname, '../../packages/yume-engine/src/save-patch/index.ts'),
      '@yumeshelf/engine/types': path.resolve(__dirname, '../../packages/yume-engine/src/types.ts'),
      '@yumeshelf/engine': path.resolve(__dirname, '../../packages/yume-engine/src/index.ts'),
      '@yumeshelf/translator/bergamot-manifest': path.resolve(__dirname, '../../packages/yume-translator/src/bergamot/manifest-browser.ts'),
      '@yumeshelf/translator/bergamot': path.resolve(__dirname, '../../packages/yume-translator/src/bergamot/index.ts'),
      '@yumeshelf/translator/file-cache': path.resolve(__dirname, '../../packages/yume-translator/src/file-cache/index.ts'),
      '@yumeshelf/translator/types': path.resolve(__dirname, '../../packages/yume-translator/src/types.ts'),
      '@yumeshelf/translator': path.resolve(__dirname, '../../packages/yume-translator/src/index.ts'),
      '@yumeshelf/addons/capabilities': path.resolve(__dirname, '../../packages/yume-addons/src/capabilities.ts'),
      '@yumeshelf/addons': path.resolve(__dirname, '../../packages/yume-addons/src/index.ts'),
      '@yumeshelf/playtime': path.resolve(__dirname, '../../packages/yume-playtime/src/index.ts'),
      '@yumeshelf/i18n/node': path.resolve(__dirname, '../../packages/yume-i18n/src/node.ts'),
      '@yumeshelf/i18n': path.resolve(__dirname, '../../packages/yume-i18n/src/index.ts'),
    },
  },
});
