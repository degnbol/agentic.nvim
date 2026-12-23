/**
 * The shell commands a `just` invocation runs, read from the justfile's
 * `just --dump --dump-format json`. Declines whenever the commands cannot be
 * known exactly from the dump.
 */
import Type, { type Static } from "typebox";
import Value from "typebox/value";

const strict = { additionalProperties: false } as const;
/** An array that must be empty. */
const Empty = Type.Array(Type.Unknown(), { maxItems: 0 });
/** An optional member with any value. */
const Any = Type.Optional(Type.Unknown());

/** An attribute that leaves the commands a recipe runs unchanged. */
const InertAttribute = Type.Union([
  Type.Literal("private"),
  Type.Literal("no-exit-message"),
  Type.Literal("default"),
  Type.Object({ doc: Type.String() }, strict),
  Type.Object({ group: Type.String() }, strict),
]);

/** A body line: text fragments and `[expression]` interpolations. */
const Line = Type.Array(Type.Union([Type.String(), Type.Tuple([Type.Unknown()])]));

/** A recipe that runs its body line by line, with no inputs and no attribute that changes what runs. */
const PlainRecipe = Type.Object(
  {
    attributes: Type.Array(InertAttribute),
    body: Type.Array(Line),
    dependencies: Type.Array(Type.Object({ arguments: Empty, recipe: Type.String() }, strict)),
    doc: Any,
    name: Any,
    parameters: Empty,
    priors: Type.Integer({ minimum: 0 }),
    private: Any,
    quiet: Any,
    namepath: Any,
    shebang: Type.Literal(false),
  },
  strict,
);

/** An alias whose only attribute is `private`. */
const PlainAlias = Type.Object({ attributes: Type.Array(Type.Literal("private")), name: Any, target: Type.String() }, strict);

/** A justfile with no modules, unexports or exported assignments. Recipes, aliases and settings are checked separately. */
const PlainDump = Type.Object(
  {
    assignments: Type.Record(Type.String(), Type.Object({ eager: Any, export: Type.Literal(false), name: Any, private: Any, value: Type.Unknown() }, strict)),
    first: Any,
    doc: Any,
    groups: Any,
    module_path: Any,
    modules: Type.Object({}, strict),
    aliases: Type.Record(Type.String(), Type.Unknown()),
    recipes: Type.Record(Type.String(), Type.Unknown()),
    settings: Type.Unknown(),
    source: Any,
    unexports: Empty,
    warnings: Any,
  },
  strict,
);

type Dump = Static<typeof PlainDump>;
type Recipe = Static<typeof PlainRecipe>;
type Assignments = Dump["assignments"];

/** The lowest `[MAJOR, MINOR]` of `just` whose dump {@link recipeCommands} reads. */
export const JUST_MIN_MAJOR_MINOR = [1, 60] as const;

/**
 * Whether a `just` is at least {@link JUST_MIN_MAJOR_MINOR}.
 *
 * @param version The output of `just --version`, such as `just 1.60.0\n`.
 *
 * @returns False also for text that does not start with `just MAJOR.MINOR.PATCH`.
 */
