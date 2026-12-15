// Line attribution with git blame: the commit that wrote each line of a
// text, and the commit that removed each line of a base version. Both run
// without textconv, so the lines are the stored lines.
import { run } from "./git-commit.ts";

/** One line of `git blame --line-porcelain` output. */
interface BlameLine {
  /** The commit; 40 zeros for a line that no commit holds. */
  commit: string;
  /** The `previous` commit: in a reverse blame, the commit after `commit`. */
  previous: string | undefined;
  /** The line number in the final version, 1-based. */
  line: number;
  content: string;
}

/**
 * Parses `git blame --line-porcelain` output.
 *
 * @param out The output.
 *
 * @returns One entry per line, in output order.
 */
function parseLinePorcelain(out: string): BlameLine[] {
  const lines: BlameLine[] = [];
  let current: Omit<BlameLine, "content"> | undefined;
  for (const row of out.split("\n")) {
    if (current === undefined) {
      const [commit, , final] = row.split(" ");
      if (commit) current = { commit, previous: undefined, line: Number(final) };
    } else if (row.startsWith("\t")) {
      lines.push({ ...current, content: row.slice(1) });
      current = undefined;
    } else if (row.startsWith("previous ")) {
      current.previous = row.split(" ")[1];
    }
  }
  return lines;
}

/**
 * Runs git blame with `--line-porcelain --no-textconv`.
 *
 * @param root The root of a work tree.
 * @param args The other arguments.
 * @param input The data written to git's stdin.
 *
 * @returns The parsed lines.
 *
 * @throws {Error} When git fails.
 */
async function blame(root: string, args: string[], input?: string): Promise<BlameLine[]> {
  const result = await run(root, ["blame", "--line-porcelain", "--no-textconv", ...args], { input });
  if (result.code !== 0) throw new Error(`git blame failed: ${result.stderr.trim()}`);
  return parseLinePorcelain(result.stdout);
}

/** The lines of a text as git counts them: a final line end ends the last line. */
export function textLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * Returns the commit that wrote each line of a text, as git blame finds it
 * from a revision of a path.
 *
 * @param root The root of a work tree.
 * @param rev The revision that the text follows.
 * @param path The path relative to `root`.
 * @param text The text, as git stores it (no filter or line-ending conversion changes it).
 * @param since A revision whose history ends the walk: a line it holds is
 *              blamed to the boundary commit. Undefined walks all history.
 *
 * @returns One commit per line of `text`; "" for a line that `rev` does not hold.
 *
 * @throws {Error} When git fails, or a blamed line differs from the line of `text`.
 */
export async function blameCommits(root: string, rev: string, path: string, text: string, since?: string): Promise<string[]> {
  const expected = textLines(text);
  const blamed = await blame(root, ["--contents", "-", ...(since === undefined ? [] : [`^${since}`]), rev, "--", path], text);
  if (blamed.length !== expected.length || blamed.some((b, i) => b.line !== i + 1 || b.content !== expected[i]))
    throw new Error(`git blame does not give the lines of the text of ${path}`);
  return blamed.map((b) => (/^0+$/.test(b.commit) ? "" : b.commit));
}

/**
 * Returns the commit that removed each line of a path's version in `base`,
 * on the way to `rev`.
 *
 * @param root The root of a work tree.
 * @param base A commit that is an ancestor of `rev`.
 * @param rev The revision.
 * @param path The path relative to `root`.
 *
 * @returns One entry per line of `base`'s version: the commit that removed
 *          it, or undefined when `rev` still holds it.
 *
 * @throws {Error} When git fails.
 */
export async function removers(root: string, base: string, rev: string, path: string): Promise<(string | undefined)[]> {
  const blamed = await blame(root, ["--reverse", `${base}..${rev}`, "--", path]);
  const tip = (await run(root, ["rev-parse", "--verify", `${rev}^{commit}`])).stdout.trim();
  const removed: (string | undefined)[] = [];
  for (const b of blamed) removed[b.line - 1] = b.commit === tip ? undefined : b.previous;
  return removed;
}
