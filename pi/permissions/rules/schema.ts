/**
 * The permission rules: per command, gates that allow, ask about or deny a
 * shell command, and facts about how the command reads its words.
 *
 * Classify a command by its effect without redirects. A command that only
 * prints to stdout is `read_only`: a pipe or redirect that writes is checked
 * apart from these rules. A command that changes files or runs code as its normal action is
 * `safe_write`, with the options or subcommands that write elsewhere or run
 * other code as `ask` or `deny` gates, or as `effects` when the call names
 * the path written. An option in none of these is approved with its
 * command, and the path it writes is never checked against the path grants.
 *
 * Effects. An entry's `effects` state the files a call writes, and how:
 * `truncate` replaces the content, `append` adds to it, `modify` changes it
 * in place or in a way not known, `delete` removes the file. An effect
 * applies when its `when` gate holds in some parse, or always without one.
 * Its targets are the values of listed options and the positionals that a
 * selector picks. A target that is not known before the call runs leaves
 * the call to a prompt or the classifier.
 *
 * Words. The matcher sees a command's words after quote removal, without
 * redirects and assignments. A dash word (`-x`, `-abc`, `--name[=v]`) is an
 * option. `--` ends the options, or is the value of the option before it. A
 * word whose value is only known when it runs is dynamic.
 *
 * Parses. An option of unknown arity may take the next word as its value or
 * take none, so one command has several parses. `arity` hints cut them.
 * - `read_only` and `safe_write` gates hold when they match in every parse.
 *   A dynamic word matches nothing.
 * - `ask` gates hold when they match in some parse. A dynamic word matches
 *   anything it could expand to.
 * - `deny` gates reject when they match in every parse, and ask when they
 *   match in some parse only.
 * - A bundled ask or deny gate that matches in some parse only leaves the
 *   call to the classifier verdict, when it is on; a user gate prompts.
 * - An `unless` gate uses the opposite quantifier of its parent gate: it
 *   cancels an ask or deny gate when it holds in every parse, and an allow
 *   gate when it holds in some parse.
 *
 * Options in a gate are dashless identifiers: a letter for a short option
 * (`o`, also inside a cluster `-uo`), a name for a long option (`output`).
 * A one-dash `-name=v` also carries `name`, as Go's flags read it. An ask or
 * deny gate also matches an abbreviation (`--out`). An allow gate
 * matches only the exact identifier of a word that is an option in every
 * parse. Globs match a whole word: `*` matches any characters, `/` included,
 * and every other character matches itself.
 */
import Type, { type Static } from "typebox";

const Strings = (description: string) => Type.Array(Type.String(), { description });
/** A gate field: a list with at least one element. An empty list would match nothing or everything. */
const GateList = (description: string) => Type.Array(Type.String(), { minItems: 1, description });

/** An option identifier: a letter or a name, with or without its dashes. */
const Identifier = Type.String({ pattern: "^-{0,2}[^\\s=-][^\\s=]*$" });
const Identifiers = (description: string) => Type.Array(Identifier, { minItems: 1, description });

const OptionValues = Type.Object(
  {
    options: Identifiers("Identifiers, one group."),
    values: Type.Array(Type.String(), { minItems: 1, description: "Globs that each value must match." }),
  },
  {
    additionalProperties: false,
    description:
      "Some listed option occurs, and every occurrence of a listed option has a value that matches a glob. The options are one group: `-X GET --method POST` fails `{ options: [X, method], values: [GET] }`.",
  },
);

const OptionsAfter = Type.Object(
  {
    positionals: Type.Array(Type.String(), { minItems: 1, description: "Globs." }),
    options: Identifiers("Identifiers."),
  },
  {
    additionalProperties: false,
    description:
      "A listed option occurs after a positional that matches a glob, as mlr's `-f` loads code after `put` and names fields after `sort`.",
  },
);

/** The fields of every gate. Present fields must all hold. Identifiers in one list are alternatives. */
const plainFields = {
  options: Type.Optional(Identifiers("Identifiers. A listed option occurs anywhere in the command.")),
  leading_options: Type.Optional(
    Identifiers(
      "Identifiers. A listed option occurs before the first positional, where its danger is position-specific: git's leading `-c x=y` runs code, a later `-c` does not.",
    ),
  ),
  positionals: Type.Optional(GateList("Globs, one per positional, matched in order from the first positional. Later positionals are free.")),
  any_positionals: Type.Optional(GateList("Globs. A positional at any place matches one of them.")),
  bundle: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 1 }), {
      minItems: 1,
      description:
        "Letters. The first word has no dash and holds a listed letter: an old-style option bundle (`tar tf`, `ps aux`, `ar rcs`).",
    }),
  ),
  options_after: Type.Optional(OptionsAfter),
};

const Gates = Type.Cyclic(
  {
    Gate: Type.Object(
      {
        ...plainFields,
        unless: Type.Optional(Type.Array(Type.Ref("Gate"), { description: "The gate holds only when none of these holds." })),
        option_values: Type.Optional(OptionValues),
      },
      { additionalProperties: false },
    ),
  },
  "Gate",
);

/** A gate without `unless` or `option_values`. A deny rejects with no prompt, so it stays a plain match: a dynamic word fails a universal `unless`, so a deny gate with one would hold whatever the word is. */
const DenyGate = Type.Object(plainFields, { additionalProperties: false });

/** A token of an arity hint: `-x` (a letter, also inside a cluster), `--name`, or `-name` (a long option with one dash, as find's `-delete`). */
const ArityToken = Type.String({ pattern: "^(-[^-\\s]|--[^=\\s]+|-[^-=\\s][^=\\s]+)$" });