export function isSupportedJust(version: string): boolean {
  const match = version.match(/^just (\d+)\.(\d+)\.\d+/);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  const [minMajor, minMinor] = JUST_MIN_MAJOR_MINOR;
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

/** The settings of a justfile that sets none, without the null-valued ones. */
const DEFAULT_SETTINGS = {
  allow_duplicate_recipes: false,
  allow_duplicate_variables: false,
  default_list: false,
  default_script: false,
  dotenv_command: [],
  dotenv_load: false,
  dotenv_override: false,
  dotenv_required: false,
  dry_run: "all",
  export: false,
  fallback: false,
  guards: false,
  ignore_comments: false,
  lazy: false,
  lists: false,
  no_cd: false,
  no_exit_message: false,
  positional_arguments: false,
  quiet: false,
  unstable: false,
  windows_powershell: false,
};

/** A copy of a JSON value without null-valued object members. Null array elements stay. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNulls(v)]),
  );
}

/** The own member `key` of a record, so that a name such as `constructor` finds no inherited value. */
const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/**
 * Evaluates a string literal, a variable naming such an assignment, or a `+`
 * concatenation of those.
 *
 * @param expression A dump expression: `"lit"`, `["variable", name]` or
 *                   `["concatenate", lhs, rhs]`.
 * @param assignments The assignments by name.
 * @param values The value of each variable evaluated so far, undefined for one
 *               under evaluation or that cannot be evaluated.
 *
 * @returns The value, or undefined for any other expression or a cycle.
 */
function evaluate(expression: unknown, assignments: Assignments, values: Map<string, string | undefined>): string | undefined {
  if (typeof expression === "string") return expression;
  if (!Array.isArray(expression)) return undefined;
  const [op, ...args] = expression;
  if (op === "variable" && args.length === 1 && typeof args[0] === "string") {
    const name = args[0];
    if (values.has(name)) return values.get(name);
    const assignment = own(assignments, name);
    values.set(name, undefined);
    const value = assignment && evaluate(assignment.value, assignments, values);
    values.set(name, value);
    return value;
  }
  if (op === "concatenate" && args.length === 2) {
    const lhs = evaluate(args[0], assignments, values);
    const rhs = evaluate(args[1], assignments, values);
    return lhs !== undefined && rhs !== undefined ? lhs + rhs : undefined;
  }
  return undefined;
}

/**
 * Evaluates one body line as just does: text with `{{{{` unescaped,
 * interpolations evaluated. A continued line loses its leading whitespace.
 *
 * @param line A body line.
 * @param continued Whether the previous line ended in `\`.
 * @param evaluateIn Evaluates an interpolated expression.
 *
 * @returns The text, or undefined when an interpolation cannot be evaluated or
 *          the continued line starts with non-ASCII text, which just may trim as
 *          Unicode whitespace.
 */
function evaluateLine(line: Static<typeof Line>, continued: boolean, evaluateIn: (e: unknown) => string | undefined): string | undefined {
  let text = "";
  for (const [i, fragment] of line.entries()) {
    let part: string | undefined;
    if (typeof fragment === "string") {
      part = fragment.replaceAll("{{{{", "{{");
      if (continued && i === 0) {
        part = part.replace(/^[ \t\n\v\f\r]*/, "");
        if (part.charCodeAt(0) > 0x7f) return undefined;
      }
    } else {
      part = evaluateIn(fragment[0]);
    }
    if (part === undefined) return undefined;
    text += part;
  }
  return text;
}

/**
 * Joins body lines into the commands just's linewise runner executes. Lines
 * ending in `\` continue onto the next, the `@`/`-` sigils of a command's
 * first line are stripped, and empty commands are skipped.
 *
 * @param body The body lines.
 * @param evaluateIn Evaluates an interpolated expression.
 *
 * @returns The commands, or undefined when a line cannot be evaluated.
 */
function bodyCommands(body: Recipe["body"], evaluateIn: (e: unknown) => string | undefined): string[] | undefined {
  const commands: string[] = [];
  let i = 0;
  while (i < body.length) {
    const head = body[i]![0];
    const lead = typeof head === "string" ? head : "";
    const sigils = Number(/^-?@/.test(lead)) + Number(/^@?-/.test(lead));
    let command = "";
    let continued = false;
    do {
      const line = body[i]!;
      const text = evaluateLine(line, continued, evaluateIn);
      if (text === undefined) return undefined;
      const last = line.at(-1);
      continued = typeof last === "string" && last.endsWith("\\");
      command += continued ? text.slice(0, -1) : text;
      i++;
    } while (continued && i < body.length);
    command = command.slice(sigils);
    if (command !== "") commands.push(command);
  }
  return commands;
}

/**
 * The recipe a command-line name runs: a recipe, or an alias's target.
 *
 * @param dump The justfile.
 * @param name A recipe operand.
 *
 * @returns The recipe name, or undefined for an unknown name or an alias with an
 *          attribute other than `private`.
 */
function resolveName(dump: Dump, name: string): string | undefined {
  if (own(dump.recipes, name) !== undefined) return name;
  const alias = own(dump.aliases, name);
  return Value.Check(PlainAlias, alias) ? alias.target : undefined;
}

/**
 * The shell commands `just NAMES…` runs, in execution order: each recipe's
 * dependencies before `&&`, its body, then the dependencies after `&&`. A
 * recipe runs once per invocation, except that the dependencies after `&&`
 * run against their own record of what ran (just 1.60 behaviour).
 *
 * @param dump The parsed JSON of `just --dump --dump-format json`. A null
 *             member counts as absent.
 * @param names The recipe operands. Empty runs the dump's `first` recipe.
 *
 * @returns One command per executed body line, interpolations resolved and `@`/`-`
 *          sigils stripped. Undefined (decline) on any assignment, setting,
 *          module, unexport, recipe, attribute, dependency or interpolation whose
 *          effect is not known exactly, an unknown name, or an unknown dump field.
 *          just evaluates every assignment, used or not, so each one must
 *          evaluate.
 */
export function recipeCommands(dump: unknown, names: readonly string[]): string[] | undefined {
  const value = withoutNulls(dump);
  if (!Value.Check(PlainDump, value) || !Value.Equal(value.settings, DEFAULT_SETTINGS)) return undefined;
  const { assignments, recipes } = value;
  const values = new Map<string, string | undefined>();
  const evaluateIn = (expression: unknown) => evaluate(expression, assignments, values);
  if (Object.values(assignments).some((a) => evaluateIn(a.value) === undefined)) return undefined;

  const commands: string[] = [];
  const active = new Set<string>();
  const run = (name: string, ran: Set<string>): boolean => {
    if (ran.has(name)) return true;
    const recipe = own(recipes, name);
    if (active.has(name) || !Value.Check(PlainRecipe, recipe) || recipe.priors > recipe.dependencies.length) return false;
    const body = bodyCommands(recipe.body, evaluateIn);
    if (body === undefined) return false;
    active.add(name);
    const prior = recipe.dependencies.slice(0, recipe.priors);
    if (!prior.every((d) => run(d.recipe, ran))) return false;
    commands.push(...body);
    const subsequentRan = new Set<string>();
    if (!recipe.dependencies.slice(recipe.priors).every((d) => run(d.recipe, subsequentRan))) return false;
    active.delete(name);
    ran.add(name);
    return true;
  };

  const operands = names.length > 0 ? names : [value.first];
  const ran = new Set<string>();
  for (const name of operands) {
    const recipeName = typeof name === "string" ? resolveName(value, name) : undefined;
    if (recipeName === undefined || !run(recipeName, ran)) return undefined;
  }
  return commands;
}
