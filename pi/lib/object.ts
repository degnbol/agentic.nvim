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
