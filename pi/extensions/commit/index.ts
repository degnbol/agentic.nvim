// The `commit` tool: commits the file content that this session and the
// agents it spawned wrote, one commit per git work tree. A file's content is
// its HEAD content with the session's `edit` and `write` calls replayed on
// it, so the changes of other writers and the shared index stay out.
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { applyEdits } from "../../lib/edits.ts";
import { type Blob, cleanMerge, commitBlobs, fileMode, treeBlob, writeBlob } from "../../lib/git-commit.ts";
import { canonical, git, gitRoots, isUnder, toolPath } from "../../lib/paths.ts";
import { PLAN_CHANGE_TRAILER } from "../../plans/done.ts";
import { complete, planProgress, REMOVE_COMPLETED_FLAG, resolveChangeKeys } from "../../plans/ops.ts";
import { inPlanStore } from "../../plans/store.ts";
import { COMMIT_ENTRY, type CommitEntry, type FileCall, lastCommits, sessionEdits } from "./session-edits.ts";

const DESCRIPTION =
  "git commit for the files you and the agents you spawned changed with edit and write: it commits only your own changes of " +
  "each file, replayed on its HEAD content, so other writers' changes of the same file and the shared index stay out. One " +
  "commit per git repository, in the work tree of each file; git hooks run. As in git: `message` is the commit message, " +
  "`only` limits the commit to these paths, `include` adds these paths as they are in the work tree (deletions included, " +
  "for changes made another way, such as bash), `amend` replaces HEAD (only the last commit this session made with this tool, " +
  "and not one on a remote branch; without `message` it keeps the message), `trailer` adds trailers. A `Plan-Change: <plan>/<change id>` " +
  "trailer names a plan change the commit finishes; a plan whose changes are all done is completed. The result lists the commits, " +
  "the files left out and why, and the changes of the named plans that no trailer names and whose paths the commit touches.";

const Params = Type.Object({
  message: Type.Optional(Type.String({ description: "The commit message, as git commit -m. Needed unless amend." })),
  only: Type.Optional(Type.Array(Type.String(), { description: "As git commit --only: commit only your changes under these paths." })),
  include: Type.Optional(
    Type.Array(Type.String(), { description: "As git commit --include: also commit these paths as they are in the work tree; a missing file is deleted." }),
  ),
  amend: Type.Optional(Type.Boolean({ description: "As git commit --amend: replace the last commit this session made." })),
  trailer: Type.Optional(
    Type.Array(Type.String(), { description: "As git commit --trailer: `<key>: <value>`. Plan-Change values are <plan>/<change id>, <plan> as in plan_query." }),
  ),
});

/**
 * Returns the trailers of a commit, with the value of each `Plan-Change`
 * trailer resolved to its canonical change key.
 *
 * @param cwd The current directory.
 * @param inputs The trailers as written, `<key>: <value>`.
 *
 * @returns The trailers, and the change keys of the `Plan-Change` trailers.
 *
 * @throws {Error} When a trailer is not of the form `<key>: <value>`, or a
 *                 `Plan-Change` value names no change.
 */
async function resolveTrailers(cwd: string, inputs: string[]): Promise<{ trailers: string[]; keys: string[] }> {
  const parsed = inputs.map((input) => {
    const match = /^([A-Za-z0-9-]+):\s*(\S.*)$/.exec(input.trim());
    if (match === null) throw new Error(`Not a trailer of the form <key>: <value>: ${input}`);
    return { key: match[1], value: match[2] };
  });
  const isPlanChange = (key: string) => key.toLowerCase() === PLAN_CHANGE_TRAILER.toLowerCase();
  const keys = await resolveChangeKeys(cwd, parsed.filter((t) => isPlanChange(t.key)).map((t) => t.value));
  const other = parsed.filter((t) => !isPlanChange(t.key)).map((t) => `${t.key}: ${t.value}`);
  return { trailers: [...keys.map((key) => `${PLAN_CHANGE_TRAILER}: ${key}`), ...other], keys };
}

/**
 * Resolves the paths a tool call names. A symlink stays the link: only its
 * directory is canonical.
 *
 * @param inputs The paths as written.
 * @param cwd The directory that relative paths resolve against.
 *
 * @returns The absolute paths.
 */
