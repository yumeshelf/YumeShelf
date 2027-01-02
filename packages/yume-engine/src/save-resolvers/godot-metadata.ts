/**
 * Pure Godot Project Metadata Reader (`project.godot` and unencrypted `GDPC` v1-v4 packs).
 *
 * Uses `FileSystemProvider` / `IFileHandle` + `Buffer` exclusively (zero direct or
 * transitive Node `fs` or `path` imports).
 *
 * Known Limitations:
 * - Encrypted PCK directories (`PACK_DIR_ENCRYPTED`, `1 << 0`) are intentionally skipped
 *   (fail closed to `null`); no key extraction or decryption is performed.
 * - Sparse bundle packs (`PACK_SPARSE_BUNDLE`, `1 << 2`) and unknown `formatVersion >= 2`
 *   pack flags are unsupported and fail closed to `null`.
 * - Runtime GDScript redirection of `user://` or custom `OS.get_user_data_dir()` overrides
 *   cannot be inferred statically.
 */

import type { FileSystemProvider, IFileHandle } from '../types.js';
import { isStrictlyContained, joinPaths, normalizePath } from './path-utils.js';

export interface GodotProjectMetadata {
  readonly useCustomUserDir: boolean;
  readonly customUserDirName?: string;
  readonly projectName?: string;
  readonly source: 'project.godot' | 'pck';
}

export const MAX_GODOT_CONFIG_BYTES = 2 * 1024 * 1024;
export const MAX_PCK_FILE_COUNT = 200_000;
export const MAX_PCK_PATH_BYTES = 4096;
export const MAX_PCK_DIR_BYTES = 16 * 1024 * 1024;
export const PCK_DIR_CHUNK_BYTES = 64 * 1024;

const GDPC_MAGIC = 0x43504447; // 'GDPC' LE
const ECFG_MAGIC = 0x47464345; // 'ECFG' LE
const PACK_REL_FILEBASE = 1 << 1;
const MIN_EMBEDDED_FILE_SIZE = 28n; // 16-byte min header + 12-byte trailer
const MIN_PCK_SIZE = 16n;
const TRAILER_SIZE = 12n;

function isCaseSensitivePath(p: string): boolean {
  const norm = normalizePath(p);
  return !/^[a-zA-Z]:\//.test(norm) && !norm.startsWith('//');
}

function parseIniString(raw: string): string | null {
  if (raw.length < 2 || raw[0] !== '"' || raw[raw.length - 1] !== '"') {
    return null;
  }
  const inner = raw.slice(1, -1);
  let invalid = false;
  const unescaped = inner.replace(
    /\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|["\\nrtbf])|\\(.?)|(")/g,
    (
      _match,
      validEsc: string | undefined,
      badEsc: string | undefined,
      bareQuote: string | undefined
    ) => {
      if (badEsc !== undefined || bareQuote !== undefined || validEsc === undefined) {
        invalid = true;
        return '';
      }
      switch (validEsc) {
        case '"':
          return '"';
        case '\\':
          return '\\';
        case 'n':
          return '\n';
        case 'r':
          return '\r';
        case 't':
          return '\t';
        case 'b':
          return '\b';
        case 'f':
          return '\f';
        default: {
          if (validEsc[0] === 'u') {
            return String.fromCharCode(Number.parseInt(validEsc.slice(1), 16));
          }
          const codePoint = Number.parseInt(validEsc.slice(1), 16);
          if (codePoint > 0x10ffff) {
            invalid = true;
            return '';
          }
          return String.fromCodePoint(codePoint);
        }
      }
    }
  );
  return invalid ? null : unescaped;
}

/**
 * Parses plain `project.godot` INI text strictly within `[application]`.
 */
