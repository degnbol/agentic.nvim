// Appends the `@path` and !`cmd` inclusions of a markdown file to the result
// of a read of it, and blocks a write or edit that adds a `@path` token that
// would include nothing or more than `injection.fileLimit`.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { applyEdits } from "../../lib/edits.ts";
import { addedTokens, expand, inScope, resolveInclusion, tokenTarget } from "../../lib/expand.ts";
import type { Token } from "../../lib/markdown-paths.ts";
import { registerGate } from "../../permissions/gate.ts";
import { expandOptions } from "../../lib/settings.ts";
import { canonical, toolPath } from "../../lib/paths.ts";

/**
 * Returns the text before and after an edit tool call. pi's edit tool also
 * matches with normalised line ends and whitespace, which `applyEdits` does
 * not. When an edit does not match exactly, the texts are the joined
 * `oldText` and `newText` values, without the rest of the file.
 *
 * Args:
 *     text: The file text.
 *     edits: The `edits` input of the edit tool.
 */
function editTexts(text: string, edits: { oldText: string; newText: string }[]): { before: string; after: string } {
  const before = text.replace(/\r\n/g, "\n");
  const after = applyEdits(before, edits);
  if (after !== undefined) return { before, after };
  return { before: edits.map((e) => e.oldText).join("\n"), after: edits.map((e) => e.newText).join("\n") };
}

/** Returns the real path of `path`, or undefined when it does not exist. */
function realOrUndefined(path: string): string | undefined {
  return existsSync(path) ? realpathSync(path) : undefined;
}

/**
 * Checks a path token that a write adds to a markdown file.
 *
 * Args:
 *     token: A path token.
 *     file: The canonical path of the markdown file.
 *     trustedDirs: The directories whose files are in every include scope.
 *     fileLimit: The size limit of one inclusion, in characters.
 *
 * Returns:
 *     `block`, why the token would include nothing or too much; `warn`, set
 *     when a bare path also names a file beside `file`.
 */
async function checkToken(token: Token, file: string, trustedDirs: string[], fileLimit: number): Promise<{ block?: string; warn?: string }> {
  const fileDir = dirname(file);
  const target = tokenTarget(token, fileDir)!;
  const real = realOrUndefined(target);
  const bare = !/^(\.{1,2}|~)?\//.test(token.path!);
  const beside = bare ? realOrUndefined(resolve(fileDir, token.path!)) : undefined;
  const fileRelative = `@./${token.raw.slice(1)}`;
  if (real === undefined) {
    const fix = beside ? `For the file beside this one, write ${fileRelative}.` : "For a file, fix the path. For other text, put it in a code span.";
    return { block: `${token.raw} names no file (${target}). ${fix}` };
  }
  if (!(await inScope(file, real, trustedDirs))) return { block: `${token.raw} is outside the include scope (${real}).` };
  const inclusion = resolveInclusion(token, fileDir);
  if (!inclusion) return { block: `${token.raw} includes nothing: ${real} has no such part, is a directory, or is not UTF-8 text.` };
  if (inclusion.text.length > fileLimit)
    return {
      block: `${token.raw}: ${inclusion.text.length} chars, more than injection.fileLimit (${fileLimit}). Include a part with a #L<a>-<b> or #<heading-slug> fragment.`,
    };
  if (beside && beside !== real) return { warn: `${token.raw} includes ${real}. For the file beside this one, write ${fileRelative}.` };
  return {};
}

/** Returns the text of `file`, or "" when it does not exist. */
function textOrEmpty(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw err;
  }
}

export default function (pi: ExtensionAPI) {
  let warned = false;

  /** Returns the expansion options of the settings. Notifies the user of a problem with them once per runtime. */
  function currentOptions(ctx: ExtensionContext) {
    const { problem, ...rest } = expandOptions(pi.getSettings());
    if (problem && !warned) ctx.ui.notify(problem, "warning");
    warned ||= problem !== undefined;
    return rest;
  }

  pi.on("tool_result", async (event, ctx) => {
    const input = event.input as { path?: unknown; offset?: unknown; limit?: unknown };
    if (event.toolName !== "read" || event.isError || typeof input.path !== "string" || extname(input.path) !== ".md") return;
    const first = typeof input.offset === "number" && input.offset > 0 ? input.offset : 1;
    const truncation = (event.details as { truncation?: { truncated: boolean; outputLines: number } } | undefined)?.truncation;
    const shown = truncation?.truncated ? truncation.outputLines : typeof input.limit === "number" ? input.limit : Infinity;
    const file = toolPath(input.path, ctx.cwd);
    // pi's read also tries Unicode variants of a path, which this resolution does not.
    if (!existsSync(file)) return;
    const text = await expand(file, { first, last: first + shown - 1 }, currentOptions(ctx));
    if (!text) return;
    return { content: [...event.content, { type: "text", text }], structuredContent: event.structuredContent };
  });

  registerGate(pi, async (event, ctx) => {
    if (event.toolName !== "write" && event.toolName !== "edit") return;
    const input = event.input as { path?: unknown; content?: unknown; edits?: unknown };
    if (typeof input.path !== "string" || extname(input.path) !== ".md") return;
    const file = canonical(toolPath(input.path, ctx.cwd));
    const text = textOrEmpty(file);
    let before = text;
    let after: string;
    if (event.toolName === "write" && typeof input.content === "string") after = input.content;
    else if (event.toolName === "edit" && Array.isArray(input.edits)) ({ before, after } = editTexts(text, input.edits));
    else return;
    const { trustedDirs, fileLimit } = currentOptions(ctx);
    const checks = await Promise.all(addedTokens(before, after).map((t) => checkToken(t, file, trustedDirs, fileLimit)));
    const blocks = checks.flatMap((c) => (c.block ? [c.block] : []));
    const warnings = checks.flatMap((c) => (c.warn ? [c.warn] : []));
    if (blocks.length) return { block: true, reason: [...blocks, ...warnings].join("\n") };
    if (warnings.length) pi.sendMessage({ customType: "inject", content: warnings.join("\n"), display: true }, { deliverAs: "steer" });
  });
}
