/**
 * The shell commands `make TARGET…` runs, read from makefile text by a
 * line-level allowlist of GNU make syntax. Any construct whose effect the text
 * alone does not settle (functions, includes, conditionals, names that the
 * environment or make itself can change, built-in rules) declines.
 */

/** An implicit rule given as a pattern rule. */
export type PatternRule = {
  /** The target pattern, with one `%`. */
  target: string;
  /** The prerequisite patterns. */
  prerequisites: string[];
  /** A double-colon rule: it applies only when its prerequisites exist, never through a chain. */
  terminal: boolean;
};

/** A variable: `recursive` values are expanded at each use. */
type Var = { value: string; recursive: boolean };

/** A target-specific assignment: `var` for `=` and `:=`, `append` for the text a `+=` appends, expanded at use. */
type TargetVar = { name: string; var: Var } | { name: string; append: string };

/** An explicit rule. The recipe lines are without their leading tab. */
type Rule = { targets: string[]; prerequisites: string[]; recipe?: string[] };

type Makefile = {
  /** The global variables. */
  vars: Map<string, Var>;
  /** The explicit rules in file order. */
  rules: Rule[];
  /** The target-specific assignments of each target, in file order. */
  targetVars: Map<string, TargetVar[]>;
  /** Every target and prerequisite that the makefile names. */
  mentioned: Set<string>;
};

/** A target over all its rules: the recipe rule's prerequisites first, without repeats. */
type Target = { prerequisites: string[]; recipe?: string[] };

/** A variable's value, or undefined when it cannot be known. */
type Lookup = (name: string) => string | undefined;

/** Directives that the reader does not model. */
const DIRECTIVES = new Set([
  "include",
  "-include",
  "sinclude",
  "load",
  "-load",
  "ifeq",
  "ifneq",
  "ifdef",
  "ifndef",
  "else",
  "endif",
  "define",
  "endef",
  "export",
  "unexport",
  "override",
  "private",
  "undefine",
  "vpath",
]);

/** A variable name the reader models. */
const NAME = /^[A-Za-z0-9_.-]+$/;
/** The automatic variables the reader models: `$@`, `$<`, `$^`. */
const AUTOMATIC = new Set(["@", "<", "^"]);

/** Whitespace-separated words, with the ASCII whitespace characters as separators. */
const words = (text: string): string[] => text.match(/[^ \t\n\v\f\r]+/g) ?? [];
const trim = (text: string): string => text.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, "");

/**
 * Expands the variable references in `text`.
 *
 * Args:
 *     text: Makefile text.
 *     lookup: A variable's value.
 *
 * Returns:
 *     The expanded text, or undefined on a function call, a substitution or
 *     computed reference, an unterminated reference, or a value that `lookup`
 *     cannot give.
 */
function expand(text: string, lookup: Lookup): string | undefined {
  let expanded = "";
  let i = 0;
  for (;;) {
    const dollar = text.indexOf("$", i);
    if (dollar < 0) return expanded + text.slice(i);
    expanded += text.slice(i, dollar);
    const open = text[dollar + 1] ?? "";
    let name: string;
    if (open === "$") {
      expanded += "$";
      i = dollar + 2;
      continue;
    }
    if (open === "(" || open === "{") {
      const close = text.indexOf(open === "(" ? ")" : "}", dollar + 2);
      if (close < 0) return undefined;
      name = text.slice(dollar + 2, close);
      i = close + 1;
    } else {
      name = open;
      i = dollar + 2;
    }
    const value = NAME.test(name) || AUTOMATIC.has(name) ? lookup(name) : undefined;
    if (value === undefined) return undefined;
    expanded += value;
  }
}

/**
 * Variable lookup over `vars`, which expands recursive values in the same scope.
 *
 * Args:
 *     vars: The variables in scope.
 *     automatic: The values of `$@`, `$<` and `$^`; undefined outside a recipe.
 *
 * Returns:
 *     The lookup. It gives undefined for an unassigned name or a recursive cycle.
 */
