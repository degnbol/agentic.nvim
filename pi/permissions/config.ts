/**
 * The user's permission config: `<pi agent dir>/agentic/permissions.json`,
 * with `rules` (see `rules/schema.ts`), which merge over the bundled rules,
 * and `options`. There is no project config: a cloned repository cannot add
 * rules.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import Type, { type Static } from "typebox";
import Value from "typebox/value";
import type { DecideOptions } from "./decide.ts";
import { rulesFrom } from "./rules/load.ts";
import type { Rules } from "./rules/schema.ts";

const Options = Type.Object(
  {
    tier: Type.Optional(
      Type.Union([Type.Literal("read_only"), Type.Literal("safe_write"), Type.Null()], {
        description: "The highest allow kind of shell rule that approves a command. `null` approves no shell command; deny and ask rules still apply.",
      }),
    ),
    approvedKinds: Type.Optional(
      Type.Array(Type.Union([Type.Literal("read"), Type.Literal("search"), Type.Literal("edit"), Type.Literal("write"), Type.Literal("execute"), Type.Literal("plan")]), {
        description: "Tool kinds that are approved whatever their paths.",
      }),
    ),
    defaultGrant: Type.Optional(
      Type.Array(Type.String(), {
        description:
          "Paths or globs granted at session start, as with `/grant`. `root` is the git root of the session's directory; `~`, `$VAR` and `${VAR}` expand, and a relative entry resolves against the session's directory. An entry that does not resolve is skipped.",
      }),
    ),
    tmpCleanup: Type.Optional(Type.Boolean({ description: "A shell command may delete an untracked scratch file that it wrote earlier." })),
    autoMode: Type.Optional(
      Type.Boolean({ description: "Apply Claude Code's auto mode verdict to a call that no rule decides and no ask rule matches." }),
    ),
  },
  { additionalProperties: false },
);

const ConfigFile = Type.Object({ rules: Type.Optional(Type.Unknown()), options: Type.Optional(Options) }, { additionalProperties: false });

/** The permission options. */
export type PermissionOptions = DecideOptions & {
  /** Scope inputs granted at session start. */
  defaultGrant: readonly string[];
};

/** The options of a config file with no `options`. */
export const DEFAULT_OPTIONS: PermissionOptions = {
  tier: "safe_write",
  approvedKinds: ["read", "search", "plan"],
  defaultGrant: ["/tmp", "$TMPDIR", ".", "root"],
  tmpCleanup: true,
  autoMode: true,
};

/** The loaded config. */
export type Config = { rules: Rules; options: PermissionOptions };

/**
 * The path of the config file.
 *
 * Args:
 *     agentDir: pi's agent directory.
 *
 * Returns:
 *     The absolute path.
 */
export function configPath(agentDir: string): string {
  return join(agentDir, "agentic", "permissions.json");
}

/** A file's version: mtime and size, or `missing`. */
function versionOf(path: string): string {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.mtimeNs}:${stat.size}` : "missing";
}

/** The parsed JSON of a file, or undefined when it does not exist. */
function readJson(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`);
  }
}

/** Options with every field of `options` set, the rest from the defaults. `tier: null` gives no tier. */
function withDefaults(options: Static<typeof Options>): PermissionOptions {
  const { tier, ...rest } = options;
  return { ...DEFAULT_OPTIONS, ...rest, ...(tier !== undefined ? { tier: tier ?? undefined } : {}) };
}

let cache: { bundled: unknown; key: string; config: Config } | undefined;

/**
 * Loads the config: the bundled rules with the file's `rules` merged over
 * them, and the file's options over the defaults. A missing file gives the
 * bundled rules and the default options. The config is kept until the file
 * changes.
 *
 * Args:
 *     bundled: The bundled rules, as parsed JSON.
 *     path: The config file.
 *
 * Returns:
 *     The config.
 *
 * Throws:
 *     When the file cannot be read or parsed, or holds invalid rules or options.
 */
export function loadConfig(bundled: unknown, path: string): Config {
  const key = `${path}:${versionOf(path)}`;
  if (cache?.bundled === bundled && cache?.key === key) return cache.config;
  const file = readJson(path) ?? {};
  if (!Value.Check(ConfigFile, file)) {
    const errors = Value.Errors(ConfigFile, file)
      .slice(0, 10)
      .map((e) => `${path}${e.instancePath}: ${e.message}`);
    throw new Error(`Invalid permission config:\n${errors.join("\n")}`);
  }
  const rules = rulesFrom(bundled, file.rules ?? {}, { bundled: "bundled rules", user: `${path} rules` });
  const config = { rules, options: withDefaults(file.options ?? {}) };
  cache = { bundled, key, config };
  return config;
}
