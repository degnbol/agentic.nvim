/**
 * Reads an HTTP header value as a number.
 *
 * @param value The header value, undefined when the header is absent.
 *
 * @returns The finite number the value spells, or undefined when it is absent, empty or not numeric.
 */
export function numericHeader(value: string | undefined): number | undefined {
  const number = value === undefined || value.trim() === "" ? Number.NaN : Number(value);
  return Number.isFinite(number) ? number : undefined;
}
