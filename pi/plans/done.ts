// The plan changes that commits record as done, each by its change key
// `<plan key>/<change id>`.
import { trailerCommits } from "../lib/git-trailers.ts";

/** The trailer key of a commit message line that records a plan change as done: `Plan-Change: <plan key>/<change id>`. */
export const PLAN_CHANGE_TRAILER = "Plan-Change";

/**
 * Returns the change keys that the {@link PLAN_CHANGE_TRAILER} trailers of
 * the commits in the history of HEAD of each root name. The values of a
 * reverted commit do not count, unless its revert is itself reverted.
 *
 * @param roots Directories in git work trees. A directory outside a work tree adds nothing.
 *
 * @returns The change keys, `<plan key>/<change id>`, as the trailer values give them.
 */
export async function doneChanges(roots: string[]): Promise<Set<string>> {
  const done = new Set<string>();
  for (const commits of await Promise.all([...new Set(roots)].map((root) => trailerCommits(root, PLAN_CHANGE_TRAILER)))) {
    // Newest first, so a revert is seen before the commit it reverts.
    const reverted = new Set<string>();
    for (const commit of commits) {
      if (reverted.has(commit.sha)) continue;
      for (const sha of commit.reverts) reverted.add(sha);
      for (const value of commit.values) done.add(value);
    }
  }
  return done;
}
