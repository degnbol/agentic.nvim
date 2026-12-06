// Expansion of the inclusion tokens of a markdown file, with Claude Code's
// syntax: `@path` includes a file (memory files,
// https://code.claude.com/docs/en/memory#claude-md-imports), and !`cmd`
// includes the output of a command (skills). `@path#L<a>-<b>` includes lines
// and `@path#<heading-slug>` a section. Unlike Claude Code, a bare relative
// path (`@src/x.md`) is relative to the git root; `@./x.md` is relative to
// the file.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import GithubSlugger from "github-slugger";
import git from "isomorphic-git";
import type { Heading } from "mdast";
import { toString as nodeText } from "mdast-util-to-string";
import { findTokens, parse, type Token, walk } from "./markdown-paths.ts";
import { expandHome, gitRoot, isUnder } from "./paths.ts";


/** The part of a file that a path token includes. */
export interface Inclusion {
  realPath: string;
  /** The 1-based file line of the first line of `text`. */
  first: number;
  /** The 1-based file line of the last line of `text`. */
  last: number;
  text: string;
}

export interface ExpandOptions {
  /** Inclusions under these canonical directories are in scope, and only files under them run commands. */
  trustedDirs: string[];
  /** The size limit of one inclusion, in characters. */
  fileLimit: number;
  /** The size limit of all included text of one expansion, in characters. */
  totalLimit: number;
}

const CMD_OUTPUT_LIMIT = 1000;
const CMD_TIMEOUT_MS = 1000;
const CMD_BUDGET_MS = 3000;
const CMD_EXIT_GRACE_MS = 50;

/** Splits text into lines; a final newline ends the last line and adds none. */
function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

/** Returns the text of the file at `path`, or undefined for a missing file, a directory or text that is not UTF-8. */
function readText(path: string): string | undefined {
  try {
    if (!statSync(path).isFile()) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  } catch {
    return undefined;
  }
}

/**
 * Returns the 1-based lines of the section of markdown `text` whose heading
 * has the GitHub slug `slug`: from the heading to the line before the next
 * heading of the same or a higher level, or to the end.
 */
function sectionLines(text: string, slug: string): { first: number; last: number } | undefined {
  const slugger = new GithubSlugger();
  const headings: { line: number; depth: number; slug: string }[] = [];
  walk(parse(text), (node) => {
    if (node.type === "heading")
      headings.push({ line: node.position!.start.line, depth: node.depth, slug: slugger.slug(nodeText(node as Heading)) });
  });
  const i = headings.findIndex((h) => h.slug === slug);
  if (i < 0) return undefined;
  const next = headings.slice(i + 1).find((h) => h.depth <= headings[i].depth);
  return { first: headings[i].line, last: next ? next.line - 1 : splitLines(text).length };
}

/**
 * Returns the absolute path that a path token names. `./` and `../` paths are
 * relative to `fileDir`. Other relative paths are relative to the git root of
 * `fileDir`, or to `fileDir` outside a work tree. `~/` is the home directory.
 *
 * @param token An inclusion token.
 * @param fileDir The directory of the file that holds the token.
 *
 * @returns The path, not resolved through symlinks, or undefined for a command
 *          token.
 */
export function tokenTarget(token: Token, fileDir: string): string | undefined {
  if (token.path === undefined) return undefined;
  const fileRelative = token.path.startsWith("./") || token.path.startsWith("../");
  return resolve(fileRelative ? fileDir : (gitRoot(fileDir) ?? fileDir), expandHome(token.path));
}

/**
 * Returns the part of a file that a path token includes: the whole file,
 * lines `a` to `b` for `#L<a>-<b>`, line `a` for `#L<a>`, or the section for
 * `#<slug>`. A range that ends past the end of the file stops at the end.
 *
 * @param token A path token.
 * @param fileDir The directory of the file that holds the token.
 *
 * @returns The inclusion, or undefined for a missing file or section, a
 *          directory, a file that is not UTF-8 text, a reversed range or a
 *          range that starts past the end.
 */
export function resolveInclusion(token: Token, fileDir: string): Inclusion | undefined {
  const target = tokenTarget(token, fileDir);
  if (target === undefined) return undefined;
  const text = readText(target);
  if (text === undefined) return undefined;
  const lines = splitLines(text);
  let range: { first: number; last: number } | undefined = { first: 1, last: lines.length };
  const lineRange = token.fragment?.match(/^L(\d+)(?:-(\d+))?$/);
  if (lineRange) {
    const first = Number(lineRange[1]);
    const last = Number(lineRange[2] ?? first);
    range = first < 1 || last < first || first > lines.length ? undefined : { first, last: Math.min(last, lines.length) };
  } else if (token.fragment !== undefined) {
    range = sectionLines(text, token.fragment);
  }
  if (!range) return undefined;
  return { realPath: realpathSync(target), ...range, text: lines.slice(range.first - 1, range.last).join("\n") };
}

