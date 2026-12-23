export interface I18nDirEntry {
  readonly name: string;
  isFile(): boolean;
}

export interface I18nWriteFileOptions {
  readonly rootDir?: string;
  readonly signal?: AbortSignal;
}

export interface II18nFileSystem {
  readdir(dirPath: string): Promise<readonly I18nDirEntry[]>;
  readFile(filePath: string): Promise<string>;
  readFileBytes(filePath: string): Promise<Uint8Array>;
  writeFileAtomic(
    filePath: string,
    data: string | Uint8Array,
    options?: I18nWriteFileOptions
  ): Promise<void>;
  exists(filePath: string): Promise<boolean>;
  mkdir(dirPath: string, options?: { readonly recursive?: boolean }): Promise<void>;
}

const WINDOWS_DRIVE_RE = /^([a-zA-Z]):(\/.*)?$/;
const UNC_PREFIX_RE = /^\/\/[^/]+\/[^/]+(\/.*)?$/;

function isWindowsStylePath(p: string): boolean {
  return WINDOWS_DRIVE_RE.test(p) || UNC_PREFIX_RE.test(p);
}

function toPosixSeparators(p: string): string {
  const normalized = p.replace(/\\/g, '/');
  const driveMatch = WINDOWS_DRIVE_RE.exec(normalized);
  if (driveMatch) {
    const drive = driveMatch[1].toUpperCase();
    const rest = driveMatch[2] ?? '/';
    const joined = `${drive}:${rest}`;
    return joined.length > 3 && joined.endsWith('/') ? joined.slice(0, -1) : joined;
  }
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function splitPathRoot(p: string): { readonly root: string; readonly rest: string } {
  const posix = p.replace(/\\/g, '/');
  const driveMatch = WINDOWS_DRIVE_RE.exec(posix);
  if (driveMatch) {
    return {
      root: `${driveMatch[1].toUpperCase()}:/`,
      rest: (driveMatch[2] ?? '/').slice(1),
    };
  }
  const uncMatch = /^(\/\/[^/]+\/[^/]+)(\/.*)?$/.exec(posix);
  if (uncMatch) {
    return {
      root: `${uncMatch[1]}/`,
      rest: (uncMatch[2] ?? '/').slice(1),
    };
  }
  return {
    root: '/',
    rest: posix.startsWith('/') ? posix.slice(1) : posix,
  };
}

function normalizeCrossPlatformPath(input: string): string {
  const { root, rest } = splitPathRoot(input);
  const stack: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (stack.length > 0) {
        stack.pop();
      }
      continue;
    }
    stack.push(segment);
  }
  return stack.length === 0 ? root : `${root}${stack.join('/')}`;
}

/**
 * Pure cross-platform dirname (zero `node:*` imports) terminating at `C:/`,
 * `//server/share/`, or `/` rather than degrading drive roots to `C:` -> `.`.
 * Internal helper exported for sibling package modules only.
 */
export function dirnameCrossPlatform(filePath: string): string {
  const posix = filePath.replace(/\\/g, '/');
  const hasRoot =
    posix.startsWith('/') || WINDOWS_DRIVE_RE.test(posix) || UNC_PREFIX_RE.test(posix);
  if (!hasRoot) {
    const trimmed = posix.length > 1 && posix.endsWith('/') ? posix.slice(0, -1) : posix;
    const lastSlash = trimmed.lastIndexOf('/');
    return lastSlash === -1 ? '.' : trimmed.slice(0, lastSlash);
  }
  const normalized = normalizeCrossPlatformPath(filePath);
  const { root, rest } = splitPathRoot(normalized);
  if (rest === '') {
    return root;
  }
  const lastSlash = rest.lastIndexOf('/');
  if (lastSlash === -1) {
    return root;
  }
  return `${root}${rest.slice(0, lastSlash)}`;
}

function isLexicallyContained(rootDir: string, targetPath: string): boolean {
  if (targetPath.split(/[\\/]/).includes('..')) {
    return false;
  }
  const normRootRaw = toPosixSeparators(rootDir);
  const normTargetRaw = toPosixSeparators(targetPath);
  if (isWindowsStylePath(normRootRaw) !== isWindowsStylePath(normTargetRaw)) {
    return false;
  }
  const normRoot = normalizeCrossPlatformPath(rootDir);
  const normTarget = normalizeCrossPlatformPath(targetPath);
  const rootParts = splitPathRoot(normRoot);
  const targetParts = splitPathRoot(normTarget);
  if (rootParts.root !== targetParts.root) {
    return false;
  }
  const isWindows = isWindowsStylePath(normRoot);
  const rootComparable = isWindows ? normRoot.toLowerCase() : normRoot;
  const targetComparable = isWindows ? normTarget.toLowerCase() : normTarget;
  if (targetComparable === rootComparable) {
    return false;
  }
  const prefix = rootComparable.endsWith('/') ? rootComparable : `${rootComparable}/`;
  return targetComparable.startsWith(prefix);
}