const ArityScope = Type.Object(
  {
    takers: Type.Optional(Type.Array(ArityToken, { description: "Options that take the next word as their value." })),
    booleans: Type.Optional(Type.Array(ArityToken, { description: "Options that take no value." })),
    takers_if: Type.Optional(
      Type.Record(ArityToken, Type.Array(Type.String(), { minItems: 1 }), {
        additionalProperties: false,
        description:
          "Options that take the next word as their value only when it matches a glob, and none otherwise; in a cluster the rest is the value. BSD sed's `-i ''` and `-i .bak` take a suffix, GNU sed's `-i s/a/b/` takes none.",
      }),
    ),
  },
  { additionalProperties: false },
);

const Arity = Type.Record(Type.String(), ArityScope, {
  description:
    'Arity hints per scope: `""` before the first positional, a literal first positional (`config`) after it, `"*"` every scope. A hint outside `""` also says that the command reads the token as an option after a positional. A token hinted as two different kinds is read as unhinted.',
});

const PositionalSelector = Type.String({
  pattern: "^(--|-?[1-9][0-9]*|[1-9][0-9]*\\.\\.|\\.\\.-[1-9][0-9]*)$",
  description:
    "Positionals counted from 1 after the literal positionals of `when`: `N` the Nth, `N..` the Nth and later, `-N` the Nth from the end, `..-N` all up to the Nth from the end, `--` all after a `--` that ends the options.",
});

const EffectItem = Type.Object(
  {
    when: Type.Optional(Type.Ref("Gate")),
    kind: Type.Literal("write"),
    mode: Type.Enum(["truncate", "append", "modify", "delete"]),
    targets: Type.Object(
      {
        options: Type.Optional(Identifiers("Identifiers whose values are targets.")),
        positionals: Type.Optional(PositionalSelector),
      },
      { additionalProperties: false, minProperties: 1, description: "At least one of the fields." },
    ),
    not_files: Type.Optional(Strings("Target globs that name no file (`-`, `/dev/null`).")),
    opaque: Type.Optional(Strings("Target globs that hide the path written (`#1`, `%output{f}`). Checked before `not_files`.")),
  },
  { additionalProperties: false, description: "Files that a call writes." },
);

const RunsItem = Type.Object(
  {
    path: Type.String({ minLength: 1, description: "Glob relative to the anchor. Only its last segment may hold `*`." }),
    format: Type.Optional(Type.Enum(["toml", "ini", "json"], { description: "Needed by `keys` and `except_keys`." })),
    anchor: Type.Optional(
      Type.Enum(["cwd", "operand"], {
        description:
          "`operand`: the one argument that is a directory; with none, several, or a dynamic word, the item matches. Default `cwd`.",
      }),
    ),
    up: Type.Optional(Type.Boolean({ description: "Also every parent of the anchor." })),
    keys: Type.Optional(Strings("Dotted key paths, `*` matching one segment.")),
    except_keys: Type.Optional(Strings("Dotted key paths, `*` matching one segment.")),
  },
  {
    additionalProperties: false,
    description:
      "A config file that may make the command load code. It matches when it exists and holds a key under one of `keys`, or one under none of `except_keys`. With neither, existing is enough. A file the format cannot read matches.",
  },
);

export const Entry = Type.Object(
  {
    read_only: Type.Optional(Type.Array(Type.Ref("Gate"), { description: "Approve at the read_only and safe_write tiers." })),
    safe_write: Type.Optional(Type.Array(Type.Ref("Gate"), { description: "Approve at the safe_write tier." })),
    ask: Type.Optional(Type.Array(Type.Ref("Gate"), { description: "Prompt the user." })),
    deny: Type.Optional(Type.Array(DenyGate, { description: "Reject with no prompt when every parse matches, else prompt." })),
    arity: Type.Optional(Arity),
    effects: Type.Optional(Type.Array(EffectItem)),
    runs: Type.Optional(Type.Array(RunsItem, { description: "A match withholds the allow gates." })),
  },
  { additionalProperties: false },
);

/**
 * Entries by command name, the name after a system bin directory is removed.
 * The `*` entry applies to every command, but its allow gates not to a
 * command named by a path (`./deploy.sh`), which may not parse options. It
 * takes no `arity` or `effects`: an unknown command's options are unknown. A
 * user's `null` removes a bundled entry.
 */
export const RulesFile = Type.Cyclic(
  {
    Gate: Gates.$defs.Gate,
    Entry,
    Rules: Type.Record(Type.String(), Type.Union([Type.Ref("Entry"), Type.Null()])),
  },
  "Rules",
);

export type Gate = Static<typeof Gates>;
export type DenyGate = Static<typeof DenyGate>;
export type Entry = Static<typeof RulesFile>[string] & object;
export type Arity = NonNullable<Entry["arity"]>;
export type EffectItem = NonNullable<Entry["effects"]>[number];
/** How a write changes a file. */
export type WriteMode = EffectItem["mode"];
export type RunsItem = Static<typeof RunsItem>;
export type OptionValues = Static<typeof OptionValues>;

/** A gate kind of an entry. */
export type GateKind = "read_only" | "safe_write" | "ask" | "deny";

/** The loaded rules: per command name, its entry and the gate kinds that the user rules gave. */
export type Rules = ReadonlyMap<string, { entry: Entry; userKinds: ReadonlySet<GateKind> }>;
