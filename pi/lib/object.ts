/**
 * Returns an object without its properties whose value is undefined.
 *
 * @param object The object.
 *
 * @returns A shallow copy without those properties.
 */
export function withoutUndefined<T extends object>(object: T): T {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as T;
}

/**
 * Freezes a value and every object and array it holds.
 *
 * @param value The value; it must hold no cycles.
 *
 * @returns The same value, frozen.
 */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}