export function parseProjectGodotText(
  text: string,
  maxBytes: number = MAX_GODOT_CONFIG_BYTES
): GodotProjectMetadata | null {
  if (typeof text !== 'string') return null;
  if (text.length > maxBytes || Buffer.byteLength(text, 'utf8') > maxBytes) {
    return null;
  }

  const content = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = content.split(/\r?\n/);

  let inApplicationSection = false;
  let useCustomUserDir = false;
  let customUserDirName: string | undefined;
  let projectName: string | undefined;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) {
      continue;
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      inApplicationSection = trimmed === '[application]';
      continue;
    }
    if (!inApplicationSection) continue;

    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = trimmed.slice(0, eqIdx).trim();
    const rawValue = trimmed.slice(eqIdx + 1).trim();

    switch (key) {
      case 'config/use_custom_user_dir':
        if (rawValue === 'true') {
          useCustomUserDir = true;
        } else if (rawValue === 'false') {
          useCustomUserDir = false;
        }
        break;
      case 'config/custom_user_dir_name': {
        const parsed = parseIniString(rawValue);
        customUserDirName = parsed !== null ? parsed : undefined;
        break;
      }
      case 'config/name': {
        const parsed = parseIniString(rawValue);
        projectName = parsed !== null ? parsed : undefined;
        break;
      }
      default:
        break;
    }
  }

  return {
    useCustomUserDir,
    ...(customUserDirName !== undefined ? { customUserDirName } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    source: 'project.godot',
  };
}

/**
 * Parses Godot binary `project.binary` (`ECFG`) using O(1) Variant frame skipping.
 */
export function parseGodotProjectBinary(
  buffer: Buffer,
  maxBytes: number = MAX_GODOT_CONFIG_BYTES
): GodotProjectMetadata | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || buffer.length > maxBytes) {
    return null;
  }

  const magic = buffer.readUInt32LE(0);
  if (magic !== ECFG_MAGIC) return null;

  const count = buffer.readUInt32LE(4);
  if (count > MAX_PCK_FILE_COUNT) return null;

  let offset = 8;
  let useCustomUserDir = false;
  let customUserDirName: string | undefined;
  let projectName: string | undefined;

  for (let i = 0; i < count; i++) {
    if (offset + 4 > buffer.length) return null;
    const keyLen = buffer.readUInt32LE(offset);
    offset += 4;
    if (keyLen > buffer.length - offset) return null;
    const keyEnd = offset + keyLen;
    const key = buffer.toString('utf8', offset, keyEnd);
    offset = keyEnd;

    if (offset + 4 > buffer.length) return null;
    const valLen = buffer.readUInt32LE(offset);
    offset += 4;
    if (valLen < 4 || valLen > buffer.length - offset) return null;
    const valStart = offset;

    const header = buffer.readUInt32LE(valStart);
    const variantType = header & 0xff;

    switch (key) {
      case 'application/config/use_custom_user_dir':
        if (variantType === 1) {
          if (valLen < 8) return null;
          useCustomUserDir = buffer.readUInt32LE(valStart + 4) !== 0;
        }
        break;
      case 'application/config/custom_user_dir_name':
        if (variantType === 4) {
          if (valLen < 8) return null;
          const strLen = buffer.readUInt32LE(valStart + 4);
          if (strLen > valLen - 8) return null;
          const pad = (4 - (strLen % 4)) % 4;
          if (pad > valLen - 8 - strLen) return null;
          customUserDirName = buffer.toString('utf8', valStart + 8, valStart + 8 + strLen);
        }
        break;
      case 'application/config/name':
        if (variantType === 4) {
          if (valLen < 8) return null;
          const strLen = buffer.readUInt32LE(valStart + 4);
          if (strLen > valLen - 8) return null;
          const pad = (4 - (strLen % 4)) % 4;
          if (pad > valLen - 8 - strLen) return null;
          projectName = buffer.toString('utf8', valStart + 8, valStart + 8 + strLen);
        }
        break;
      default:
        break;
    }

    offset = valStart + valLen;
  }

  return {
    useCustomUserDir,
    ...(customUserDirName !== undefined ? { customUserDirName } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    source: 'pck',
  };
}

