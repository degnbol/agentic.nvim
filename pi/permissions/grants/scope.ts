import { lstatSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { posix } from "node:path";
import { findGitRoot } from "../util/git.ts";

/** One form of a scope's pattern: on its literal root, or on the resolved root. */
type ScopeForm = { root: string; pattern: string };

/** A compiled path or glob: the set of paths that a grant covers. */
export type Scope = {
  /** The absolute normalised pattern: the scope's identity. */
  key: string;
  /** The user's input. */
  display: string;
  /** The pattern's leading segments that hold no glob syntax. */
  root: string;
  /** The pattern on `root`, and on the resolved `root` when that differs. */
  forms: ScopeForm[];
  /** The pattern's segments below `root` that start with a literal `.`. */
  dotSegments: string[];
};

/** Top-level directories that make a scope wide. */
const WIDE_TOPLEVEL = ["/", "/var", "/usr", "/etc", "/home", "/Users", "/opt"];

const segments = (path: string) => path.split("/").filter((s) => s !== "");
const hasGlobSyntax = (text: string) => /[*?[{]/.test(text);
/**
 * Whether a path is a root or below it.
 *
 * Args:
 *     path: An absolute normalised path.
 *     root: An absolute normalised directory.
 *
 * Returns:
 *     True when the path is the root or below it.
 */
export function isAtOrBelow(path: string, root: string): boolean {
  return path === root || path.startsWith(root === "/" ? "/" : `${root}/`);
}

function realpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * The path that a write to `path` lands on: the realpath of its deepest
 * existing ancestor, with the rest of its segments appended.
 *
 * Args:
 *     path: An absolute path. It need not exist.
 *
 * Returns:
 *     The resolved path, or undefined when an existing part does not resolve
 *     (a broken symlink, a file as a parent, no access) or `path` has a `..` segment: the kernel applies
 *     `..` after it follows a symlink, so the text does not say where it lands.
 */
export function resolvePath(path: string): string | undefined {
  if (segments(path).includes("..")) return undefined;
  const tail: string[] = [];
  for (let dir = posix.normalize(path); ; dir = posix.dirname(dir)) {
    const real = realpath(dir);
    if (real) return posix.join(real, ...tail);
    try {
      if (lstatSync(dir, { throwIfNoEntry: false })) return undefined;
    } catch {
      // A parent that is not a directory, or that cannot be read.
      return undefined;
    }
    tail.unshift(posix.basename(dir));
  }
}

/** Whether a whole path matches a normalised pattern: a glob, or a literal path that covers itself and the paths below it. */
function patternMatches(pattern: string, path: string): boolean {
  return hasGlobSyntax(pattern) ? posix.matchesGlob(path, pattern) : isAtOrBelow(path, pattern);
}

/**
 * Compiles a path or glob into a scope. It matches a path given in literal or
 * resolved form (`/tmp/x` and `/private/tmp/x` on macOS). A glob covers only
 * the paths it matches, not the paths below them.
 *
 * Args:
 *     pattern: An absolute path or glob.
 *     display: The user's input.
 *
 * Returns:
 *     The scope.
 */
export function compileScope(pattern: string, display: string): Scope {
  const key = posix.normalize(pattern).replace(/(.)\/+$/, "$1");
  const literal: string[] = [];
  for (const seg of segments(key)) {
    if (hasGlobSyntax(seg)) break;
    literal.push(seg);
  }
  const root = `/${literal.join("/")}`;
  const below = key.slice(root === "/" ? 0 : root.length);
  const forms = [{ root, pattern: key }];
  const realRoot = resolvePath(root);
  if (realRoot && realRoot !== root) forms.push({ root: realRoot, pattern: posix.join(realRoot, below) });
  return { key, display, root, forms, dotSegments: segments(below).filter((s) => s.startsWith(".")) };
}

/**
 * Whether a scope contains a path: one of its forms matches the path, and
 * each segment of the path below that form's root that starts with `.`
 * matches a pattern segment that starts with `.`. For example, `/r/.github`
 * contains `/r/.github/x` but `/r` does not.
 *
 * Args:
 *     scope: The scope.
 *     path: An absolute normalised path.
 *
 * Returns:
 *     True when the scope contains the path.
 */
export function scopeContains(scope: Scope, path: string): boolean {
  return scope.forms.some(
    (form) =>
      patternMatches(form.pattern, path) &&
      segments(path.slice(form.root.length))
        .filter((seg) => seg.startsWith("."))
        .every((seg) => scope.dotSegments.some((named) => posix.matchesGlob(seg, named))),
  );
}

/**
 * The temp roots: `/tmp` and the platform temp directory, each in literal and
 * resolved form.
 *
 * Returns:
 *     The roots, without duplicates.
 */
export function tmpRoots(): string[] {
  const roots = ["/tmp", tmpdir()].flatMap((p) => [posix.normalize(p).replace(/(.)\/+$/, "$1"), realpath(p)]);
  return [...new Set(roots.filter((r) => r !== undefined))];
}

/**
 * Whether a path is strictly below one of the roots.
 *
 * Args:
 *     path: An absolute normalised path.
 *     roots: Absolute directories.
 *
 * Returns:
 *     True when the path is below a root. A root itself is not below it.
 */
export function isBelowAny(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => path !== root && isAtOrBelow(path, root));
}

/**
 * Why a scope is wide: its root is the home directory or a top-level
 * directory, in literal or resolved form, and is not a temp root.
 *
 * Args:
 *     scope: The scope.
 *     roots: The temp roots, which are never wide.
 *
 * Returns:
 *     Why the scope is wide, or undefined when it is not.
 */
export function wideScopeReason(scope: Scope, roots: readonly string[]): string | undefined {
  if (roots.includes(scope.root)) return undefined;
  const isRoot = (dir: string) => dir === scope.root || realpath(dir) === scope.root;
  if (isRoot(homedir())) return "covers $HOME";
  return WIDE_TOPLEVEL.some(isRoot) ? `covers a top-level directory: ${scope.root}` : undefined;
}

/**
 * Resolves a scope argument to an absolute path or glob. The word `root`
 * gives the git root of `cwd`. Other input has a leading `~`, `$VAR` and
 * `${VAR}` expanded, and resolves against `cwd` when relative.
 *
 * Args:
 *     input: The argument.
 *     cwd: The absolute directory that relative input resolves against.
 *
 * Returns:
 *     The pattern, or an error: no git root, or a variable that is not set.
 */
export function resolveScopeInput(input: string, cwd: string): { pattern: string } | { error: string } {
  if (input === "root") {
    const root = findGitRoot(cwd);
    return root ? { pattern: root } : { error: "no git root" };
  }
  const unset: string[] = [];
  const expanded = input.replace(/^~(?=\/|$)/, homedir()).replace(/\$\{(\w+)\}|\$(\w+)/g, (text, braced?: string, bare?: string) => {
    const value = process.env[(braced ?? bare)!];
    if (value === undefined) unset.push(text);
    return value ?? text;
  });
  return unset.length > 0 ? { error: `${unset.join(", ")} not set` } : { pattern: posix.resolve(cwd, expanded) };
}