const namedPaths = (inputs: string[] | undefined, cwd: string) =>
  (inputs ?? []).map((input) => {
    const path = toolPath(input, cwd);
    return join(canonical(dirname(path)), basename(path));
  });

/** A file of one work tree to commit. */
interface TreeFile {
  /** The path relative to the root of the work tree. */
  rel: string;
  /** The new blob; undefined deletes the path. */
  blob: Blob | undefined;
  /** The session's calls whose content the blob holds, see {@link FileCall}. */
  calls: string[];
  /** Whether the work-tree file differs from the blob. */
  differs: boolean;
}

/** The files of one work tree to commit. */
interface TreeCommit {
  /** The root of the work tree. */
  root: string;
  /** The root of the main work tree of its repository. */
  main: string;
  /** The HEAD commit that the blobs were computed against; undefined for none. */
  base: string | undefined;
  files: TreeFile[];
}

/**
 * Returns the git work tree of a path that may not exist.
 *
 * @param path An absolute path.
 *
 * @returns The roots of the work tree of the nearest existing directory
 *          above `path`, or undefined outside a work tree.
 */
async function rootsOf(path: string): Promise<{ root: string; main: string } | undefined> {
  let dir = dirname(path);
  while (dirname(dir) !== dir) {
    try {
      if (lstatSync(dir).isDirectory()) break;
    } catch {}
    dir = dirname(dir);
  }
  return gitRoots(dir);
}

/**
 * Replays `edit` and `write` calls on a text.
 *
 * @param base The text before the calls; undefined for a file that does not exist.
 * @param calls The calls, in order.
 *
 * @returns The text after the calls, or undefined when an edit does not apply.
 */
function replay(base: string | undefined, calls: FileCall[]): string | undefined {
  let text = base;
  for (const call of calls) {
    if ("content" in call) text = call.content;
    else if (text !== undefined) text = applyEdits(text, call.edits);
    if (text === undefined) return undefined;
  }
  return text;
}

/**
 * Returns the work-tree content of a file, as git stores it.
 *
 * @param path An absolute path.
 *
 * @returns The link target of a symlink, the bytes of a file, or null for a missing file.
 *
 * @throws {Error} When the path cannot be read for another reason, such as a directory.
 */
