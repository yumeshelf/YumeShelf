const MAX_VERSION_LENGTH = 64;
const MAX_VERSION_PARTS = 16;

function parseVersionParts(value: string | null | undefined): number[] {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_VERSION_LENGTH) {
    return [0];
  }
  const parts = value.split('.');
  if (parts.length > MAX_VERSION_PARTS) {
    return [0];
  }
  return parts.map((part) => {
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
}

export function compareVersions(
  left: string | null | undefined,
  right: string | null | undefined
): number {
  const a = parseVersionParts(left);
  const b = parseVersionParts(right);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta !== 0) {
      return delta;
    }
  }
  return 0;
}
