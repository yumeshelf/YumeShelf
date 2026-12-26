/** Recursively freezes plain objects/arrays. Assumes inputs are not shallow-frozen wrappers over mutable subtrees. */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): Readonly<T> {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value) || seen.has(value)) {
    return value as Readonly<T>;
  }
  seen.add(value);
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item, seen);
    }
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key], seen);
    }
  }
  return value as Readonly<T>;
}