type InMemoryNode =
  | { readonly kind: 'file'; readonly data: Uint8Array }
  | { readonly kind: 'dir' };

function makeErrnoError(code: string, message: string): Error & { code: string } {
  const err = new Error(`${code}: ${message}`) as Error & { code: string };
  err.code = code;
  return err;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export class InMemoryI18nFileSystem implements II18nFileSystem {
  private readonly nodes = new Map<string, InMemoryNode>();

  constructor() {
    this.nodes.set('/', { kind: 'dir' });
  }

  private ensureRootFor(normalizedPath: string): void {
    const { root } = splitPathRoot(normalizedPath);
    if (!this.nodes.has(root)) {
      this.nodes.set(root, { kind: 'dir' });
    }
  }

  private mkdirRecursiveSync(normalizedDir: string): void {
    this.ensureRootFor(normalizedDir);
    const { root, rest } = splitPathRoot(normalizedDir);
    if (rest === '') {
      return;
    }
    let current = root;
    for (const segment of rest.split('/')) {
      current = current.endsWith('/') ? `${current}${segment}` : `${current}/${segment}`;
      const existing = this.nodes.get(current);
      if (existing) {
        if (existing.kind !== 'dir') {
          throw makeErrnoError('EEXIST', 'Path already exists and is not a directory.');
        }
        continue;
      }
      this.nodes.set(current, { kind: 'dir' });
    }
  }

  async readdir(dirPath: string): Promise<readonly I18nDirEntry[]> {
    const normalized = normalizeCrossPlatformPath(dirPath);
    const node = this.nodes.get(normalized);
    if (!node) {
      throw makeErrnoError('ENOENT', 'Directory does not exist.');
    }
    if (node.kind !== 'dir') {
      throw makeErrnoError('ENOTDIR', 'Path is not a directory.');
    }
    const prefix = normalized.endsWith('/') ? normalized : `${normalized}/`;
    const entries: I18nDirEntry[] = [];
    for (const [key, entryNode] of this.nodes.entries()) {
      if (key === normalized || !key.startsWith(prefix)) {
        continue;
      }
      const remainder = key.slice(prefix.length);
      if (remainder.length > 0 && !remainder.includes('/')) {
        const isFile = entryNode.kind === 'file';
        entries.push({
          name: remainder,
          isFile: () => isFile,
        });
      }
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  async readFile(filePath: string): Promise<string> {
    const bytes = await this.readFileBytes(filePath);
    return utf8Decoder.decode(bytes);
  }

  async readFileBytes(filePath: string): Promise<Uint8Array> {
    const normalized = normalizeCrossPlatformPath(filePath);
    const node = this.nodes.get(normalized);
    if (!node) {
      throw makeErrnoError('ENOENT', 'File does not exist.');
    }
    if (node.kind !== 'file') {
      throw makeErrnoError('EISDIR', 'Path is a directory.');
    }
    return new Uint8Array(node.data);
  }

  async writeFileAtomic(
    filePath: string,
    data: string | Uint8Array,
    options?: I18nWriteFileOptions
  ): Promise<void> {
    options?.signal?.throwIfAborted();
    if (options?.rootDir !== undefined && !isLexicallyContained(options.rootDir, filePath)) {
      throw new Error('Target path escapes the allowed root directory.');
    }
    const normalized = normalizeCrossPlatformPath(filePath);
    const parentDir = dirnameCrossPlatform(normalized);
    this.mkdirRecursiveSync(parentDir);

    const existing = this.nodes.get(normalized);
    if (existing && existing.kind === 'dir') {
      throw makeErrnoError('EISDIR', 'Path is a directory.');
    }

    const storedBytes =
      data instanceof Uint8Array ? new Uint8Array(data) : utf8Encoder.encode(data);
    options?.signal?.throwIfAborted();
    this.nodes.set(normalized, { kind: 'file', data: storedBytes });
  }

  async exists(filePath: string): Promise<boolean> {
    const normalized = normalizeCrossPlatformPath(filePath);
    return this.nodes.has(normalized);
  }

  async mkdir(dirPath: string, options?: { readonly recursive?: boolean }): Promise<void> {
    const normalized = normalizeCrossPlatformPath(dirPath);
    if (options?.recursive) {
      this.mkdirRecursiveSync(normalized);
      return;
    }
    this.ensureRootFor(normalized);
    const parentDir = dirnameCrossPlatform(normalized);
    const parentNode = this.nodes.get(parentDir);
    if (!parentNode || parentNode.kind !== 'dir') {
      throw makeErrnoError('ENOENT', 'Parent directory does not exist.');
    }
    if (this.nodes.has(normalized)) {
      throw makeErrnoError('EEXIST', 'Directory already exists.');
    }
    this.nodes.set(normalized, { kind: 'dir' });
  }
}
