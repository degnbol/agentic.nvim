import { readFileSync } from "node:fs";
import Value from "typebox/value";
import { type Command, type Commands, CommandsFile, type EffectItem, NET_MODES, type Pattern, WRITE_MODES } from "./schema.ts";

type CommandsValue = Record<string, Command | null>;

/** The gate keys of the old rule format, which `calls` and `effects` replace. */
const OLD_KEYS = ["read_only", "safe_write", "ask", "deny"];

/**
 * Validates one layer of command data and normalises it: option identifiers
 * lose their leading dashes, so `--exec`, `-exec` and `exec` are one
 * identifier.
 *
 * @param value One layer, as parsed JSON.
 * @param source The layer's name in error messages.
 *
 * @throws When the value is not valid command data: an old gate key, the
 *         first ten schema defects, or every other defect, each with its place.
 */
function parseLayer(value: unknown, source: string): CommandsValue {
  const old = Object.entries(value !== null && typeof value === "object" ? value : {}).flatMap(([name, entry]) =>
    OLD_KEYS.filter((k) => entry !== null && typeof entry === "object" && k in entry).map((k) => `${source}/${name}/${k}`),
  );
  if (old.length > 0) {
    throw new Error(
      `Invalid command data:\n${old.join("\n")}: gate keys are gone; \`calls\` lists the calls that the data describe and \`effects\` what they do (the policy decides)`,
    );
  }
  if (!Value.Check(CommandsFile, value)) {
    const errors = Value.Errors(CommandsFile, value)
      .filter((e) => !/must be null|anyOf/.test(e.message))
      .slice(0, 10)
      .map((e) => `${source}${e.instancePath}: ${e.message}`);
    throw new Error(`Invalid command data:\n${errors.join("\n")}`);
  }
  const errors = Object.entries(value).flatMap(([name, entry]) => (entry ? entryDefects(name, entry).map((d) => `${source}/${name}${d}`) : []));
  if (errors.length) throw new Error(`Invalid command data:\n${errors.join("\n")}`);
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, entry && normaliseEntry(entry)]));
}

/** The defects of an effect that the schema does not state, each as `<place>: <defect>`. */
function effectDefects(item: EffectItem, at: string): string[] {
  const defects: string[] = [];
  const writeMode = (WRITE_MODES as readonly string[]).includes(item.mode ?? "");
  const netMode = (NET_MODES as readonly string[]).includes(item.mode ?? "");
  if (item.kind === "write" && !writeMode) defects.push(`${at}: a write needs a write mode (truncate, append, modify, delete, format)`);
  if (item.kind === "net" && !netMode) defects.push(`${at}: a net effect needs mode get or send`);
  if (item.kind !== "write" && item.kind !== "net" && item.mode !== undefined) defects.push(`${at}: a ${item.kind} effect takes no mode`);
  if ((item.kind === "run" || item.kind === "sys") && item.targets) defects.push(`${at}: a ${item.kind} effect takes no targets`);
  if (item.inPlace && item.kind !== "write") defects.push(`${at}: only a write takes inPlace`);
  if (item.fromInput && item.kind !== "write") defects.push(`${at}: only a write takes fromInput`);
  return defects;
}

/** The defects of an entry that the schema does not state, each as `<place>: <defect>`. */
function entryDefects(name: string, entry: Command): string[] {
  const defects: string[] = [];
  if (name === "*" && (entry.arity || entry.effects || entry.runs)) defects.push(": the * entry takes only calls");
  // An empty `unless` pattern holds always, so its pattern never holds: a mistake.
  const emptyUnless = (pattern: Pattern, at: string): void =>
    (pattern.unless ?? []).forEach((u, j) => {
      if (Object.keys(u).length === 0) defects.push(`${at}/unless/${j}: an empty unless pattern cancels its pattern`);
      emptyUnless(u, `${at}/unless/${j}`);
    });
  for (const [i, p] of (entry.calls ?? []).entries()) emptyUnless(p, `/calls/${i}`);
  for (const [i, item] of (entry.effects ?? []).entries()) {
    if (item.when) emptyUnless(item.when, `/effects/${i}/when`);
    defects.push(...effectDefects(item, `/effects/${i}`));
  }
  (entry.runs ?? []).forEach((item, i) => {
    if (item.path.startsWith("/")) defects.push(`/runs/${i}: the path must be relative`);
    if (item.path.slice(0, Math.max(0, item.path.lastIndexOf("/"))).includes("*")) {
      defects.push(`/runs/${i}: only the last segment of the path may hold *`);
    }
    if ((item.keys || item.except_keys) && !item.format) defects.push(`/runs/${i}: keys and except_keys need a format`);
  });
  return defects;
}

