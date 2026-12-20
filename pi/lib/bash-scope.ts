// What to check for the files a shell command changes, from its call
// analysis, the narrowest way per effect: nothing for reads; the file for a
// write of a known file; git status by pathspec for a directory in a git
// work tree; a walk for a directory outside git or ignored by it. A part
// whose files are not known (an unknown of the analysis, a run, sys or
// net-send effect, a write the command may make or whose target is not
// known) is an unknown item, and the git work tree of each known directory
// the part runs in is checked whole; a directory outside git adds no check.
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import type { Analysis, Effect } from "../call-analysis/index.ts";
import type { FileScope } from "./file-changes.ts";
import type { UnknownItem } from "./ledger.ts";
import { canonical, gitRoot, isIgnored, lstatOrNone } from "./paths.ts";

/**
 * Returns what to check for the files a shell command changes.
 *
 * @param analysis The command's analysis.
 *
 * @returns The scope, and why it may not hold all the files the command
 *          changes; both empty for a command that only reads.
 */
export async function bashScope(analysis: Analysis): Promise<{ scope: FileScope; unknowns: UnknownItem[] }> {
  const paths = new Set<string>();
  const folders = new Set<string>();
  /** Per root: its pathspecs; undefined for the whole tree. */
  const trees = new Map<string, Set<string> | undefined>();
  const unknowns = new Map<string, UnknownItem>();
  /** The leaves with an effect whose files are not known. */
  const unknownLeaves = new Set<number>();
  const unknown = (item: UnknownItem, leaf: number | undefined) => {
    unknowns.set(JSON.stringify([item.code, item.subject]), item);
    if (leaf !== undefined) unknownLeaves.add(leaf);
  };
  const addTree = (root: string, pathspec: string | undefined) => {
    const specs = trees.has(root) ? trees.get(root) : new Set<string>();
    if (specs === undefined || pathspec === undefined) trees.set(root, undefined);
    else trees.set(root, specs.add(pathspec));
  };
  const addDir = async (dir: string) => {
    const root = gitRoot(dir);
    const rel = root === undefined ? "" : relative(root, dir);
    if (root === undefined || (rel !== "" && (await isIgnored(root, rel)) !== false)) folders.add(dir);
    else addTree(root, rel || undefined);
  };
  const addWrite = async (effect: Effect) => {
    const target = effect.path ?? effect.dir;
    if (effect.possible) return unknown({ code: "possible", subject: target ?? effect.command }, effect.leaf);
    if (target === undefined || effect.unknownTarget) return unknown({ code: "no-target", subject: effect.command }, effect.leaf);
    // The analysis gives a relative target when the command's directory is not known: no directory to check.
    if (!isAbsolute(target)) return unknown({ code: "relative", subject: target }, undefined);
    // A delete of a symlink removes the link, not its target.
    const link = join(canonical(dirname(target)), basename(target));
    if (effect.mode === "delete" && lstatOrNone(link)?.isSymbolicLink()) paths.add(link);
    const real = canonical(target);
    const stat = lstatOrNone(real);
    if (stat?.isDirectory() || (stat === undefined && effect.dir !== undefined)) await addDir(real);
    else if (stat === undefined || stat.isFile()) paths.add(real);
    else unknown({ code: "special-file", subject: target }, undefined);
  };
  for (const effect of analysis.effects) {
    if (effect.kind === "read" || (effect.kind === "net" && effect.mode === "get")) continue;
    if (effect.kind === "write") await addWrite(effect);
    else unknown({ code: effect.kind === "net" ? "net-send" : effect.kind, subject: effect.command }, effect.leaf);
  }
  /** The directories whose git work tree is checked whole. */
  const wholeDirs = new Set<string>();
  for (const item of analysis.unknowns) {
    unknown({ code: item.code, subject: item.subject }, undefined);
    for (const cwd of item.cwds ?? []) wholeDirs.add(cwd);
  }
  for (const leaf of unknownLeaves) for (const cwd of analysis.leaves[leaf].cwds ?? []) wholeDirs.add(cwd);
  for (const dir of wholeDirs) {
    const root = gitRoot(canonical(dir));
    if (root !== undefined) addTree(root, undefined);
  }
  return {
    scope: {
      paths: [...paths],
      git: [...trees].map(([root, specs]) => (specs === undefined ? { root } : { root, pathspecs: [...specs] })),
      folders: [...folders],
    },
    unknowns: [...unknowns.values()],
  };
}