/**
 * Whether `targetRealPath` is in the include scope of `tokenFile`: under the
 * git root of `tokenFile` (outside a work tree, its directory) or under
 * one of `trustedDirs`, not inside a `.git` directory, and not ignored by the
 * `.gitignore` files and `.git/info/exclude` of its work tree. The global
 * `core.excludesFile` is not read.
 *
 * @param tokenFile The real path of the file that holds the token.
 * @param targetRealPath The real path of the included file.
 * @param trustedDirs Canonical directories whose files are in every scope.
 */
export async function inScope(tokenFile: string, targetRealPath: string, trustedDirs: string[]): Promise<boolean> {
  if (targetRealPath.split("/").includes(".git")) return false;
  const fileDir = dirname(tokenFile);
  const root = gitRoot(fileDir) ?? fileDir;
  if (![root, ...trustedDirs].some((dir) => isUnder(targetRealPath, dir))) return false;
  const targetRoot = gitRoot(dirname(targetRealPath));
  return targetRoot === undefined || !(await git.isIgnored({ fs, dir: targetRoot, filepath: relative(targetRoot, targetRealPath) }));
}

/**
 * Cuts an inclusion to at most `limit` characters: at the last newline at or
 * before `limit`, or at `limit` when the first line is longer.
 *
 * @param inclusion The inclusion to cut.
 * @param limit The size limit, in characters.
 *
 * @returns `inclusion`, the shown part, with `last` its last whole shown line
 *          (`first - 1` when the first line is cut). `note`, only when cut,
 *          tells what was cut and how to read the rest.
 */
export function truncate(inclusion: Inclusion, limit: number): { inclusion: Inclusion; note?: string } {
  const { realPath, first, last, text } = inclusion;
  if (text.length <= limit) return { inclusion };
  const newline = text.lastIndexOf("\n", limit);
  const whole = `[truncated: ${realPath} lines ${first}-${last} are ${text.length} chars;`;
  if (newline < 0) {
    const note = `${whole} showed ${limit} chars of line ${first}. Read ${realPath} with offset=${first} limit=${last - first + 1} for the rest.]`;
    return { inclusion: { ...inclusion, last: first - 1, text: text.slice(0, limit) }, note };
  }
  const shown = text.slice(0, newline);
  const shownLast = first + (shown.match(/\n/g)?.length ?? 0);
  const note = `${whole} showed lines ${first}-${shownLast}. Read ${realPath} with offset=${shownLast + 1} limit=${last - shownLast} for the rest.]`;
  return { inclusion: { ...inclusion, last: shownLast, text: shown }, note };
}

/**
 * Runs `cmd` with `zsh -c` in `cwd`. After `timeoutMs`, kills its process
 * group and returns. After the shell exits, waits at most `CMD_EXIT_GRACE_MS`
 * for output, so a detached process that holds stdout does not delay the
 * return. Returns its stdout, cut to `CMD_OUTPUT_LIMIT` characters, its exit
 * code, and whether it timed out.
 */
function runCommand(cmd: string, cwd: string, timeoutMs: number) {
  return new Promise<{ stdout: string; code: number | null; timedOut: boolean }>((done) => {
    const child = spawn("zsh", ["-c", cmd], { cwd, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    let grace: NodeJS.Timeout | undefined;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length <= CMD_OUTPUT_LIMIT) stdout += chunk;
    });
    const finish = (code: number | null, timedOut = false) => {
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      done({ stdout: stdout.replace(/\n+$/, "").slice(0, CMD_OUTPUT_LIMIT), code, timedOut });
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // The process group has exited already.
      }
      finish(null, true);
    }, timeoutMs);
    child.on("exit", (code) => (grace = setTimeout(() => finish(code), CMD_EXIT_GRACE_MS)));
    child.on("close", (code) => finish(code));
    child.on("error", () => finish(null));
  });
}

/** The state of one expansion. */
interface Expansion {
  opts: ExpandOptions;
  /** Characters left of `totalLimit`. */
  left: number;
  /** The time (ms since the epoch) after which no command starts. */
  cmdDeadline: number;
  /** The keys (`<realPath>#<fragment>`) of the inclusions already in `blocks`. */
  emitted: Set<string>;
  /** The output blocks, in document order. */
  blocks: string[];
}

/**
 * Appends the blocks of the tokens on `lines` of the markdown file `file`,
 * whose text is `text`, to `state.blocks`, depth first. `chain` holds the
 * names and `keys` the inclusion keys from the top file to `file`.
 */
