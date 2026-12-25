import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    types: 'src/types.ts',
    retry: 'src/retry.ts',
    'bergamot-manifest': 'src/bergamot/manifest-browser.ts',
    bergamot: 'src/bergamot/index.ts',
    'file-cache': 'src/file-cache/index.ts',
  },
  format: ['esm', 'cjs'],
  dts: false,
  clean: true,
  sourcemap: true,
  treeshake: true,
  splitting: false,
});
