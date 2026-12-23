/**
 * The command data: per command, the calls it describes, what each call does
 * (its effects), and how the command reads its words. The data state facts;
 * the policy of the user's config decides what each effect may do.
 *
 * Calls. A call is known when one of the command's `calls` patterns holds in
 * every parse. Without `calls`, every call of the command is known; with
 * `calls: []`, none. A known call does what its effects say and nothing
 * else; an unknown call is left to a prompt or the classifier. The `*`
 * entry's calls apply to every command but one named by a path
 * (`./deploy.sh`), which may not parse options.
 *
 * Effects. An entry's `effects` state what a call does, by kind:
 * - `read`: reads files, the `targets`.
 * - `write`: changes files. Its `mode`: `truncate` replaces the content,
 *   `append` adds to it, `modify` changes it in place or in a way not known,
 *   `delete` removes the file, `format` rewrites it without a change of
 *   meaning (a formatter).
 * - `net`: talks to a host. Its `mode`: `get` only fetches, `send` sends
 *   data or changes state there. Its targets are URLs or host names.
 * - `run`: runs code that the check does not see.
 * - `sys`: changes the system (packages, kernel settings, mounts).
 * An effect applies when its `when` pattern holds in some parse, or always
 * without one; it is certain when the pattern holds in every parse, else
 * possible. Its targets are the values of listed options and the
 * positionals that a selector picks; without `targets`, or when a target is
 * not known before the call runs, the effect has no target, which only a
 * policy rule without a target matches. Describe a command by what it does
 * without redirects: a pipe or redirect that writes is checked apart from
 * these data. A call with no effect only prints.
 *
 * Words. The matcher sees a command's words after quote removal, without
 * redirects and assignments. A dash word (`-x`, `-abc`, `--name[=v]`) is an
 * option. `--` ends the options, or is the value of the option before it. A
 * word whose value is only known when it runs is dynamic.
 *
 * Parses. An option of unknown arity may take the next word as its value or
 * take none, so one command has several parses. `arity` hints cut them.
 * - `calls` patterns hold when they match in every parse. A dynamic word
 *   matches nothing.
 * - An effect's `when` pattern holds when it matches in some parse. A
 *   dynamic word matches anything it could expand to.
 * - An `unless` pattern uses the opposite quantifier of its parent: it
 *   cancels a `when` pattern when it holds in every parse, and a `calls`
 *   pattern when it holds in some parse.
 *
 * Options in a pattern are dashless identifiers: a letter for a short option
 * (`o`, also inside a cluster `-uo`), a name for a long option (`output`).
 * A one-dash `-name=v` also carries `name`, as Go's flags read it. A `when`
 * pattern also matches an abbreviation (`--out`). A `calls` pattern matches
 * only the exact identifier of a word that is an option in every parse.
 * Globs match a whole word: `*` matches any characters, `/` included, and
 * every other character matches itself.
 */
import Type, { type Static } from "typebox";

const Strings = (description: string) => Type.Array(Type.String(), { description });
/** A pattern field: a list with at least one element. An empty list would match nothing or everything. */
const PatternList = (description: string) => Type.Array(Type.String(), { minItems: 1, description });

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

const Patterns = Type.Cyclic(
  {
    Pattern: Type.Object(
      {
        options: Type.Optional(Identifiers("Identifiers. A listed option occurs anywhere in the command.")),
        leading_options: Type.Optional(
          Identifiers(
            "Identifiers. A listed option occurs before the first positional, where its meaning is position-specific: git's leading `-c x=y` runs code, a later `-c` does not.",
          ),
        ),
        positionals: Type.Optional(PatternList("Globs, one per positional, matched in order from the first positional. Later positionals are free.")),
        any_positionals: Type.Optional(PatternList("Globs. A positional at any place matches one of them.")),
        bundle: Type.Optional(
          Type.Array(Type.String({ minLength: 1, maxLength: 1 }), {
            minItems: 1,
            description:
              "Letters. The first word has no dash and holds a listed letter: an old-style option bundle (`tar tf`, `ps aux`, `ar rcs`).",
          }),
        ),
        options_after: Type.Optional(OptionsAfter),
        unless: Type.Optional(Type.Array(Type.Ref("Pattern"), { description: "The pattern holds only when none of these holds." })),
        option_values: Type.Optional(OptionValues),
      },
      { additionalProperties: false, description: "Present fields must all hold. Identifiers in one list are alternatives." },
    ),
  },
  "Pattern",
);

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
    "Positionals counted from 1 after those that the leading globs without `*` of `when.positionals` match: `N` the Nth, `N..` the Nth and later, `-N` the Nth from the end, `..-N` all up to the Nth from the end, `--` all after a `--` that ends the options.",
});

