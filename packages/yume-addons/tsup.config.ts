import { defineConfig } from 'tsup';

export default [
  defineConfig({
    entry: {
      index: 'src/index.ts',
      capabilities: 'src/capabilities.ts',
    },
    format: ['esm', 'cjs'],
    dts: false,
    clean: false,
    sourcemap: true,
    treeshake: true,
    splitting: false,
  }),
  defineConfig({
    entry: {
      'manifest-validator': 'src/manifest-validator-entry.ts',
    },
    format: ['esm'],
    outExtension: () => ({ js: '.mjs' }),
    platform: 'node',
    removeNodeProtocol: false,
    dts: false,
    clean: false,
    sourcemap: false,
    treeshake: true,
    splitting: false,
    banner: {
      js: '// AUTO-GENERATED from @yumeshelf/addons. DO NOT EDIT BY HAND.',
    },
  }),
];
