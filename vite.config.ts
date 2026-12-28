import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
    root: 'src',
    base: './',
    plugins: [
        react(),
        {
            name: 'dev-csp-react-refresh',
            apply: 'serve',
            transformIndexHtml(html) {
                return html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
            }
        },
        {
            name: 'ban-engine-runtime-in-renderer',
            generateBundle(_options, bundle) {
                for (const fileName in bundle) {
                    const chunk = bundle[fileName];
                    if (chunk.type === 'chunk') {
                        const moduleIds = Object.keys(chunk.modules);
                        const offendingModules = moduleIds.filter((m) => {
                            const normalized = m.replace(/\\/g, '/');
                            if (
                                normalized.endsWith('/packages/yume-addons/src/capabilities.ts') ||
                                normalized.includes('/packages/yume-engine/src/save-patch/') ||
                                normalized.startsWith('packages/yume-engine/src/save-patch/') ||
                                normalized === 'packages/yume-engine/src/save-codecs/update-key.ts' ||
                                normalized.endsWith('/packages/yume-engine/src/save-codecs/update-key.ts') ||
                                normalized === 'packages/yume-engine/src/save-codecs/sanitize.ts' ||
                                normalized.endsWith('/packages/yume-engine/src/save-codecs/sanitize.ts') ||
                                normalized === 'packages/yume-translator/src/bergamot/manifest-browser.ts' ||
                                normalized.endsWith('/packages/yume-translator/src/bergamot/manifest-browser.ts') ||
                                normalized === 'packages/yume-translator/src/bergamot/model-manifest.ts' ||
                                normalized.endsWith('/packages/yume-translator/src/bergamot/model-manifest.ts') ||
                                normalized.startsWith('packages/yume-library/src/identity/') ||
                                normalized.includes('/packages/yume-library/src/identity/')
                            ) {
                                return false;
                            }
                            return (
                                m.includes('__vite-browser-external') ||
                                m.includes('browser-external') ||
                                normalized.includes('packages/yume-engine/src/') ||
                                normalized.includes('packages/yume-translator/src/') ||
                                normalized.includes('packages/yume-addons/src/') ||
                                normalized.includes('packages/yume-playtime/src/') ||
                                normalized.includes('packages/yume-library/src/') ||
                                normalized === 'packages/yume-i18n/src/node.ts' ||
                                normalized.endsWith('/packages/yume-i18n/src/node.ts')
                            );
                        });
                        if (offendingModules.length > 0) {
                            throw new Error(
                                `[Vite Build Error] Renderer bundle "${fileName}" illegally contains runtime engine/translator/addons/playtime/@yumeshelf/library/@yumeshelf/library/node/@yumeshelf/i18n/node modules or browser-external shims: ${offendingModules.join(', ')}! All imports from @yumeshelf/engine, @yumeshelf/translator, @yumeshelf/addons, @yumeshelf/playtime, or their /types subpaths in src/renderer/ must strictly use type-only syntax ('import type { ... }'), and @yumeshelf/library (except @yumeshelf/library/identity) and @yumeshelf/i18n/node are prohibited in renderer bundles.`
                            );
                        }
                    }
                }
            }
        }
    ],
    resolve: {
        alias: {
            '@yumeshelf/engine/save-patch': resolve(__dirname, 'packages/yume-engine/src/save-patch/index.ts'),
            '@yumeshelf/engine/types': resolve(__dirname, 'packages/yume-engine/src/types.ts'),
            '@yumeshelf/engine': resolve(__dirname, 'packages/yume-engine/src/index.ts'),
            '@yumeshelf/translator/bergamot-manifest': resolve(__dirname, 'packages/yume-translator/src/bergamot/manifest-browser.ts'),
            '@yumeshelf/translator/bergamot': resolve(__dirname, 'packages/yume-translator/src/bergamot/index.ts'),
            '@yumeshelf/translator/file-cache': resolve(__dirname, 'packages/yume-translator/src/file-cache/index.ts'),
            '@yumeshelf/translator/types': resolve(__dirname, 'packages/yume-translator/src/types.ts'),
            '@yumeshelf/translator': resolve(__dirname, 'packages/yume-translator/src/index.ts'),
            '@yumeshelf/addons/capabilities': resolve(__dirname, 'packages/yume-addons/src/capabilities.ts'),
            '@yumeshelf/addons': resolve(__dirname, 'packages/yume-addons/src/index.ts'),
            '@yumeshelf/playtime': resolve(__dirname, 'packages/yume-playtime/src/index.ts'),
            '@yumeshelf/i18n/node': resolve(__dirname, 'packages/yume-i18n/src/node.ts'),
            '@yumeshelf/i18n': resolve(__dirname, 'packages/yume-i18n/src/index.ts'),
            '@yumeshelf/library/identity': resolve(__dirname, 'packages/yume-library/src/identity/index.ts'),
            '@yumeshelf/library/node': resolve(__dirname, 'packages/yume-library/src/node.ts'),
            '@yumeshelf/library': resolve(__dirname, 'packages/yume-library/src/index.ts')
        }
    },
    build: {
        outDir: '../dist/renderer',
        emptyOutDir: true,
        target: 'esnext',
        assetsInlineLimit: (filePath: string) =>
            filePath.split('?', 1)[0].toLowerCase().endsWith('.mp3') ? false : undefined,
        rollupOptions: {
            input: {
                main: resolve(__dirname, 'src/index.html'),
                saveEditor: resolve(__dirname, 'src/save-editor.html')
            }
        }
    },
    server: {
        port: 5173,
        strictPort: true
    }
});
