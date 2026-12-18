/**
 * JSON text with the keys of every object sorted, so equal values give equal
 * text whatever the order their keys were set in. For plain JSON data (no
 * `toJSON`, `Map` or class instance) otherwise as `JSON.stringify`: a
 * property whose value is undefined or a function is left out, and such an
 * array item is `null`.
 *
 * @param value Plain JSON data.
 *
 * @returns The text; `null` for a value that has no JSON form.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => (omitted(v) ? "null" : canonicalJson(v))).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => !omitted(v))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Whether `JSON.stringify` leaves a property with this value out. */
const omitted = (v: unknown) => v === undefined || typeof v === "function" || typeof v === "symbol";