function scopeLookup(vars: ReadonlyMap<string, Var>, automatic?: Readonly<Record<string, string>>): Lookup {
  const active = new Set<string>();
  const lookup: Lookup = (name) => {
    if (AUTOMATIC.has(name)) return automatic?.[name];
    const v = vars.get(name);
    if (!v?.recursive) return v?.value;
    if (active.has(name)) return undefined;
    active.add(name);
    const value = expand(v.value, lookup);
    active.delete(name);
    return value;
  };
  return lookup;
}

/**
 * The variable after an assignment.
 *
 * Args:
 *     base: The variable before the assignment.
 *     op: The assignment operator.
 *     value: The right-hand side as written.
 *     lookup: The variables at the assignment.
 *
 * Returns:
 *     The variable, or undefined for an operator other than `=`, `:=` and
 *     `+=`, a `+=` without `base`, or a value that cannot be known.
 */
function assigned(base: Var | undefined, op: string, value: string, lookup: Lookup): Var | undefined {
  if (op === "=") return { value, recursive: true };
  if (op === ":=") base = undefined;
  else if (op !== "+=" || !base) return undefined;
  if (base?.recursive) return { value: `${base.value} ${value}`, recursive: true };
  const expanded = expand(value, lookup);
  if (expanded === undefined) return undefined;
  return { value: base ? `${base.value} ${expanded}` : expanded, recursive: false };
}

/**
 * The global variables with target-specific assignments applied in order. A
 * `+=` makes the variable recursive and keeps a simple base as a literal.
 *
 * Args:
 *     globals: The global variables.
 *     scopes: The target-specific assignments, outermost first.
 *
 * Returns:
 *     The variables, or undefined when a `+=` has no value to append to.
 */
function scopedVars(globals: ReadonlyMap<string, Var>, scopes: readonly TargetVar[][]): Map<string, Var> | undefined {
  const vars = new Map(globals);
  for (const entry of scopes.flat()) {
    if ("var" in entry) {
      vars.set(entry.name, entry.var);
      continue;
    }
    const base = vars.get(entry.name);
    if (!base) return undefined;
    const text = base.recursive ? base.value : base.value.replaceAll("$", () => "$$");
    vars.set(entry.name, { value: `${text} ${entry.append}`, recursive: true });
  }
  return vars;
}

/**
 * Whether every variable that the makefile assigns expands to known text.
 * make expands each variable it exports (one that the environment also has)
 * for each recipe it runs, whether or not the recipe uses it.
 *
 * Args:
 *     globals: The global variables.
 *     scopes: The target-specific assignments in effect.
 *     lookup: The variables in scope.
 *
 * Returns:
 *     True when each variable expands.
 */
function allExpand(globals: ReadonlyMap<string, Var>, scopes: readonly TargetVar[][], lookup: Lookup): boolean {
  const names = [...globals.keys(), ...scopes.flat().map((entry) => entry.name)];
  return names.every((name) => lookup(name) !== undefined);
}

/**
 * The index of the first character of `chars` outside variable references.
 *
 * Args:
 *     text: Makefile text.
 *     chars: The characters to find.
 *
 * Returns:
 *     The index, or undefined when there is none.
 */
function findOutsideRefs(text: string, chars: string): number | undefined {
  for (let i = 0; i < text.length; ) {
    const c = text[i] as string;
    const open = text[i + 1];
    if (c === "$" && (open === "(" || open === "{")) {
      const close = text.indexOf(open === "(" ? ")" : "}", i + 2);
      i = close < 0 ? text.length : close + 1;
    } else if (c === "$") {
      i += 2;
    } else if (chars.includes(c)) {
      return i;
    } else {
      i += 1;
    }
  }
  return undefined;
}

/**
 * Splits a variable assignment.
 *
 * Args:
 *     text: A makefile line.
 *
 * Returns:
 *     The trimmed name, the operator (`=`, `:=`, `::=`, `+=`, `?=` or `!=`)
 *     and the right-hand side without leading whitespace. Undefined when the
 *     first `:` or `=` outside references does not start an assignment
 *     operator.
 */