const dashless = (ids: string[]) => ids.map((id) => id.replace(/^-+/, ""));

function normalisePattern(pattern: Pattern): Pattern {
  const p = { ...pattern };
  if (p.options) p.options = dashless(p.options);
  if (p.leading_options) p.leading_options = dashless(p.leading_options);
  if (p.options_after) p.options_after = { ...p.options_after, options: dashless(p.options_after.options) };
  if (p.option_values) p.option_values = { ...p.option_values, options: dashless(p.option_values.options) };
  if (p.unless) p.unless = p.unless.map(normalisePattern);
  return p;
}

function normaliseEntry(entry: Command): Command {
  const out: Command = { ...entry };
  if (entry.calls) out.calls = entry.calls.map(normalisePattern);
  if (entry.effects) {
    out.effects = entry.effects.map((item) => ({
      ...item,
      ...(item.when ? { when: normalisePattern(item.when) } : {}),
      ...(item.targets ? { targets: { ...item.targets, ...(item.targets.options ? { options: dashless(item.targets.options) } : {}) } } : {}),
    }));
  }
  return out;
}

/**
 * Builds the command data from the bundled layer and a user layer. A user
 * entry merges over the bundled one: its `calls` and `effects` replace the
 * bundled ones, an `arity` scope it gives replaces the bundled scope, its
 * `runs` items add to the bundled ones, and `null` removes the entry.
 *
 * @param bundled The bundled command data, as parsed JSON.
 * @param user The user's command data, as parsed JSON.
 * @param sources The names of the two layers in errors.
 *
 * @returns The command data.
 *
 * @throws When a layer is not valid command data.
 */
export function commandsFrom(bundled: unknown, user: unknown = {}, sources = { bundled: "bundled command data", user: "user command data" }): Commands {
  const commands = new Map<string, Command>();
  for (const [name, entry] of Object.entries(parseLayer(bundled, sources.bundled))) {
    if (entry) commands.set(name, entry);
  }
  for (const [name, entry] of Object.entries(parseLayer(user, sources.user))) {
    if (!entry) {
      commands.delete(name);
      continue;
    }
    const base = commands.get(name) ?? {};
    const merged: Command = { ...base };
    if (entry.calls) merged.calls = entry.calls;
    if (entry.effects) merged.effects = entry.effects;
    if (entry.arity) merged.arity = { ...base.arity, ...entry.arity };
    if (entry.runs) merged.runs = [...(base.runs ?? []), ...entry.runs];
    commands.set(name, merged);
  }
  return commands;
}

/**
 * Loads the bundled command data with the user's file merged over them
 * (`commandsFrom`). A missing user file is no user data; a user file that
 * cannot be read, parsed or validated is left out, with its errors.
 *
 * @param bundled The bundled command data, as parsed JSON.
 * @param userPath The user's command data file, a JSON object.
 *
 * @returns The command data, and the errors of the user file: none when it
 *          loads or is missing.
 *
 * @throws When the bundled data are not valid command data.
 */
export function loadCommands(bundled: unknown, userPath?: string): { commands: Commands; userErrors: string[] } {
  let user: unknown = {};
  try {
    user = userPath === undefined ? {} : JSON.parse(readFileSync(userPath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { commands: commandsFrom(bundled), userErrors: [`${userPath}: ${(error as Error).message}`] };
  }
  try {
    return { commands: commandsFrom(bundled, user, { bundled: "bundled command data", user: userPath ?? "user command data" }), userErrors: [] };
  } catch (error) {
    // When the bundled layer is the invalid one, it throws again here.
    return { commands: commandsFrom(bundled), userErrors: [(error as Error).message] };
  }
}
