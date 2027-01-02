import { normalizeForSearch, normalizeUnicodeExact } from './path-utils.js';

const APP_DATA_DENYLIST: ReadonlySet<string> = new Set([
  'microsoft', 'microsoftedge', 'adobe', 'google', 'googlechrome', 'chromecanary',
  'chrome', 'chromium', 'mozilla', 'mozillafirefox', 'firefox',
  'discord', 'discordcanary', 'discordptb', 'code', 'vscode', 'visualstudiocode',
  'obsidian', 'spotify', 'steam', 'epic', 'godot', 'unity', 'electron',
  'brave', 'bravebrowser', 'opera', 'operagx', 'nvidia', 'valve', 'macromedia',
  'yumeshelf', 'yumeshelfdesktop', 'windows', 'apple', 'npm', 'pnpm', 'yarn',
  'edge', 'safari', 'slack', 'telegram', 'signal', 'thunderbird', 'outlook',
  '1password', 'bitwarden', 'keepass', 'gnupg', 'ssh', 'aws', 'azure',
  'gcloud', 'docker', 'kubernetes', 'jetbrains', 'notion',
]);

const DENIED_BRAND_PREFIXES = [
  'yumeshelf',
  'googlechrome',
  'bravebrowser',
  'visualstudiocode',
  'vscode',
  'chromium',
] as const;

export function isDeniedAppDataName(name: string): boolean {
  const asciiNorm = normalizeForSearch(name);
  const unicodeNorm = normalizeUnicodeExact(name);
  if (!asciiNorm && !unicodeNorm) return false;
  if (asciiNorm && APP_DATA_DENYLIST.has(asciiNorm)) return true;
  if (unicodeNorm && APP_DATA_DENYLIST.has(unicodeNorm)) return true;
  if (asciiNorm && DENIED_BRAND_PREFIXES.some((prefix) => asciiNorm.startsWith(prefix))) {
    return true;
  }
  return false;
}