function splitAssignment(text: string): { name: string; op: string; value: string } | undefined {
  const at = findOutsideRefs(text, ":=");
  if (at === undefined) return undefined;
  let op: string;
  let nameEnd: number;
  if (text[at] === "=") {
    const prefix = text[at - 1] ?? "";
    op = /^[+?!]$/.test(prefix) ? `${prefix}=` : "=";
    nameEnd = at - op.length + 1;
  } else {
    const colon = /^::?=/.exec(text.slice(at));
    if (!colon) return undefined;
    op = colon[0];
    nameEnd = at;
  }
  const value = text.slice(nameEnd + op.length).replace(/^[ \t\n\v\f\r]+/, "");
  return { name: trim(text.slice(0, nameEnd)), op, value };
}

/**
 * A file name as make reads it: each leading `./` removed with the slashes
 * after it, while a character follows.
 *
 * Args:
 *     name: A file name.
 *
 * Returns:
 *     The file name without its leading `./`.
 */
function stripDotSlash(name: string): string {
  while (/^\.\/./.test(name)) name = name.slice(2).replace(/^\/+/, "");
  return name;
}

/**
 * The words of a target or prerequisite list, as make reads each file name.
 *
 * Args:
 *     text: The list.
 *
 * Returns:
 *     The file names, or undefined for undefined `text` or a word that make
 *     reads as more than a file name (wildcard, pattern, archive member, `~`,
 *     escape) or as nothing.
 */
function fileWords(text: string | undefined): string[] | undefined {
  if (text === undefined) return undefined;
  const names = words(text).map(stripDotSlash);
  return names.some((name) => name === "" || /[%*?[\]()~:=;|#\\]/.test(name)) ? undefined : names;
}

/**
 * The text before the first unquoted `#`. A run of n backslashes before a `#`
 * keeps ⌊n/2⌋ of them. An odd n quotes the `#`, an even n leaves it to start
 * the comment.
 *
 * Args:
 *     line: A makefile line other than a recipe line.
 *
 * Returns:
 *     The line without its comment.
 */
function stripComment(line: string): string {
  let text = "";
  for (let i = 0; ; ) {
    const hash = line.indexOf("#", i);
    if (hash < 0) return text + line.slice(i);
    const segment = line.slice(i, hash);
    const nBackslashes = segment.length - segment.replace(/\\+$/, "").length;
    text += line.slice(i, hash - nBackslashes) + "\\".repeat(Math.floor(nBackslashes / 2));
    if (nBackslashes % 2 === 0) return text;
    text += "#";
    i = hash + 1;
  }
}

/** Whether a line ends in a backslash that escapes its newline. */
function continues(line: string): boolean {
  return (line.length - line.replace(/\\+$/, "").length) % 2 === 1;
}

/**
 * Reads one logical line other than a recipe line into `mk`.
 *
 * Args:
 *     mk: The makefile so far. The function adds to it.
 *     line: The line without its comment.
 *     makefile: The makefile's own name.
 *     settable: Whether the makefile may assign a variable name.
 *
 * Returns:
 *     The rule that the line starts, if any, or undefined when the reader does
 *     not model the line.
 */
function readLine(mk: Makefile, line: string, makefile: string, settable: (name: string) => boolean): { rule?: Rule } | undefined {
  const first = /^[ \t\n\v\f\r]*([^ \t\n\v\f\r]+)/.exec(line)?.[1];
  if (first !== undefined && DIRECTIVES.has(first)) return undefined;
  const lookup = scopeLookup(mk.vars);
  const assignment = splitAssignment(line);
  if (assignment) {
    const { name, op, value } = assignment;
    const v = settable(name) ? assigned(mk.vars.get(name), op, value, lookup) : undefined;
    if (!v) return undefined;
    mk.vars.set(name, v);
    return {};
  }
  const colon = findOutsideRefs(line, ":");
  if (colon === undefined || line[colon + 1] === ":") return undefined;
  const targets = fileWords(expand(line.slice(0, colon), lookup));
  if (!targets?.length) return undefined;
  for (const target of targets) {
    const special = target.startsWith(".") && !(target === ".PHONY" && targets.length === 1);
    // A target that ends in `&` before the colon makes the targets one group.
    if (special || target === makefile || target.endsWith("&")) return undefined;
    mk.mentioned.add(target);
  }
  const rest = line.slice(colon + 1);
  const targetAssignment = splitAssignment(rest);
  if (targetAssignment) {
    const { name, op, value } = targetAssignment;
    const v = op === "+=" ? undefined : assigned(undefined, op, value, lookup);
    const entry: TargetVar | undefined = op === "+=" ? { name, append: value } : v && { name, var: v };
    if (!settable(name) || !entry) return undefined;
    for (const target of targets) mk.targetVars.set(target, [...(mk.targetVars.get(target) ?? []), entry]);
    return {};
  }
  if (findOutsideRefs(rest, ":;|") !== undefined) return undefined;
  const prerequisites = fileWords(expand(rest, lookup));
  if (!prerequisites || prerequisites.some((p) => p.startsWith("-l"))) return undefined;
  for (const prerequisite of prerequisites) mk.mentioned.add(prerequisite);
  const rule: Rule = { targets, prerequisites };
  mk.rules.push(rule);
  return { rule };
}

/**
 * Parses makefile text.
 *
 * Args:
 *     text: The makefile contents.
 *     makefile: The makefile's own name.
 *     settable: Whether the makefile may assign a variable name.
 *
 * Returns:
 *     The makefile, or undefined when the reader does not model a line.
 */
function parse(text: string, makefile: string, settable: (name: string) => boolean): Makefile | undefined {
  const mk: Makefile = { vars: new Map(), rules: [], targetVars: new Map(), mentioned: new Set() };
  const lines = text.split("\n");
  let rule: Rule | undefined;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i] as string;
    const recipe = line.startsWith("\t");
    if (recipe && !rule) return undefined;
    if (recipe) line = line.slice(1);
    while (continues(line)) {
      const next = lines[++i];
      if (next === undefined) return undefined;
      line = recipe
        ? `${line}\n${next.replace(/^\t/, "")}`
        : `${line.slice(0, -1).replace(/[ \t\n\v\f\r]+$/, "")} ${next.replace(/^[ \t\n\v\f\r]+/, "")}`;
    }
    if (recipe && rule) {
      rule.recipe = [...(rule.recipe ?? []), line];
      continue;
    }
    line = stripComment(line);
    if (!/[^ \t\n\v\f\r]/.test(line)) continue;
    const read = readLine(mk, line, makefile, settable);
    if (!read) return undefined;
    rule = read.rule;
  }
  return mk;
}