/** The kinds of effect. */
export const EFFECT_KINDS = ["read", "write", "net", "run", "sys"] as const;
/** The modes of a write effect. */
export const WRITE_MODES = ["truncate", "append", "modify", "delete", "format"] as const;
/** The modes of a net effect. */
export const NET_MODES = ["get", "send"] as const;

const EffectItem = Type.Object(
  {
    when: Type.Optional(Type.Ref("Pattern")),
    kind: Type.Enum([...EFFECT_KINDS]),
    mode: Type.Optional(Type.Enum([...WRITE_MODES, ...NET_MODES], { description: "Needed by write (a write mode) and net (`get` or `send`); no other kind takes one." })),
    targets: Type.Optional(
      Type.Object(
        {
          options: Type.Optional(Identifiers("Identifiers whose values are targets.")),
          positionals: Type.Optional(PositionalSelector),
        },
        { additionalProperties: false, minProperties: 1, description: "At least one of the fields. Only read, write and net effects take targets." },
      ),
    ),
    not_files: Type.Optional(Strings("Target globs that name no target (`-`, `/dev/null`).")),
    opaque: Type.Optional(Strings("Target globs that hide the real target (`#1`, `%output{f}`): the effect has no target. Checked before `not_files`.")),
    inPlace: Type.Optional(
      Type.Literal(true, { description: "A write of an in-place editor (`sed -i`), which the steer check sends to the edit tool. Only a write takes it." }),
    ),
    fromInput: Type.Optional(
      Type.Literal(true, {
        description: "A write of the command's input (`tee`): the text comes from the agent, as with a redirect, so the steer check sends it to the edit tool. Only a write takes it.",
      }),
    ),
  },
  { additionalProperties: false, description: "What a call does." },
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

export const Command = Type.Object(
  {
    arity: Type.Optional(Arity),
    calls: Type.Optional(Type.Array(Type.Ref("Pattern"), { description: "The calls that the data describe. Absent: every call; empty: none." })),
    effects: Type.Optional(Type.Array(EffectItem)),
    runs: Type.Optional(Type.Array(RunsItem, { description: "A match gives the call a possible run effect." })),
  },
  { additionalProperties: false },
);

/**
 * Entries by command name, the name after a system bin directory is removed.
 * The `*` entry takes only `calls`: an unknown command's options and effects
 * are unknown. A user's `null` removes a bundled entry.
 */
export const CommandsFile = Type.Cyclic(
  {
    Pattern: Patterns.$defs.Pattern,
    Command,
    Commands: Type.Record(Type.String(), Type.Union([Type.Ref("Command"), Type.Null()])),
  },
  "Commands",
);

export type Pattern = Static<typeof Patterns>;
export type Command = Static<typeof CommandsFile>[string] & object;
export type Arity = NonNullable<Command["arity"]>;
export type EffectItem = NonNullable<Command["effects"]>[number];
export type EffectKind = EffectItem["kind"];
/** How a write changes a file. */
export type WriteMode = (typeof WRITE_MODES)[number];
/** How a net effect acts on its host. */
export type NetMode = (typeof NET_MODES)[number];
export type RunsItem = Static<typeof RunsItem>;
export type OptionValues = Static<typeof OptionValues>;

/** The loaded command data, by command name. */
export type Commands = ReadonlyMap<string, Command>;