async function expandFile(
  file: string,
  text: string,
  lines: { first: number; last: number },
  chain: string[],
  keys: string[],
  state: Expansion,
): Promise<void> {
  const { opts } = state;
  const tokens = findTokens(text).filter((t) => t.line >= lines.first && t.line <= lines.last);
  for (const token of tokens) {
    const name = [...chain, token.raw].join(" > ");
    const note = (text: string) => state.blocks.push(`==> ${name} <== ${text}`);
    if (token.cmd !== undefined) {
      if (!opts.trustedDirs.some((dir) => isUnder(file, dir))) continue;
      const timeoutMs = Math.min(CMD_TIMEOUT_MS, state.cmdDeadline - Date.now());
      if (state.left <= 0) note("not run: total limit reached");
      else if (timeoutMs <= 0) note(`not run: the commands of this expansion took ${CMD_BUDGET_MS / 1000} s`);
      else {
        const run = await runCommand(token.cmd, dirname(file), timeoutMs);
        if (run.timedOut) note(`timed out after ${timeoutMs} ms`);
        else {
          const output = run.stdout.slice(0, state.left);
          state.left -= output.length;
          const cut = output.length < run.stdout.length ? ["[truncated: output past the total limit]"] : [];
          state.blocks.push([`==> ${name} <==${run.code === 0 ? "" : ` exit ${run.code}`}`, output, ...cut].join("\n"));
        }
      }
      continue;
    }
    let target: string;
    try {
      target = realpathSync(tokenTarget(token, dirname(file))!);
    } catch {
      continue;
    }
    if (!(await inScope(file, target, opts.trustedDirs))) {
      note("outside the include scope");
      continue;
    }
    const inclusion = resolveInclusion(token, dirname(file));
    if (!inclusion) continue;
    const key = `${inclusion.realPath}#${token.fragment ?? ""}`;
    if (keys.includes(key)) note("cycle: already included in this chain");
    else if (state.emitted.has(key)) note("repeat: included above");
    else if (state.left <= 0) note("not included: total limit reached");
    else {
      state.emitted.add(key);
      const cut = truncate(inclusion, Math.min(opts.fileLimit, state.left));
      const shown = cut.inclusion;
      state.left -= shown.text.length;
      const shownLines = shown.last < shown.first ? `line ${shown.first}` : `lines ${shown.first}-${shown.last}`;
      const header = `==> ${name} (${shown.realPath} ${shownLines}) <==`;
      state.blocks.push([header, shown.text, ...(cut.note ? [cut.note] : [])].join("\n"));
      if (extname(shown.realPath) === ".md")
        await expandFile(shown.realPath, readText(shown.realPath) ?? "", shown, [...chain, token.raw], [...keys, key], state);
    }
  }
}

/**
 * Expands the inclusion tokens on `lines` of the markdown file `file`,
 * recursively for included markdown. Command tokens run only in files under
 * `opts.trustedDirs`. A cycle, a repeat, a target outside the include scope
 * and a token past the total limit get a one-line note and no content. The
 * include scope is the git root of the file that holds the token and
 * `opts.trustedDirs`, without `.git` directories and git-ignored files.
 *
 * @param file The markdown file.
 * @param lines The 1-based first and last file lines whose tokens expand.
 * @param opts The trusted directories and the size limits.
 *
 * @returns One block per inclusion, separated by blank lines, each headed by
 *          its chain (`a.md > @b.md > @c.lua#L3-9`). Empty when nothing is
 *          included.
 */
export async function expand(file: string, lines: { first: number; last: number }, opts: ExpandOptions): Promise<string> {
  const realFile = realpathSync(file);
  const state: Expansion = { opts, left: opts.totalLimit, cmdDeadline: Date.now() + CMD_BUDGET_MS, emitted: new Set(), blocks: [] };
  await expandFile(realFile, readText(realFile) ?? "", lines, [file], [`${realFile}#`], state);
  return state.blocks.join("\n\n");
}

/**
 * Returns the path tokens of the markdown text `after` that `before` does not
 * have. Tokens compare by `raw`, with repeats counted: when `after` has a
 * token `n` times and `before` has it `m` times, the last `n - m` are added.
 *
 * @param before The whole text of a markdown file before a change.
 * @param after The whole text after the change.
 */
export function addedTokens(before: string, after: string): Token[] {
  const counts = new Map<string, number>();
  for (const t of findTokens(before)) counts.set(t.raw, (counts.get(t.raw) ?? 0) + 1);
  return findTokens(after).filter((token) => {
    const n = counts.get(token.raw) ?? 0;
    counts.set(token.raw, n - 1);
    return token.path !== undefined && n <= 0;
  });
}