/**
 * Merges the rules of each target.
 *
 * Args:
 *     rules: The explicit rules.
 *
 * Returns:
 *     Each target, or undefined when two rules give one target a recipe.
 */
function mergeRules(rules: readonly Rule[]): Map<string, Target> | undefined {
  const merged = new Map<string, { first: string[]; rest: string[]; recipe?: string[] }>();
  for (const rule of rules) {
    for (const target of rule.targets) {
      const entry = merged.get(target) ?? { first: [], rest: [] };
      merged.set(target, entry);
      if (rule.recipe && entry.recipe) return undefined;
      if (rule.recipe) {
        entry.recipe = rule.recipe;
        entry.first = rule.prerequisites;
      } else {
        entry.rest.push(...rule.prerequisites);
      }
    }
  }
  const targets = new Map<string, Target>();
  for (const [name, { first, rest, recipe }] of merged) {
    targets.set(name, { prerequisites: [...new Set([...first, ...rest])], recipe });
  }
  return targets;
}

/**
 * The stem that `%` matches when `pattern` matches `name`.
 *
 * Args:
 *     pattern: A pattern with a `%`.
 *     name: A file name.
 *
 * Returns:
 *     The stem, or undefined when the pattern does not match or the stem is empty.
 */
function patternStem(pattern: string, name: string): string | undefined {
  const percent = pattern.indexOf("%");
  if (percent < 0) return undefined;
  const prefix = pattern.slice(0, percent);
  const suffix = pattern.slice(percent + 1);
  if (name.length <= prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return undefined;
  return name.slice(prefix.length, name.length - suffix.length);
}

/**
 * Whether a pattern rule, or a chain of them, can build `path`, by make's
 * implicit rule search. A pattern without `/` matches the file name part, and
 * the directory part goes before each prerequisite made from a pattern. A rule
 * applies when each prerequisite is known or can itself be built (not for a
 * terminal rule). A chain uses each rule once. A non-terminal match-anything
 * rule never builds an intermediate file.
 *
 * Args:
 *     path: A file path.
 *     patterns: The pattern rules.
 *     known: Whether a file exists or the makefile mentions it.
 *     inUse: The indices in `patterns` of the rules in the chain so far.
 *     depth: The chain depth of `path`.
 *
 * Returns:
 *     True when a rule can build `path`.
 */
function buildable(path: string, patterns: readonly PatternRule[], known: (path: string) => boolean, inUse = new Set<number>(), depth = 0): boolean {
  const slash = path.lastIndexOf("/") + 1;
  const dir = path.slice(0, slash);
  return patterns.some((rule, i) => {
    if (inUse.has(i) || (depth > 0 && rule.target === "%" && !rule.terminal)) return false;
    const slashed = rule.target.includes("/");
    const stem = patternStem(rule.target, slashed ? path : path.slice(slash));
    if (stem === undefined) return false;
    inUse.add(i);
    const applies = rule.prerequisites.every((pattern) => {
      const prerequisite = pattern.includes("%") ? (slashed ? "" : dir) + pattern.replace("%", () => stem) : pattern;
      return known(prerequisite) || (!rule.terminal && buildable(prerequisite, patterns, known, inUse, depth + 1));
    });
    inUse.delete(i);
    return applies;
  });
}

/**
 * The default goal: `.DEFAULT_GOAL` if assigned, else the first rule target
 * that does not start with `.`.
 *
 * Args:
 *     mk: The makefile.
 *
 * Returns:
 *     The goal, or undefined when there is none or `.DEFAULT_GOAL` is not one word.
 */
function defaultGoal(mk: Makefile): string | undefined {
  if (mk.vars.has(".DEFAULT_GOAL")) {
    const goals = fileWords(scopeLookup(mk.vars)(".DEFAULT_GOAL"));
    return goals?.length === 1 ? goals[0] : undefined;
  }
  return mk.rules.flatMap((rule) => rule.targets).find((target) => !target.startsWith("."));
}

/**
 * The shell commands that `make` runs for `targets` when each prerequisite is
 * out of date: one for each recipe line in execution order, with variables
 * expanded and `@`/`-` prefixes removed. A recipe line continued with a
 * backslash stays one command and keeps its backslash-newlines.
 *
 * Args:
 *     text: The makefile contents.
 *     targets: The operand targets; empty for the default goal.
 *     builtins: make's built-in implicit rules.
 *     exists: Whether a file exists, relative to the makefile's directory.
 *     makefile: The makefile's name, relative to its directory.
 *     isSafeName: Whether setting a variable of this name in the environment
 *         of a command cannot change what the command runs.
 *
 * Returns:
 *     The commands, or undefined when the text does not settle them exactly.
 */
export function recipeCommands(
  text: string,
  targets: readonly string[],
  builtins: readonly PatternRule[],
  exists: (path: string) => boolean,
  makefile: string,
  isSafeName: (name: string) => boolean,
): string[] | undefined {
  const makefileName = stripDotSlash(makefile);
  const settable = (name: string) => NAME.test(name) && (name === ".DEFAULT_GOAL" || isSafeName(name));
  const mk = parse(text, makefileName, settable);
  const rules = mk && mergeRules(mk.rules);
  if (!mk || !rules) return undefined;
  const known = (path: string) => mk.mentioned.has(path) || exists(path);
  const phonyRule = rules.get(".PHONY");
  if (phonyRule?.recipe || buildable(makefileName, builtins, known)) return undefined;
  const phony = new Set(phonyRule?.prerequisites);

  const commands: string[] = [];
  const done = new Set<string>();
  const active = new Set<string>();

  /**
   * Appends the commands of `target` and its prerequisites.
   *
   * Args:
   *     target: The target.
   *     scopes: The target-specific assignments in effect, outermost first.
   *
   * Returns:
   *     False when the commands cannot be known.
   */
  const build = (target: string, scopes: readonly TargetVar[][]): boolean => {
    if (done.has(target)) return true;
    const rule = rules.get(target);
    const recipe = rule?.recipe;
    const unbuildable = !phony.has(target) && !recipe && (buildable(target, builtins, known) || !(rule || exists(target)));
    if (active.has(target) || unbuildable) return false;
    active.add(target);
    const own = mk.targetVars.get(target);
    const inner = own ? [...scopes, own] : scopes;
    const prerequisites = rule?.prerequisites ?? [];
    if (!prerequisites.every((prerequisite) => build(prerequisite, inner))) return false;
    const vars = scopedVars(mk.vars, inner);
    if (!vars) return false;
    const lookup = scopeLookup(vars, { "@": target, "<": prerequisites[0] ?? "", "^": prerequisites.join(" ") });
    if (recipe && !allExpand(mk.vars, inner, lookup)) return false;
    for (const line of recipe ?? []) {
      const command = expand(line, lookup);
      if (command === undefined) return false;
      const prefix = /^[ \t\n\v\f\r@+-]*/.exec(command)?.[0] ?? "";
      if (prefix.includes("+")) return false;
      if (command.length > prefix.length) commands.push(command.slice(prefix.length));
    }
    active.delete(target);
    done.add(target);
    return true;
  };

  const goal = defaultGoal(mk);
  const goals = targets.length > 0 ? (fileWords(targets.join(" ")) ?? []) : goal === undefined ? [] : [goal];
  if (goals.length !== Math.max(targets.length, 1)) return undefined;
  return goals.every((g) => build(g, [])) ? commands : undefined;
}

/**
 * The suffix rules that a `.from.to` or `.from` target name reads as.
 *
 * Args:
 *     name: A target name.
 *     suffixes: The known suffixes.
 *
 * Returns:
 *     A pattern rule for each split of `name` into known suffixes.
 */
function suffixRules(name: string, suffixes: ReadonlySet<string>): PatternRule[] {
  const rules: PatternRule[] = [];
  if (suffixes.has(name)) rules.push({ target: "%", prerequisites: [`%${name}`], terminal: false });
  for (let k = 1; k < name.length; k++) {
    const from = name.slice(0, k);
    const to = name.slice(k);
    if (suffixes.has(from) && suffixes.has(to)) rules.push({ target: `%${to}`, prerequisites: [`%${from}`], terminal: false });
  }
  return rules;
}

/**
 * make's built-in implicit rules that have a recipe, read from the output of
 * `make -p -f /dev/null`: its pattern rules, and its suffix rules over the
 * `.SUFFIXES` list (`.c.o:` read as `%.o: %.c`, `.c:` as `%: %.c`).
 *
 * Args:
 *     dump: The output of `make -p`.
 *
 * Returns:
 *     The rules in dump order, without repeats.
 */
export function builtinPatterns(dump: string): PatternRule[] {
  const suffixes = new Set(words(/\n\.SUFFIXES:([^\n]*)/.exec(dump)?.[1] ?? ""));
  const rules: PatternRule[] = [];
  const seen = new Set<string>();
  const add = (rule: PatternRule) => {
    const key = `${rule.target}:${rule.prerequisites.join(" ")}`;
    if (seen.has(key)) return;
    seen.add(key);
    rules.push(rule);
  };
  let header: { targets: string; colons: string; rest: string } | undefined;
  for (const line of dump.split("\n")) {
    if (line.startsWith("\t") && header) {
      for (const name of words(header.targets)) {
        if (name.includes("%")) add({ target: name, prerequisites: words(header.rest), terminal: header.colons === "::" });
        else if (trim(header.rest) === "") suffixRules(name, suffixes).forEach(add);
      }
      header = undefined;
    } else if (!/^[#\t]/.test(line)) {
      const match = /^([^# \t\n\v\f\r=:][^=:]*)(::?)([^=]*)$/.exec(line);
      header = match ? { targets: match[1] as string, colons: match[2] as string, rest: match[3] as string } : undefined;
    }
  }
  return rules;
}
