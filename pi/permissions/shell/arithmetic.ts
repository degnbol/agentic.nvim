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
