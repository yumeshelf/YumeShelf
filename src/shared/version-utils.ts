export type VersionValue = string | number | null | undefined;

const DIGITS_ONLY = /^\d+$/;

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  let rest = raw.trim().replace(/^v/i, '');
  const plusIdx = rest.indexOf('+');
  if (plusIdx !== -1) {
    rest = rest.slice(0, plusIdx);
  }

  let prerelease: string[] = [];
  const dashIdx = rest.indexOf('-');
  if (dashIdx !== -1) {
    const preRaw = rest.slice(dashIdx + 1);
    if (!preRaw) {
      return null;
    }
    prerelease = preRaw.split('.');
    if (prerelease.some((id) => id.length === 0)) {
      return null;
    }
    rest = rest.slice(0, dashIdx);
  }

  const parts = rest.split('.');
  if (parts.length < 2 || parts.length > 3) {
    return null;
  }
  for (const part of parts) {
    if (!DIGITS_ONLY.test(part)) {
      return null;
    }
  }

  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  const patch = parts.length === 3 ? Number(parts[2]) : 0;
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  return { major, minor, patch, prerelease };
}

export function compareSemver(a: string, b: string): number {
  const parsedA = parseSemver(a);
  const parsedB = parseSemver(b);
  if (!parsedA || !parsedB) {
    return a.localeCompare(b);
  }

  if (parsedA.major !== parsedB.major) {
    return parsedA.major < parsedB.major ? -1 : 1;
  }
  if (parsedA.minor !== parsedB.minor) {
    return parsedA.minor < parsedB.minor ? -1 : 1;
  }
  if (parsedA.patch !== parsedB.patch) {
    return parsedA.patch < parsedB.patch ? -1 : 1;
  }

  const aHasPre = parsedA.prerelease.length > 0;
  const bHasPre = parsedB.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (aHasPre && !bHasPre) return -1;
  if (!aHasPre && bHasPre) return 1;

  const len = Math.min(parsedA.prerelease.length, parsedB.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ai = parsedA.prerelease[i];
    const bi = parsedB.prerelease[i];
    if (ai === bi) continue;

    const aIsNum = DIGITS_ONLY.test(ai);
    const bIsNum = DIGITS_ONLY.test(bi);
    if (aIsNum && bIsNum) {
      const na = Number(ai);
      const nb = Number(bi);
      if (na !== nb) {
        return na < nb ? -1 : 1;
      }
      continue;
    }
    if (aIsNum && !bIsNum) return -1;
    if (!aIsNum && bIsNum) return 1;
    return ai < bi ? -1 : 1;
  }

  if (parsedA.prerelease.length !== parsedB.prerelease.length) {
    return parsedA.prerelease.length < parsedB.prerelease.length ? -1 : 1;
  }
  return 0;
}

export function compareNumericVersions(left: VersionValue, right: VersionValue): number {
    const toParts = (value: VersionValue): number[] => String(value || '0')
        .split('.')
        .map(part => Number.parseInt(part, 10))
        .map(part => Number.isFinite(part) ? part : 0);

    const a = toParts(left);
    const b = toParts(right);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i += 1) {
        const delta = (a[i] || 0) - (b[i] || 0);
        if (delta !== 0) return delta;
    }
    return 0;
}
