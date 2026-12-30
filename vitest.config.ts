/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    testTimeout: 10000,
    hookTimeout: 10000,
    projects: [
      {
        extends: true,
        test: {
          name: 'renderer',
          include: ['src/renderer/**/*.{test,spec}.{ts,tsx}', 'src/*.{test,spec}.{ts,tsx}'],
          exclude: ['src/main.{test,spec}.{ts,tsx}', 'src/preload.{test,spec}.{ts,tsx}'],
          environment: 'happy-dom',
          setupFiles: [path.resolve(__dirname, 'vitest.setup.renderer.ts')],
          globals: true,
        },
      },
      {
        extends: true,
        test: {
          name: 'main',
          include: [
            'src/main/**/*.{test,spec}.{ts,tsx}',
            'src/shared/**/*.{test,spec}.{ts,tsx}',
            'src/installer-shell/**/*.{test,spec}.{ts,tsx}',
            'src/main.{test,spec}.{ts,tsx}',
            'src/preload.{test,spec}.{ts,tsx}',
          ],
          environment: 'node',
          setupFiles: [path.resolve(__dirname, 'vitest.setup.node.ts')],
          globals: true,
        },
      },
    ],
  },
  resolve: {
    alias: {
      '@yumeshelf/engine/save-patch': path.resolve(__dirname, 'packages/yume-engine/src/save-patch/index.ts'),
      '@yumeshelf/engine/types': path.resolve(__dirname, 'packages/yume-engine/src/types.ts'),
      '@yumeshelf/engine': path.resolve(__dirname, 'packages/yume-engine/src/index.ts'),
      '@yumeshelf/translator/bergamot-manifest': path.resolve(__dirname, 'packages/yume-translator/src/bergamot/manifest-browser.ts'),
      '@yumeshelf/translator/bergamot': path.resolve(__dirname, 'packages/yume-translator/src/bergamot/index.ts'),
      '@yumeshelf/translator/file-cache': path.resolve(__dirname, 'packages/yume-translator/src/file-cache/index.ts'),
      '@yumeshelf/translator/types': path.resolve(__dirname, 'packages/yume-translator/src/types.ts'),
      '@yumeshelf/translator': path.resolve(__dirname, 'packages/yume-translator/src/index.ts'),
      '@yumeshelf/addons/capabilities': path.resolve(__dirname, 'packages/yume-addons/src/capabilities.ts'),
      '@yumeshelf/addons': path.resolve(__dirname, 'packages/yume-addons/src/index.ts'),
      '@yumeshelf/playtime': path.resolve(__dirname, 'packages/yume-playtime/src/index.ts'),
      '@yumeshelf/i18n/node': path.resolve(__dirname, 'packages/yume-i18n/src/node.ts'),
      '@yumeshelf/i18n': path.resolve(__dirname, 'packages/yume-i18n/src/index.ts'),
      '@yumeshelf/library/identity': path.resolve(__dirname, 'packages/yume-library/src/identity/index.ts'),
      '@yumeshelf/library/node': path.resolve(__dirname, 'packages/yume-library/src/node.ts'),
      '@yumeshelf/library': path.resolve(__dirname, 'packages/yume-library/src/index.ts'),
    },
  },
});
