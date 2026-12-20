/// <reference types="node" />
/**
 * Internal RPG Maker MV/MZ content root candidates relative to the game root
 * (or macOS app.nw container). Kept internal so layout probing stays synchronized
 * without expanding the public @yumeshelf/engine API surface.
 */
export const RPG_MAKER_CONTENT_ROOTS = ['', 'www', 'bin', 'bin/www'] as const;

export function joinRpgMakerRoot(baseDir: string, contentRoot: string, subPath: string): string {
  const parts = [baseDir.replace(/[\\/]+$/, '')];
  if (contentRoot) parts.push(contentRoot);
  if (subPath) parts.push(subPath.replace(/^[\\/]+/, ''));
  return parts.join('/');
}
