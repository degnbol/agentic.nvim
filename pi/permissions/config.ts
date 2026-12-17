/**
 * The user's permission config, in `<pi agent dir>/agentic/`:
 * `permissions.json` holds `policy` (see `policy.ts`), whose rules come
 * before the default rules, and `options`; `commands.json` holds command
 * data (see `rules/schema.ts`), which merge over the bundled data. There is
 * no project config: a cloned repository cannot add rules or data.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Type, { type Static } from "typebox";
import Value from "typebox/value";
import type { DecideOptions } from "./decide.ts";
import { DEFAULT_POLICY, type PolicyRule, PolicyRules } from "./policy.ts";
import { commandsFrom } from "./rules/load.ts";
import type { Commands } from "./rules/schema.ts";
import { fileVersion } from "../lib/file-version.ts";

const Options = Type.Object(
  {
    defaultGrant: Type.Optional(
      Type.Array(Type.String(), {
        description:
          "Paths or globs granted at session start, as with `/grant`. `root` is the git root of the session's directory; `~`, `$VAR` and `${VAR}` expand, and a relative entry resolves against the session's directory. An entry that does not resolve is skipped.",
      }),
    ),
    classifier: Type.Optional(
      Type.Boolean({ description: "Apply a classifier's verdict to a call that no rule decides and no policy rule asks about. The classifier is Claude Code's auto mode, through pi-claude-bridge." }),
    ),
  },
  { additionalProperties: false },
);

const ConfigFile = Type.Object({ policy: Type.Optional(PolicyRules), options: Type.Optional(Options) }, { additionalProperties: false });

/** Keys that the config no longer takes, with where their meaning went. */
const MOVED: Record<string, string> = {
  rules: "command data are in agentic/commands.json, as `calls` and `effects`; verdicts are `policy` rules",
  commands: "command data are in agentic/commands.json",
  "options/tier": "`policy` rules decide what each effect may do",
  "options/tmpCleanup": "a `policy` rule for `write/delete` decides scratch deletes",
  "options/approvedKinds": "tool calls meet the `policy` rules by their effects",
};

/** The permission options besides the policy. */
export type PermissionOptions = Omit<DecideOptions, "policy"> & {
  /** Scope inputs granted at session start. */
  defaultGrant: readonly string[];
};

/** The options of a config file with no `options`. */
export const DEFAULT_OPTIONS: PermissionOptions = {
  defaultGrant: ["/tmp", "$TMPDIR", ".", "root"],
  classifier: true,
};

/** The loaded config. */
export type Config = {
  commands: Commands;
  /** The user's policy rules, then the default rules. */
  policy: readonly PolicyRule[];
  options: PermissionOptions;
};

/**
 * The path of the config file.
 *
 * @param agentDir pi's agent directory.
 *
 * @returns The absolute path.
 */
export function configPath(agentDir: string): string {
  return join(agentDir, "agentic", "permissions.json");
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

/**
 * The moved keys that a config file holds, each with where its meaning went.
 *
 * @param file The config file, as parsed JSON.
 * @param path The config file's path, the prefix of each line.
 *
 * @returns One line per moved key: `<path>/<key>: <note>`.
 */
function movedKeys(file: unknown, path: string): string[] {
  const record = (v: unknown) => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});
  const options = record(record(file).options);
  return Object.entries(MOVED).flatMap(([key, note]) => {
    const [head, name] = key.split("/");
    const present = name === undefined ? head! in record(file) : name in options;
    return present ? [`${path}/${key}: ${note}`] : [];
  });
}

let cache: { bundled: unknown; key: string; config: Config } | undefined;

/**
 * Loads the config: the bundled command data with the user's
 * `commands.json` (beside the config file) merged over them, the file's
 * policy rules before the default rules, and the file's options over the
 * defaults. A missing file gives none of its part. The config is kept until
 * a file changes.
 *
 * @param bundled The bundled command data, as parsed JSON.
 * @param path The config file.
 *
 * @returns The config.
 *
 * @throws When a file cannot be read or parsed, or holds invalid or moved
 *         keys, policy rules, options or command data.
 */
export function loadConfig(bundled: unknown, path: string): Config {
  const commandsPath = join(dirname(path), "commands.json");
  const key = `${path}:${fileVersion(path)}:${fileVersion(commandsPath)}`;
  if (cache?.bundled === bundled && cache?.key === key) return cache.config;
  const file = readJson(path) ?? {};
  const moved = movedKeys(file, path);
  if (moved.length > 0) throw new Error(`Invalid permission config:\n${moved.join("\n")}`);
  if (!Value.Check(ConfigFile, file)) {
    const errors = Value.Errors(ConfigFile, file)
      .slice(0, 10)
      .map((e) => `${path}${e.instancePath}: ${e.message}`);
    throw new Error(`Invalid permission config:\n${errors.join("\n")}`);
  }
  const commands = commandsFrom(bundled, readJson(commandsPath) ?? {}, { bundled: "bundled command data", user: commandsPath });
  const options: Static<typeof Options> = file.options ?? {};
  const config = { commands, policy: [...(file.policy ?? []), ...DEFAULT_POLICY], options: { ...DEFAULT_OPTIONS, ...options } };
  cache = { bundled, key, config };
  return config;
}
