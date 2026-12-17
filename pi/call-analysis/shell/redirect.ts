import type { Node } from "web-tree-sitter";
import type { WriteMode } from "../commands/schema.ts";
import { deliver, type Env } from "./words.ts";

/**
 * What a redirect does to files.
 * - `safe`: reads or writes no file other than `/dev/null` (descriptor
 *   duplication or close, herestring, heredoc).
 * - `read`: reads an input file, with the path when the target is static.
 * - `write`: writes a file at a static path, in the operator's mode.
 * - `unmodelled`: a form that the check does not model.
 */
export type Redirect =
  | { kind: "safe" }
  | { kind: "read"; path?: string }
  | { kind: "write"; path: string; mode: WriteMode }
  | { kind: "unmodelled" };

/** Operators that write their target file, with the mode of the write (`>&` only when the target is not a descriptor). */
const WRITE_OPERATORS: ReadonlyMap<string, WriteMode> = new Map([
  [">", "truncate"],
  [">|", "truncate"],
  ["&>", "truncate"],
  ["&>|", "truncate"],
  [">&", "truncate"],
  [">>", "append"],
  [">>|", "append"],
  ["&>>", "append"],
  ["&>>|", "append"],
  ["<>", "modify"],
]);

/** Operators that duplicate or close a descriptor (`2>&1`, `<&0`, `>&-`). */
const DESCRIPTOR_OPERATORS = new Set([">&", "<&"]);

const UNMODELLED: Redirect = { kind: "unmodelled" };

/**
 * Classifies a redirect by what it does to files.
 *
 * The clobber forms (`>!`, `>>!`, `&>!`) are unmodelled: zsh reads `>!` as
 * `>|`, bash as a write to a file named `!`. So are a named descriptor
 * (`{fd}>f`), whose operator the grammar puts inside the descriptor, a
 * redirect with words after its target (`rm a 2>/dev/null b`, which the grammar
 * reads as one redirect), `<&` to a file, and a write to a target that is not
 * static.
 *
 * @param node A `file_redirect`, `herestring_redirect` or `heredoc_redirect`.
 * @param env The known variables.
 *
 * @returns The class of the redirect.
 */
export function classifyRedirect(node: Node, env: Env): Redirect {
  if (node.type === "herestring_redirect" || node.type === "heredoc_redirect") return { kind: "safe" };
  if (node.type !== "file_redirect") return UNMODELLED;
  const operator = node.children.find((c) => !c.isNamed)?.type;
  const targets = node.childrenForFieldName("destination");
  if (operator === ">&-" || operator === "<&-") return targets.length === 0 ? { kind: "safe" } : UNMODELLED;
  if (operator === undefined || targets.length !== 1) return UNMODELLED;
  const target = targets[0]!;
  if (DESCRIPTOR_OPERATORS.has(operator) && (target.type === "number" || target.type === "file_descriptor")) return { kind: "safe" };
  const word = deliver(target, env);
  const path = word?.knowledge === "static" ? word.text : undefined;
  if (operator === "<") return path === undefined ? { kind: "read" } : { kind: "read", path };
  const mode = WRITE_OPERATORS.get(operator);
  if (mode === undefined || path === undefined) return UNMODELLED;
  if (path === "/dev/null") return { kind: "safe" };
  return { kind: "write", path, mode };
}
