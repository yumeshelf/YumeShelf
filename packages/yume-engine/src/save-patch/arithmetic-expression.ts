export type ArithmeticEvalResult =
  | { ok: true; value: number }
  | { ok: false; reason: 'empty' | 'divide_by_zero' | 'invalid' };

export interface ArithmeticEvalOptions {
  readonly maxInputLength?: number;
  readonly maxDepth?: number;
}

const DEFAULT_MAX_INPUT_LENGTH = 1024;
const DEFAULT_MAX_DEPTH = 64;

function normalizePositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const floored = Math.floor(value);
  return floored >= 1 ? floored : fallback;
}

/**
 * Safely evaluates simple arithmetic expressions (+, -, *, /, parentheses)
 * without using eval or Function constructors, enforcing bounded input length
 * and recursion depth.
 */
export function evaluateArithmeticExpression(
  raw: string,
  options?: ArithmeticEvalOptions
): ArithmeticEvalResult {
  const maxInputLength = normalizePositiveInt(options?.maxInputLength, DEFAULT_MAX_INPUT_LENGTH);
  const maxDepth = normalizePositiveInt(options?.maxDepth, DEFAULT_MAX_DEPTH);
  if (raw.length > maxInputLength) {
    return { ok: false, reason: 'invalid' };
  }

  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
    return { ok: false, reason: 'empty' };
  }

  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: true, value: Object.is(parsed, -0) ? 0 : parsed };
  }

  let pos = 0;
  let divZero = false;

  const skipWs = () => {
    while (pos < trimmed.length && /\s/.test(trimmed[pos])) {
      pos += 1;
    }
  };

  const parseExpr = (depth: number): number | null => {
    let left = parseTerm(depth);
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = trimmed[pos];
      if (ch !== '+' && ch !== '-') break;
      pos += 1;
      const right = parseTerm(depth);
      if (right === null) return null;
      left = ch === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (depth: number): number | null => {
    let left = parseFactor(depth);
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = trimmed[pos];
      if (ch !== '*' && ch !== '/') break;
      pos += 1;
      const right = parseFactor(depth);
      if (right === null) return null;
      if (ch === '/') {
        if (right === 0) {
          divZero = true;
          return null;
        }
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  };

  const parseFactor = (depth: number): number | null => {
    skipWs();
    const ch = trimmed[pos];
    if (ch === '+' || ch === '-') {
      if (depth + 1 > maxDepth) return null;
      pos += 1;
      const inner = parseFactor(depth + 1);
      if (inner === null) return null;
      return ch === '-' ? -inner : inner;
    }
    if (ch === '(') {
      if (depth + 1 > maxDepth) return null;
      pos += 1;
      const inner = parseExpr(depth + 1);
      if (inner === null) return null;
      skipWs();
      if (trimmed[pos] !== ')') return null;
      pos += 1;
      return inner;
    }
    const rest = trimmed.slice(pos);
    const numMatch = rest.match(/^(?:\d+\.?\d*|\.\d+)/);
    if (!numMatch) return null;
    pos += numMatch[0].length;
    const num = Number(numMatch[0]);
    return Number.isFinite(num) ? num : null;
  };

  const result = parseExpr(0);
  skipWs();
  if (divZero) {
    return { ok: false, reason: 'divide_by_zero' };
  }
  if (result === null || pos !== trimmed.length || !Number.isFinite(result)) {
    return { ok: false, reason: 'invalid' };
  }

  const cleaned = Number.isInteger(result) ? result : Number(result.toPrecision(12));
  return { ok: true, value: Object.is(cleaned, -0) ? 0 : cleaned };
}
