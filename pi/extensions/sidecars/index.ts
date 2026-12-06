// Blocks the first edit or write of a file with the text of its editing
// sidecars (~/dotfiles/agents/skills/learn/references/editing-sidecars.md),
// once per active context. A sidecar longer than `injection.fileLimit` gets a
// pointer instead, and the edits stay blocked until the agent reads it.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { splitFrontmatter } from "../../lib/frontmatter.ts";
import { requireGuidance } from "../../lib/guidance.ts";
import { canonical, toolPath } from "../../lib/paths.ts";
import { expandOptions } from "../../lib/settings.ts";
import { registerGate } from "../../permissions/gate.ts";
import { sidecarsOf } from "./find.ts";

const CLAIM_TYPE = "sidecar-claim";

/** Whether the body of the markdown file is at most `fileLimit` characters. */
function fitsLimit(file: string, fileLimit: number): boolean {
  return splitFrontmatter(readFileSync(file, "utf8")).body.length <= fileLimit;
}

export default function (pi: ExtensionAPI) {
  registerGate(pi, async (event, ctx) => {
    if (event.toolName !== "edit" && event.toolName !== "write") return;
    const { path } = event.input as { path?: unknown };
    if (typeof path !== "string") return;
    // The inject extension reports the problem.
    const { problem: _, ...options } = expandOptions(pi.getSettings());
    const items = sidecarsOf(canonical(toolPath(path, ctx.cwd))).map((file) => ({
      file,
      header: `Sidecar: ${file}.`,
      inject: fitsLimit(file, options.fileLimit),
    }));
    const { reason } = await requireGuidance(pi, ctx, event.toolCallId, items, { ...options, claimType: CLAIM_TYPE });
    if (reason !== undefined) return { block: true, reason };
  });
}