async function verifyContainedCandidate(
  candidate: string,
  baseDir: string,
  fs: FileSystemProvider
): Promise<boolean> {
  if (!isStrictlyContained(candidate, baseDir, [], isCaseSensitivePath(baseDir))) {
    return false;
  }
  if (fs.realpath) {
    try {
      const realBase = await fs.realpath(baseDir);
      const realCandidate = await fs.realpath(candidate);
      if (!isStrictlyContained(realCandidate, realBase, [], isCaseSensitivePath(realBase))) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

async function readBounded(
  handle: IFileHandle,
  offset: number,
  length: number,
  containerStart: bigint,
  containerEnd: bigint
): Promise<Buffer | null> {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || length < 0) {
    return null;
  }
  const offBig = BigInt(offset);
  const lenBig = BigInt(length);
  if (offBig < containerStart || offBig + lenBig > containerEnd) {
    return null;
  }
  const buf = await handle.read(offset, length);
  if (buf.length !== length) {
    return null;
  }
  return buf;
}

async function readMetadataFromPckHandle(
  handle: IFileHandle,
  containerStart: bigint,
  containerEnd: bigint
): Promise<GodotProjectMetadata | null> {
  const pckSizeBig = containerEnd - containerStart;
  if (pckSizeBig < MIN_PCK_SIZE) return null;

  const magicBuf = await readBounded(handle, Number(containerStart), 4, containerStart, containerEnd);
  if (!magicBuf || magicBuf.readUInt32LE(0) !== GDPC_MAGIC) return null;

  const verBuf = await readBounded(handle, Number(containerStart + 4n), 4, containerStart, containerEnd);
  if (!verBuf) return null;
  const formatVersion = verBuf.readUInt32LE(0);

  let packFlags = 0;
  let fileBase = 0n;
  let dirStart = 0n;
  let fileCount = 0;
  let headerSize = 0n;

  if (formatVersion === 1) {
    headerSize = 88n;
    if (pckSizeBig < headerSize) return null;
    const countBuf = await readBounded(handle, Number(containerStart + 84n), 4, containerStart, containerEnd);
    if (!countBuf) return null;
    fileCount = countBuf.readUInt32LE(0);
    dirStart = containerStart + headerSize;
  } else if (formatVersion === 2) {
    headerSize = 100n;
    if (pckSizeBig < headerSize) return null;
    const hdrBuf = await readBounded(handle, Number(containerStart + 20n), 12, containerStart, containerEnd);
    if (!hdrBuf) return null;
    packFlags = hdrBuf.readUInt32LE(0);
    fileBase = hdrBuf.readBigUInt64LE(4);
    if ((packFlags & ~PACK_REL_FILEBASE) !== 0) return null;
    const countBuf = await readBounded(handle, Number(containerStart + 96n), 4, containerStart, containerEnd);
    if (!countBuf) return null;
    fileCount = countBuf.readUInt32LE(0);
    dirStart = containerStart + headerSize;
  } else if (formatVersion === 3 || formatVersion === 4) {
    headerSize = 104n;
    if (pckSizeBig < headerSize) return null;
    const hdrBuf = await readBounded(handle, Number(containerStart + 20n), 20, containerStart, containerEnd);
    if (!hdrBuf) return null;
    packFlags = hdrBuf.readUInt32LE(0);
    fileBase = hdrBuf.readBigUInt64LE(4);
    const dirOff = hdrBuf.readBigUInt64LE(12);
    if ((packFlags & ~PACK_REL_FILEBASE) !== 0) return null;
    if (dirOff < headerSize || dirOff > pckSizeBig || dirOff + 4n > pckSizeBig) {
      return null;
    }
    const countBuf = await readBounded(handle, Number(containerStart + dirOff), 4, containerStart, containerEnd);
    if (!countBuf) return null;
    fileCount = countBuf.readUInt32LE(0);
    dirStart = containerStart + dirOff + 4n;
  } else {
    return null;
  }

  if (fileCount > MAX_PCK_FILE_COUNT || dirStart > containerEnd) {
    return null;
  }

  const dataBaseOffset =
    formatVersion >= 3 || (formatVersion >= 2 && (packFlags & PACK_REL_FILEBASE) !== 0)
      ? containerStart + fileBase
      : fileBase;

  let buf: Buffer = Buffer.alloc(0);
  let cursor = 0;
  let nextReadOffset = dirStart;
  let totalDirBytesRead = 0;
  let totalDirBytesConsumed = 0;

  const ensureBytes = async (needed: number): Promise<boolean> => {
    if (needed < 0) return false;
    while (buf.length - cursor < needed) {
      if (cursor > 0) {
        buf = buf.subarray(cursor);
        cursor = 0;
      }
      const buffered = buf.length;
      const missing = needed - buffered;
      const remainingBudget = MAX_PCK_DIR_BYTES - totalDirBytesRead;
      if (missing > remainingBudget) return false;
      const remainingToFetch = containerEnd - nextReadOffset;
      if (remainingToFetch <= 0n) return false;
      const maxFetch =
        remainingToFetch < BigInt(remainingBudget)
          ? Number(remainingToFetch)
          : remainingBudget;
      const toRead = Math.min(maxFetch, Math.max(PCK_DIR_CHUNK_BYTES, missing));
      if (toRead <= 0) return false;
      const chunk = await readBounded(handle, Number(nextReadOffset), toRead, containerStart, containerEnd);
      if (!chunk || chunk.length === 0) return false;
      buf = buffered === 0 ? chunk : Buffer.concat([buf, chunk]);
      nextReadOffset += BigInt(chunk.length);
      totalDirBytesRead += chunk.length;
    }
    return true;
  };

  const entryMetaLen = formatVersion === 1 ? 32 : 36;

  for (let i = 0; i < fileCount; i++) {
    if (!(await ensureBytes(4))) return null;
    const pathLen = buf.readUInt32LE(cursor);
    cursor += 4;
    totalDirBytesConsumed += 4;
    if (pathLen === 0 || pathLen > MAX_PCK_PATH_BYTES || totalDirBytesConsumed > MAX_PCK_DIR_BYTES) {
      return null;
    }

    if (!(await ensureBytes(pathLen))) return null;
    const rawPath = buf.toString('utf8', cursor, cursor + pathLen);
    cursor += pathLen;
    totalDirBytesConsumed += pathLen;
    if (totalDirBytesConsumed > MAX_PCK_DIR_BYTES) return null;

    if (!(await ensureBytes(entryMetaLen))) return null;
    const fileOffset = buf.readBigUInt64LE(cursor);
    const entrySize = buf.readBigUInt64LE(cursor + 8);
    cursor += entryMetaLen;
    totalDirBytesConsumed += entryMetaLen;
    if (totalDirBytesConsumed > MAX_PCK_DIR_BYTES) return null;

    const normalizedEntryPath = rawPath.replace(/\0+$/, '').replace(/^res:\/\//, '');
    if (normalizedEntryPath === 'project.binary' || normalizedEntryPath === 'project.godot') {
      if (entrySize <= 0n || entrySize > BigInt(MAX_GODOT_CONFIG_BYTES)) {
        return null;
      }
      const absOffset = dataBaseOffset + fileOffset;
      if (absOffset < containerStart || absOffset + entrySize > containerEnd) {
        return null;
      }
      const entryLen = Number(entrySize);
      const entryBuf = await readBounded(handle, Number(absOffset), entryLen, containerStart, containerEnd);
      if (!entryBuf) return null;

      if (normalizedEntryPath === 'project.godot') {
        const parsed = parseProjectGodotText(entryBuf.toString('utf8'), MAX_GODOT_CONFIG_BYTES);
        return parsed ? { ...parsed, source: 'pck' } : null;
      }
      return parseGodotProjectBinary(entryBuf, MAX_GODOT_CONFIG_BYTES);
    }
  }

  return null;
}

function getExeBaseStem(exePath: string): string {
  const norm = normalizePath(exePath);
  const slashIdx = norm.lastIndexOf('/');
  const base = slashIdx >= 0 ? norm.slice(slashIdx + 1) : norm;
  return base.replace(/\.(exe|x86_64|x86|appimage|sh|bin)$/i, '');
}

/**
 * Reads Godot project metadata from plain `project.godot`, standalone `.pck` files,
 * or an embedded `GDPC` tail in `exePath`.
 */
export async function readGodotProjectMetadata(
  exePath: string,
  exeDir: string,
  fs: FileSystemProvider
): Promise<GodotProjectMetadata | null> {
  if (!exeDir) return null;

  const probeDirs = [exeDir];
  if (normalizePath(exeDir).toLowerCase().endsWith('.app')) {
    probeDirs.push(joinPaths(exeDir, 'Contents', 'Resources'));
  }

  // 1. Plain project.godot
  for (const probeDir of probeDirs) {
    const projectGodotPath = joinPaths(probeDir, 'project.godot');
    let handle: IFileHandle | null = null;
    try {
      if (!(await verifyContainedCandidate(projectGodotPath, probeDir, fs))) {
        continue;
      }
      const stat = await fs.stat(projectGodotPath);
      if (
        !stat.isFile() ||
        !Number.isSafeInteger(stat.size) ||
        stat.size <= 0 ||
        stat.size > MAX_GODOT_CONFIG_BYTES
      ) {
        continue;
      }
      const length = Math.min(stat.size, MAX_GODOT_CONFIG_BYTES);
      handle = await fs.open(projectGodotPath);
      const buf = await handle.read(0, length);
      if (buf.length !== length) continue;
      const parsed = parseProjectGodotText(buf.toString('utf8'), MAX_GODOT_CONFIG_BYTES);
      if (parsed) return parsed;
    } catch {
      continue;
    } finally {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // ignore close errors
        }
      }
    }
  }

  // 2. Standalone .pck files (preferring <exeStem>.pck)
  const preferredPck = exePath ? `${getExeBaseStem(exePath)}.pck`.toLowerCase() : '';
  for (const probeDir of probeDirs) {
    let pckEntries: string[] = [];
    try {
      const entries = await fs.readdir(probeDir);
      pckEntries = entries
        .filter((e) => e.toLowerCase().endsWith('.pck'))
        .sort((a, b) => {
          const aPref = preferredPck !== '' && a.toLowerCase() === preferredPck;
          const bPref = preferredPck !== '' && b.toLowerCase() === preferredPck;
          if (aPref !== bPref) return aPref ? -1 : 1;
          return a.localeCompare(b);
        });
    } catch {
      continue;
    }

    for (const entry of pckEntries) {
      const pckPath = joinPaths(probeDir, entry);
      let handle: IFileHandle | null = null;
      try {
        if (!(await verifyContainedCandidate(pckPath, probeDir, fs))) {
          continue;
        }
        const stat = await fs.stat(pckPath);
        if (
          !stat.isFile() ||
          !Number.isSafeInteger(stat.size) ||
          BigInt(stat.size) < MIN_PCK_SIZE ||
          BigInt(stat.size) > BigInt(Number.MAX_SAFE_INTEGER)
        ) {
          continue;
        }
        handle = await fs.open(pckPath);
        const parsed = await readMetadataFromPckHandle(handle, 0n, BigInt(stat.size));
        if (parsed) return parsed;
      } catch {
        continue;
      } finally {
        if (handle) {
          try {
            await handle.close();
          } catch {
            // ignore close errors
          }
        }
      }
    }
  }

  // 3. Embedded GDPC tail in exePath
  if (exePath) {
    let handle: IFileHandle | null = null;
    try {
      if (fs.realpath) {
        await fs.realpath(exePath);
      }
      const stat = await fs.stat(exePath);
      const fileSizeBig = BigInt(stat.size);
      if (
        !stat.isFile() ||
        !Number.isSafeInteger(stat.size) ||
        fileSizeBig < MIN_EMBEDDED_FILE_SIZE ||
        fileSizeBig > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        return null;
      }
      const containerEnd = fileSizeBig - TRAILER_SIZE;
      handle = await fs.open(exePath);
      const trailer = await handle.read(Number(containerEnd), 12);
      if (trailer.length !== 12 || trailer.readUInt32LE(8) !== GDPC_MAGIC) {
        return null;
      }
      const pckSizeBig = trailer.readBigUInt64LE(0);
      if (pckSizeBig < MIN_PCK_SIZE || pckSizeBig > containerEnd) {
        return null;
      }
      const containerStart = containerEnd - pckSizeBig;
      return await readMetadataFromPckHandle(handle, containerStart, containerEnd);
    } catch {
      return null;
    } finally {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // ignore close errors
        }
      }
    }
  }

  return null;
}
