// AST guards on the result of an edit or write: the rules of the ast-grep
// configs that the setting `guards.astGrepConfigs` lists. A finding is
// appended to the tool result once per rule of each config in the active
// context; it cannot
// block, as the file is already written.
//
// Rule metadata narrows the files a rule applies to, beyond ast-grep's
// language and `files` keys:
// - `when: { shebang, files }`: the rule applies when line 1 is a shebang
//   that the regex `shebang` matches, or the file name matches a glob of
//   `files`.
// - `skipPaths`: the rule does not apply to a canonical path that matches one
//   of these globs.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { basename, matchesGlob } from "node:path";
import { claim, claimOf } from "../../lib/claims.ts";
import { changedLines } from "../../lib/patch.ts";
import { canonical, toolPath } from "../../lib/paths.ts";
import { settingPaths } from "../../lib/settings.ts";

const CLAIM_TYPE = "ast-guards";
const SCAN_TIMEOUT_MS = 10_000;

/** The metadata keys of a rule that this extension reads. */
interface Metadata {
  when?: { shebang?: string; files?: string[] };
  skipPaths?: string[];
}

/** A match of `ast-grep scan --json --include-metadata`. */
interface Match {
  ruleId: string;
  message: string;
  /** 0-based lines. */
  range: { start: { line: number }; end: { line: number } };
  metadata: Metadata | null;
}

/** The lines on which one rule matched. */
interface Finding {
  /** The claim key: the config path and the rule id. */
  key: string;
  ruleId: string;
  message: string;
  /** 1-based line numbers, ascending. */
  lines: number[];
}

/**
 * Whether a rule with `metadata` applies to a file.
 *
 * @param metadata The rule's metadata.
 * @param file The canonical path of the file.
 * @param text The file's content.
 *
 * @throws {SyntaxError} `when.shebang` is not a valid regex and the file
 *                       starts with `#!`.
 */
function applies(metadata: Metadata | null, file: string, text: string): boolean {
  const { when, skipPaths = [] } = metadata ?? {};
  if (skipPaths.some((glob) => matchesGlob(file, glob))) return false;
  if (when === undefined) return true;
  const first = text.split("\n", 1)[0];
  const shebang = when.shebang !== undefined && first.startsWith("#!") && new RegExp(when.shebang).test(first);
  return shebang || (when.files ?? []).some((glob) => matchesGlob(basename(file), glob));
}

/**
 * Groups line findings by key.
 *
 * @param hits One entry per finding; `line` is 1-based.
 *
 * @returns One finding per key, in the order of each key's first hit.
 */
function byRule(hits: { key: string; ruleId: string; message: string; line: number }[]): Finding[] {
  const rules = new Map<string, Finding>();
  for (const { key, ruleId, message, line } of hits) {
    if (!rules.has(key)) rules.set(key, { key, ruleId, message, lines: [] });
    const finding = rules.get(key) as Finding;
    if (!finding.lines.includes(line)) finding.lines.push(line);
  }
  for (const finding of rules.values()) finding.lines.sort((a, b) => a - b);
  return [...rules.values()];
}

/** The text block of findings on `file`. */
function report(file: string, findings: Finding[]): string {
  const items = findings.map(({ ruleId, message, lines }) => `- \`${ruleId}\`, line${lines.length > 1 ? "s" : ""} ${lines.join(", ")}: ${message}`);
  return [`AST guards on ${file}:`, ...items].join("\n");
}

export default function guards(pi: ExtensionAPI) {
  let notified = false;

  pi.on("session_start", () => {
    notified = false;
  });

  /** Shows `text` as a warning if no warning has shown in this session, else does nothing. */
  function warn(ctx: ExtensionContext, text: string): void {
    if (notified) return;
    notified = true;
    ctx.ui.notify(`guards: ${text}`, "warning");
  }

  /**
   * Runs the rules of the ast-grep config `config` on `file`. A failure
   * that is not an abort warns.
   *
   * @param ctx Gives the abort signal and shows the warning.
   *
   * @returns The matches, or undefined when the scan fails.
   */
  async function scan(config: string, file: string, ctx: ExtensionContext): Promise<Match[] | undefined> {
    const args = ["scan", "-c", config, "--custom-languages", "allow", "--include-metadata", "--json=compact", file];
    const result = await pi.exec("ast-grep", args, { signal: ctx.signal, timeout: SCAN_TIMEOUT_MS });
    let matches: Match[] | undefined;
    try {
      // Exit 1: a finding of a rule with severity error.
      if (result.code === 0 || result.code === 1) matches = JSON.parse(result.stdout) as Match[];
    } catch {}
    if (matches === undefined && !ctx.signal?.aborted)
      warn(ctx, `ast-grep scan with ${config} failed (exit ${result.code}): ${result.stderr.trim().split("\n")[0]}`);
    return matches;
  }

  pi.on("tool_result", async (event, ctx) => {
    if ((event.toolName !== "edit" && event.toolName !== "write") || event.isError) return;
    const input = event.input as { path?: unknown };
    if (typeof input.path !== "string") return;
    const configs = settingPaths((pi.getSettings() as { guards?: { astGrepConfigs?: unknown } }).guards?.astGrepConfigs);
    if (configs === undefined) return warn(ctx, "guards.astGrepConfigs must be a list of absolute or ~/ paths.");
    if (!configs.length) return;
    const file = canonical(toolPath(input.path, ctx.cwd));
    const text = readFileSync(file, "utf8");
    const patch = (event.details as { patch?: unknown } | undefined)?.patch;
    const lines = event.toolName === "write" ? new Set(text.split("\n").map((_, i) => i + 1)) : changedLines(typeof patch === "string" ? patch : "");
    if (!lines.size) return;
    const hits: { key: string; ruleId: string; message: string; line: number }[] = [];
    for (const config of configs) {
      for (const { ruleId, message, range, metadata } of (await scan(config, file, ctx)) ?? []) {
        let applied: boolean;
        try {
          applied = applies(metadata, file, text);
        } catch (error) {
          warn(ctx, `rule ${ruleId} of ${config}: ${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        if (!applied) continue;
        const touched = Array.from({ length: range.end.line - range.start.line + 1 }, (_, i) => range.start.line + i + 1).find((l) => lines.has(l));
        if (touched !== undefined) hits.push({ key: `${config}:${ruleId}`, ruleId, message, line: touched });
      }
    }
    const fresh = byRule(hits).filter((f) => claimOf(ctx, CLAIM_TYPE, f.key) === undefined);
    if (!fresh.length) return;
    for (const f of fresh) claim(pi, CLAIM_TYPE, f.key, event.toolCallId);
    return { content: [...event.content, { type: "text", text: report(file, fresh) }], structuredContent: event.structuredContent };
  });
}
