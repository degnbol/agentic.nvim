// Guidance files that an edit needs: their text in the block of the first
// edit, claimed once per active context, or a pointer until they are read.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { claim, claimOf, readPaths, sameMessage } from "./claims.ts";
import { expand, type ExpandOptions } from "./expand.ts";
import { splitFrontmatter } from "./frontmatter.ts";

/** A guidance file that an edit needs. */
export interface Guidance {
  /** The canonical path of the file. */
  file: string;
  /** The line that names the file, before its text or as its pointer. */
  header: string;
  /** Whether the block holds the file's text. Else the block points to the file. */
  inject: boolean;
}

/** The last paragraph of a block reason of `requireGuidance`: what the agent does next. */
export const NEXT_STEP = "Change the edit where it does not comply with this guidance, then send the edit again.";

/** Returns the claim key of a guidance file. */
function claimKey(file: string): string {
  return `inject:${file}`;
}

/**
 * Returns the guidance text of a markdown file: its body without
 * frontmatter, then the expansion of its inclusions. Body and included text
 * together are at most `opts.totalLimit` characters.
 *
 * @param file The markdown file.
 * @param opts The trusted directories and the size limits.
 *
 * @throws {Error} When `file` cannot be read.
 */
export async function guidanceText(file: string, opts: ExpandOptions): Promise<string> {
  const { body } = splitFrontmatter(readFileSync(file, "utf8"));
  const expansion = await expand(file, { first: 1, last: Infinity }, { ...opts, totalLimit: opts.totalLimit - body.length });
  return [body.trimEnd(), expansion].filter(Boolean).join("\n\n");
}

/**
 * Whether a tool call claimed the text of a guidance file in the active
 * context.
 *
 * @param ctx The handler context.
 * @param claimType The custom entry type of the claims.
 * @param file The canonical path of the guidance file.
 */
export function guidanceClaimed(ctx: ExtensionContext, claimType: string, file: string): boolean {
  return claimOf(ctx, claimType, claimKey(file)) !== undefined;
}

/**
 * Returns the block reason of an edit that needs the guidance files `items`,
 * and claims the injected files for the edit call. A file that the active
 * context read passes. Else, a file:
 * - without `inject` gets a pointer: `<header>` and to read the file.
 * - with `inject` and no claim gets `<header>`, then its text, and a claim.
 * - with `inject` and a claim by a call of the same assistant message gets a
 *   pointer to the block of that call.
 * - with `inject` and a claim by an earlier message passes.
 *
 * The claims are made after all texts are built, so a text that fails to
 * build leaves no claim.
 *
 * @param pi The extension API.
 * @param ctx The handler context.
 * @param toolCallId The id of the edit call.
 * @param items The guidance files.
 * @param opts The expansion options of the texts, and the custom entry type
 *             of the claims.
 *
 * @returns `reason`: the texts, then the pointers, in item order, then
 *          `NEXT_STEP`, or
 *          undefined when every file passes. `blocked`: the files that do
 *          not pass.
 * @throws {Error} When a text fails to build.
 */
export async function requireGuidance(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  toolCallId: string,
  items: Guidance[],
  opts: ExpandOptions & { claimType: string },
): Promise<{ reason?: string; blocked: string[] }> {
  const { claimType, ...expandOpts } = opts;
  const read = readPaths(ctx);
  const blocked: string[] = [];
  const injected: Guidance[] = [];
  const pointers: string[] = [];
  for (const g of items.filter((g) => !read.has(g.file))) {
    const claimer = g.inject ? claimOf(ctx, claimType, claimKey(g.file)) : undefined;
    if (!g.inject) pointers.push(`${g.header} Read it.`);
    else if (claimer === undefined) injected.push(g);
    else if (sameMessage(ctx, claimer, toolCallId))
      pointers.push(`The guidance of \`${g.file}\` is in the block of a sibling call.`);
    else continue;
    blocked.push(g.file);
  }
  const texts = await Promise.all(injected.map(async (g) => `${g.header}\n${await guidanceText(g.file, expandOpts)}`));
  for (const g of injected) claim(pi, claimType, claimKey(g.file), toolCallId);
  if (blocked.length === 0) return { blocked };
  const reason = [...texts, pointers.join("\n"), NEXT_STEP].filter(Boolean).join("\n\n");
  return { reason, blocked };
}
