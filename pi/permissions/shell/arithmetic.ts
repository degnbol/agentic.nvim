/**
 * Whether zsh arithmetic text may read a variable: it has a letter, or a `$`
 * other than `$#`, `$?`, `$$` and `$!`. zsh evaluates the variable's value as
 * arithmetic too, and a subscript in that value runs its command substitutions
 * (`n='y[$(cmd)]'; echo $((n))`).
 *
 * Args:
 *     text: Arithmetic text, such as the body of `$((…))` or a subscript.
 *
 * Returns:
 *     True when the text may read a variable.
 */
export function readsValue(text: string): boolean {
  return /[A-Za-z$]/.test(text.replace(/\$[#?$!]/g, ""));
}

/**
 * Whether the subscript of a parameter name may read a variable.
 *
 * Args:
 *     name: A parameter name, optionally subscripted (`x[n]`).
 *
 * Returns:
 *     True when the text between the first `[` and the last `]` reads a value.
 */
export function subscriptReadsValue(name: string): boolean {
  const index = /\[([\s\S]*)\]/.exec(name)?.[1];
  return index !== undefined && readsValue(index);
}

/**
 * Whether a printf format makes zsh evaluate an argument as arithmetic: it has
 * a `$` (an expansion, or a positional `%1$d`), a `*` width or precision, or a
 * conversion other than `%s`, `%b`, `%c` and `%q`.
 *
 * Args:
 *     format: The delivered format text.
 *
 * Returns:
 *     True when an argument may be evaluated as arithmetic.
 */
export function formatTakesArithmetic(format: string): boolean {
  const directives = format.replaceAll("%%", "");
  if (directives.includes("$")) return true;
  return [...directives.matchAll(/%([^A-Za-z]*)([A-Za-z]?)/g)].some(([, spec, conversion]) => spec!.includes("*") || !/^[sbcq]$/.test(conversion!));
}