function workTreeContent(path: string): Buffer | string | null {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Whether two file contents are equal; null stands for no file. */
function sameContent(a: string | Buffer | null, b: string | Buffer | null): boolean {
  if (a === null || b === null) return a === b;
  return Buffer.from(a).equals(Buffer.from(b));
}

/** Whether two blobs are equal; undefined stands for no file. */
const sameBlob = (a: Blob | undefined, b: Blob | undefined) => a?.mode === b?.mode && a?.sha === b?.sha;

/**
 * Returns the file of a work tree that the session's calls give, replayed on
 * its blob in `base`.
 *
 * @param root The root of the work tree.
 * @param base The HEAD commit; undefined for none.
 * @param rel The path relative to `root`.
 * @param calls The session's calls of the file, in order.
 *
 * @returns The file, or why it is left out. Undefined when the calls leave
 *          the file as in `base`.
 */
async function replayedFile(root: string, base: string | undefined, rel: string, calls: FileCall[]): Promise<TreeFile | string | undefined> {
  const before = await treeBlob(root, base, rel);
  const text = before && (await git(root, ["cat-file", "blob", before.sha]));
  const after = replay(text, calls);
  if (after === undefined) return "your edits do not replay on its HEAD content in order (edits that matched by CRLF, BOM or fuzzy normalisation do not replay)";
  if (after === text) return undefined;
  if (before === undefined && (await git(root, ["check-ignore", "-q", "--no-index", "--", rel])) !== undefined) return "ignored by git; name it in include to commit it";
  const current = workTreeContent(join(root, rel));
  const [currentSha, baseSha, sha] = await Promise.all([writeBlob(root, rel, current ?? ""), before?.sha ?? writeBlob(root, rel, ""), writeBlob(root, rel, after)]);
  const merged = await cleanMerge(root, currentSha, baseSha, sha);
  if (merged === undefined || !sameContent(merged, current ?? ""))
    return "the work tree does not hold all your edits: they were committed or undone another way, or another writer changed the lines next to them";
  return { rel, blob: { mode: before?.mode ?? fileMode(join(root, rel)), sha }, calls: calls.map((call) => call.key), differs: !sameContent(current, after) };
}

/**
 * Returns a work-tree file as it is.
 *
 * @param root The root of the work tree.
 * @param base The HEAD commit; undefined for none.
 * @param rel The path relative to `root`.
 * @param calls The session's calls of the file.
 *
 * @returns The file; undefined when it is as in `base`; null when neither
 *          the work tree nor `base` has it.
 */
async function wholeFile(root: string, base: string | undefined, rel: string, calls: FileCall[]): Promise<TreeFile | undefined | null> {
  const path = join(root, rel);
  const content = workTreeContent(path);
  const blob = content === null ? undefined : { mode: fileMode(path), sha: await writeBlob(root, rel, content) };
  const before = await treeBlob(root, base, rel);
  if (blob === undefined && before === undefined) return null;
  if (sameBlob(blob, before)) return undefined;
  return { rel, blob, calls: calls.map((call) => call.key), differs: false };
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "commit",
    label: "Commit",
    description: DESCRIPTION,
    promptSnippet: "git commit of your own changes of files, with Plan-Change trailers",
    parameters: Params,
    executionMode: "sequential",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const { trailers, keys } = await resolveTrailers(ctx.cwd, params.trailer ?? []);
      const branch = ctx.sessionManager.getBranch();
      const owned = sessionEdits({ id: ctx.sessionManager.getSessionId(), branch, cwd: ctx.cwd }, ctx.sessionManager.getSessionDir());
      const whole = new Set(namedPaths(params.include, ctx.cwd));
      const only = params.only && namedPaths(params.only, ctx.cwd);
      const selected = [...owned.keys()].filter((path) => only === undefined || only.some((dir) => isUnder(path, dir)));
      const unowned = (only ?? []).filter((dir) => !selected.some((path) => isUnder(path, dir)));
      if (unowned.length)
        throw new Error(
          ["No edit or write calls of yours under these only paths; to commit them as they are, name them in include:", ...unowned.map((path) => `- ${path}`)].join("\n"),
        );
      const trees = new Map<string, TreeCommit>();
      const treeOf = async (roots: { root: string; main: string }) => {
        if (!trees.has(roots.root)) trees.set(roots.root, { ...roots, base: (await git(roots.root, ["rev-parse", "-q", "--verify", "HEAD"]))?.trim(), files: [] });
        return trees.get(roots.root)!;
      };
      const leftOut: string[] = [];
      const missing: string[] = [];
      for (const path of new Set([...selected, ...whole])) {
        if (inPlanStore(path)) {
          if (whole.has(path)) leftOut.push(`${path}: in a plan store, which git does not track`);
          continue;
        }
        const roots = await rootsOf(path);
        if (roots === undefined) {
          if (whole.has(path)) leftOut.push(`${path}: not in a git work tree`);
          continue;
        }
        const tree = await treeOf(roots);
        const rel = relative(roots.root, path);
        const calls = owned.get(path) ?? [];
        const file = whole.has(path) ? await wholeFile(tree.root, tree.base, rel, calls) : await replayedFile(tree.root, tree.base, rel, calls);
        if (file === null) missing.push(path);
        else if (typeof file === "string") leftOut.push(`${path}: ${file}`);
        else if (file !== undefined) tree.files.push(file);
      }
      if (missing.length)
        throw new Error(
          [`No such file in the work tree or HEAD (relative paths resolve against ${ctx.cwd}):`, ...missing.map((path) => `- ${path}`)].join("\n"),
        );
      const targets = [...trees.values()].filter((tree) => tree.files.length);
      const mine = lastCommits(branch);
      if (params.amend) {
        // Without new files, an amend changes the message of the session's last commits.
        if (!targets.length)
          for (const root of mine.keys()) {
            const roots = await gitRoots(root);
            if (roots?.root === root) targets.push(await treeOf(roots));
          }
        const refused = await Promise.all(targets.map((tree) => amendRefusal(tree, mine.get(tree.root))));
        if (refused.some(Boolean)) throw new Error(refused.filter(Boolean).join("\n"));
      }
      const lines: string[] = [];
      const recorded: CommitEntry = { calls: [], commits: [] };
      const committed: string[] = [];
      let failure: string | undefined;
      for (const tree of targets) {
        try {
          const blobs = new Map(tree.files.map((file) => [file.rel, file.blob]));
          const { sha, warning } = await commitBlobs(tree.root, tree.base, blobs, { message: params.message, trailers, amend: params.amend });
          recorded.calls.push(...tree.files.flatMap((file) => file.calls));
          recorded.commits.push({ root: tree.root, sha });
          committed.push(...tree.files.map((file) => join(tree.main, file.rel)));
          lines.push(`${sha.slice(0, 8)} in ${tree.root}${params.amend ? ` (amends ${tree.base!.slice(0, 8)})` : ""}: ${tree.files.map((file) => file.rel).join(", ")}`);
          if (warning) lines.push(warning);
          const differing = tree.files.filter((file) => file.differs).map((file) => file.rel);
          if (differing.length) lines.push(`Differ from the work tree after the commit (changes of other writers stay uncommitted): ${differing.join(", ")}`);
        } catch (error) {
          failure = `No commit in ${tree.root}: ${(error as Error).message}`;
          break;
        }
      }
      if (recorded.commits.length) pi.appendEntry<CommitEntry>(COMMIT_ENTRY, recorded);
      if (leftOut.length) lines.push("Left out:", ...leftOut.map((line) => `- ${line}`));
      if (failure !== undefined) throw new Error([...lines, failure].join("\n"));
      if (!targets.length)
        throw new Error([params.amend ? "Nothing to amend: no commit of this session and no changed file." : "Nothing to commit: no file changed by your edit and write calls, and no include.", ...lines].join("\n"));
      lines.push(...(await planLines(ctx.cwd, keys, committed, pi.getFlag(REMOVE_COMPLETED_FLAG) === true)));
      return { content: [{ type: "text", text: lines.join("\n") }], details: { commits: recorded.commits } };
    },
  });
}

