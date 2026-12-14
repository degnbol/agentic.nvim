// The trailers of the commits in the history of HEAD.
import { git } from "./paths.ts";

/** A commit with the values of one trailer key. */
export interface TrailerCommit {
  sha: string;
  /** The values of the trailer key, in message order. */
  values: string[];
  /** The shas that the `This reverts commit <sha>` lines of the message name. */
  reverts: string[];
}

const cache = new Map<string, { head: string; commits: TrailerCommit[] }>();

/** Returns `text` with the characters that are special in a regular expression escaped. */
function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns the commits in the history of HEAD that have trailer `key` or
 * revert a commit, newest first. A call for the same root and key at the
 * same HEAD returns the result of the first call.
 *
 * @param root A directory in a git work tree.
 * @param key The trailer key, matched without regard to case.
 *
 * @returns The commits; none when `root` is outside a work tree or HEAD has
 *          no commit.
 *
 * @throws {Error} When `git log` fails, or git cannot run, is killed, or
 *                 exceeds the output limit.
 */
export async function trailerCommits(root: string, key: string): Promise<TrailerCommit[]> {
  const head = (await git(root, ["rev-parse", "-q", "--verify", "HEAD"]))?.trim();
  if (!head) return [];
  const id = `${root}\0${key}`;
  const cached = cache.get(id);
  if (cached?.head === head) return cached.commits;
  // Fields are separated by 0x1f, values by 0x1e, commits by NUL (-z).
  const format = `%H%x1f%(trailers:key=${key},valueonly=true,separator=%x1e)%x1f%B`;
  const out = await git(root, ["log", "-z", "-i", "-E", `--grep=^${escapeRegex(key)}:`, "--grep=^This reverts commit ", `--format=${format}`, head]);
  if (out === undefined) throw new Error(`git log failed in ${root}`);
  const commits = out
    .split("\0")
    .filter(Boolean)
    .map((record): TrailerCommit => {
      const [sha, values, ...body] = record.split("\x1f");
      const reverts = [...body.join("\x1f").matchAll(/^This reverts commit ([0-9a-f]{40,64})\b/gm)].map((match) => match[1]);
      return { sha, values: values.split("\x1e").map((v) => v.trim()).filter(Boolean), reverts };
    });
  cache.set(id, { head, commits });
  return commits;
}