/**
 * Returns why the HEAD of a work tree may not be amended.
 *
 * @param tree The work tree.
 * @param last The last commit the session made in it; undefined for none.
 *
 * @returns The reason, or undefined when HEAD is the session's last commit
 *          there and no remote-tracking branch holds it.
 */
async function amendRefusal(tree: TreeCommit, last: string | undefined): Promise<string | undefined> {
  if (tree.base === undefined || tree.base !== last) return `No amend in ${tree.root}: HEAD is not the last commit this session made there.`;
  const remotes = await git(tree.root, ["branch", "-r", "--contains", tree.base]);
  if (remotes?.trim()) return `No amend in ${tree.root}: HEAD is on ${remotes.trim().split(/\s+/).join(", ")}.`;
  return undefined;
}

/**
 * Completes the plans of `keys` whose changes are all done and that have no
 * open decision, and lists the changes of the other plans of `keys` that are
 * not done and not named, and whose paths a commit touched.
 *
 * @param cwd The current directory.
 * @param keys The change keys the commits record.
 * @param committed The committed files, by their paths in the main work tree.
 * @param remove Whether a completed plan is removed in place of archived.
 *
 * @returns The result lines.
 */
async function planLines(cwd: string, keys: string[], committed: string[], remove: boolean): Promise<string[]> {
  const planKeys = [...new Set(keys.map((key) => key.slice(0, key.lastIndexOf("/"))))];
  const lines: string[] = [];
  const touched = new Set(committed.map(canonical));
  for (const plan of await planProgress(cwd, planKeys)) {
    if (plan.open === 0 && plan.changes.every((change) => change.done)) {
      const result = await complete(cwd, plan.key, { remove });
      lines.push(result.ok ? `Completed plan ${plan.key}.` : `Plan ${plan.key} is done but was not completed: ${result.issues.map((issue) => issue.message).join("; ")}`);
      continue;
    }
    const unnamed = plan.changes.filter((change) => !change.done && change.paths.some((path) => touched.has(canonical(path)))).map((change) => `${plan.key}/${change.id}`);
    if (unnamed.length) lines.push(`Not done, and their paths are in this commit: ${unnamed.join(", ")}. Add a Plan-Change trailer for each that the commit finishes.`);
  }
  return lines;
}
