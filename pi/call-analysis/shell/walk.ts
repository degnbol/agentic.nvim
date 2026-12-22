import { posix } from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import type { LeafClass } from "../commands/classify.ts";
import type { EffectKind, NetMode, RunsItem, WriteMode } from "../commands/schema.ts";
import { pythonWrites } from "../python-writes.ts";
import { type Range, type Unknown, type UnknownCode, utf8Range } from "../unknown.ts";
import {
  builtinArgsReadValue,
  builtinBindTargets,
  CODE_TAKING_BUILTINS,
  cdTarget,
  hostActions,
  isSafeVarName,
  pythonSource,
  runsWithoutCall,
  shellCodeIndex,
  stripCommandPath,
  wrapperOperands,
} from "./special.ts";
import { parse } from "./parse.ts";
import type { Code, ReadFile, Reader } from "./readers/types.ts";
import { classifyRedirect } from "./redirect.ts";
import { heredocText, type RedirectedParts, redirectedParts } from "./redirected.ts";
import { deliver, type Env, isSafeLiteral, type Leaf, unquotedText, type Word } from "./words.ts";
import { canonicalJson } from "../../lib/canonical-json.ts";

/**
 * Nesting depth of code that a command runs: `-c` bodies, wrapped commands,
 * `find -exec` actions and code read from files. Code at the cap is not
 * entered: its command is classified by its own data.
 */
const NESTED_MAX_DEPTH = 3;

/** The number of body walks that literal for-loops may unroll into, divided down each nesting level. */
const FOR_UNROLL_CAP = 64;

/** A set of directories above this size becomes unknown. */
const MAX_CWDS = 8;

/** Statements one walk may visit. Past it the command is refused: the walk stays bounded on crafted nesting. */
const MAX_STEPS = 50_000;

/** Stand-in word for the stdin items that `xargs` appends. The name avoids a variable of the command. */
const XARGS_STDIN = "$__xargs_stdin";

/** The directories that a point in a command may run in; undefined when any directory is possible. */
export type Cwds = readonly string[] | undefined;

/**
 * What a command does: an effect of its command data, a redirect's write, or
 * a write of its inline python. At most one of `path`, `dir` and `url` or
 * `host` names the target; with none, the effect has no target or one that
 * is not known before the command runs.
 */
export type Effect = {
  kind: EffectKind;
  /** The mode of a write or net effect. */
  mode?: WriteMode | NetMode;
  /** What gives it: a redirect, the command's data, or inline python. */
  via: "redirect" | "rule" | "python";
  /** The command whose data give a `rule` effect. */
  command?: string;
  /** A file: absolute when the command's directory is known, else as written. */
  path?: string;
  /** A directory whose files below it are not known: absolute when the command's directory is known, else as written. */
  dir?: string;
  /** The URL of a net effect, when its target parses as one. */
  url?: string;
  /** The host of a net effect. */
  host?: string;
  /** The redirect or command in the top-level source. */
  range: Range;
  /** The index in `Analysis.leaves` of the simple command that gives it. */
  leaf?: number;
  /** The command may not do it: its command data do not make it certain (`LeafEffect.possible`), or it is a run effect of a config file. */
  possible?: true;
  /** The command is in code that another command reads from a file, which the call's text does not show. */
  readCode?: true;
  /** A write of an in-place editor (`sed -i`). */
  inPlace?: true;
  /** A write of the command's input (`tee`). */
  fromInput?: true;
  /** The command's data name a target that is not known before it runs. */
  unknownTarget?: true;
  /** The target is one of several paths, one per directory the command may run in, and which one is not known. */
  alternative?: true;
};

/** The code or data that a command reads on stdin from a heredoc or herestring. */
type Stdin = {
  text: string;
  /** The shell expands the text before the command reads it. */
  dynamic: boolean;
};

/** A simple command that the walk classified. */
export type WalkLeaf = Leaf & {
  class: LeafClass;
  /** The command's place in the top-level source. */
  range: Range;
  /** The command is in code that another command reads from a file. */
  readCode: boolean;
  /** The directories the command may run in. */
  cwds: Cwds;
  /** For a report: the command that `uv run` runs. Its data do not classify it, as `uv run` may run a file of the project. */
  shows?: Leaf;
  /** The identity of the simple command (`leafKey`): its name and all its words, `find -exec` actions included, where `words` holds only the host's own words. */
  key: string;
};

/** What a shell command runs and does, and every part of it that the walk cannot see. */
export type Analysis = {
  leaves: WalkLeaf[];
  effects: Effect[];
  unknowns: Unknown[];
};

/** The largest file that `FileAccess.readFile` gives. */
export const MAX_READ_BYTES = 64 * 1024;

/** File-system access of the walk. */
export type FileAccess = {
  /** The canonical path, or undefined when the path does not exist. */
  realpath(path: string): string | undefined;
  /** Whether something exists at the path. */
  exists(path: string): boolean;
  /** The bytes of a regular file of at most `MAX_READ_BYTES`, or undefined. */
  readFile(path: string): string | undefined;
  /** Whether the path is a directory. */
  isDirectory(path: string): boolean;
  /** Whether the path is a regular file, symlinks followed. */
  isFile(path: string): boolean;
  /** The names of the entries of a directory; empty when the path is not a readable directory. */
  readdir(path: string): string[];
};

/** The parser, command data and environment of a walk. */
export type WalkOptions = {
  parser: Parser;
  /** Classifies a simple command by the command data. */
  classify: (leaf: Leaf) => LeafClass;
  /** The absolute directory where the command starts; undefined when not known. */
  cwd: string | undefined;
  /** The reader of each command name that runs code it reads. */
  readers?: ReadonlyMap<string, Reader>;
  /** The directories of the shell's `$path` where the command starts, in order. Without it, `source` and `.` search no `$path`. */
  searchPath?: readonly string[];
  /** Whether a command may load code from a config file of `items`, in `cwd`, as `fs` shows the files. */
  runsCode?: (items: readonly RunsItem[], words: readonly Word[], cwd: string, fs: FileAccess) => boolean;
  fs: FileAccess;
  /** The python parser, which finds the files that inline python writes. Without it, no python write is recorded. */
  pythonParser?: Parser;
};

/**
 * The identity of a simple command.
 *
 * @param leaf The simple command.
 *
 * @returns A string equal for two commands only when their names and words are equal.
 */
export function leafKey(leaf: Leaf): string {
  return JSON.stringify([leaf.name, ...leaf.words.flatMap((w) => [w.text, w.knowledge])]);
}

/**
 * How a node of a nested source maps to the top-level source: either the
 * offset of the nested source in the top-level source with the range that
 * clips it, or one range that every node maps to.
 */
type Place = { offset: number; clip: readonly [number, number] } | { range: Range };

/** One source that the walk reads: the command, a `-c` body, a wrapped command, actions or read code. */
type Frame = {
  src: string;
  place: Place;
  depth: number;
  /** The source is code that a command reads from a file. */
  readCode: boolean;
  /** Code that commands read may be read from disk. */
  readFiles: boolean;
  /** The stdin of the command that the source wraps (`uv run python -`). */
  stdin?: Stdin;
};

/** The variables and functions that a statement sequence knows. */
type Scope = {
  env: Map<string, string>;
  /** The body of each function defined earlier in the sequence (`FunctionBody`). */
  funcs: Map<string, FunctionBody>;
  /** The number of body walks that literal for-loops in the scope may still unroll into. */
  forBudget: number;
  /** Whether `$path` is still `WalkOptions.path`: no earlier statement may have bound `PATH` or `path`. */
  pathKnown: boolean;
};

/**
 * A function body that the walk sees, but for background statements: its
 * analysis, and whether it changes nothing.
 */
type FunctionBody = Analysis & { readOnly: boolean };

/** The cwds after a statement on success and on failure. */
type Exit = { ok: Cwds; fail: Cwds };

/** Results of one walk. */
type Results = {
  leaves: WalkLeaf[];
  /** The index of each leaf in `leaves`, by its range and key. */
  leafIndex: Map<string, number>;
  effects: Map<string, Effect>;
  unknowns: Map<string, Unknown>;
};

/**
 * Analyses a shell command: what it runs, what it does, and the parts that
 * the walk cannot see. The walk visits every part: it records an unknown and
 * goes on, so every leaf that runs is classified, also behind an unknown.
 *
 * @param src The command line.
 * @param options The parser, the command classifier and the environment of the walk.
 *
 * @returns The analysis. A source that is empty or does not parse gives one
 *          unknown.
 */
export function analyse(src: string, options: WalkOptions): Analysis {
  // An empty command is a call that went wrong: nothing describes it.
  if (src.trim() === "") return { leaves: [], effects: [], unknowns: [{ code: "unparsed", detail: "an empty command" }] };
  const parsed = parse(options.parser, src);
  if (!parsed.ok) return { leaves: [], effects: [], unknowns: [{ ...parsed.unknown, ...(options.cwd === undefined ? {} : { cwds: [posix.normalize(options.cwd)] }) }] };
  try {
    const shadowed = new Set<string>();
    const memo = new Map<string, unknown>();
    for (;;) {
      const n = shadowed.size;
      const walker = new Walker(options, shadowed, memo, src);
      const frame: Frame = { src, place: { offset: 0, clip: [0, src.length] }, depth: 0, readCode: false, readFiles: true };
      const start: Cwds = options.cwd === undefined ? undefined : [posix.normalize(options.cwd)];
      walker.sequence(parsed.tree.rootNode, frame, newScope(undefined, FOR_UNROLL_CAP, true), start);
      // A later definition can shadow a name that an earlier call used.
      if (shadowed.size === n) return walker.analysis();
    }
  } finally {
    parsed.tree.delete();
  }
}

function newScope(env?: ReadonlyMap<string, string>, forBudget = FOR_UNROLL_CAP, pathKnown = false): Scope {
  return { env: new Map(env), funcs: new Map(), forBudget, pathKnown };
}

/** The parameters that hold the command search path. zsh ties the scalar `PATH` to the array `path`. */
const SEARCH_PATH_PARAMS = new Set(["PATH", "path"]);

/** Whether both the success and the failure cwds of `exit` are `start`. */
const keepsCwds = (exit: Exit, start: Cwds) => sameCwds(exit.ok, start) && sameCwds(exit.fail, start);

const isStatic = (w: Word) => w.knowledge === "static";

/** Whether an effect may change files: a write, code that runs, a change of the system. */
const changes = (e: { kind: EffectKind }) => e.kind === "write" || e.kind === "run" || e.kind === "sys";

/**
 * The target of a net effect: a URL with a host gives the URL and its host;
 * another value is a host, with a path or port after it dropped
 * (`example.com/x`).
 *
 * @param value The target as written.
 *
 * @returns The URL and host, or the host.
 */
export function netTarget(value: string): { url?: string; host: string } {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url && url.hostname !== "") return { url: url.href, host: url.hostname };
  const bare = URL.canParse(`http://${value}`) ? new URL(`http://${value}`).hostname : "";
  return { host: bare === "" ? value : bare };
}

/** The cwds in any of the sets: unknown when one is unknown or past `MAX_CWDS` directories. */
function union(...sets: Cwds[]): Cwds {
  const dirs = new Set<string>();
  for (const set of sets) {
    if (set === undefined) return undefined;
    for (const d of set) dirs.add(d);
  }
  return dirs.size > MAX_CWDS ? undefined : [...dirs];
}

function sameCwds(a: Cwds, b: Cwds): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((d) => b.includes(d));
}

/**
 * The cwds after entering `target` from any of `before`. `target` is absolute,
 * or relative and starting `./` or `../`, or false when unknown.
 */
function enter(before: Cwds, target: string | false): Cwds {
  if (target === false) return undefined;
  if (target.startsWith("/")) return [target];
  if (before === undefined) return undefined;
  return union(before.map((d) => posix.normalize(posix.join(d, target))));
}

/** Builtins that change the shell's directory. */
const DIR_CHANGERS = new Set(["cd", "chdir", "pushd", "popd"]);

/** Prefixes whose command runs in the current shell. */
const SAME_SHELL_PREFIXES = new Set(["builtin", "exec", "noglob", "nocorrect", "time"]);

/** Node types whose statements run in a child shell. */
const SUBSHELL_TYPES = new Set(["subshell", "command_substitution", "process_substitution"]);

/** Every command and process substitution in a subtree, outermost only. */
function substitutionsIn(node: Node): Node[] {
  if (SUBSHELL_TYPES.has(node.type) && node.type !== "subshell") return [node];
  return node.namedChildren.flatMap(substitutionsIn);
}

/** The text of a static word as the path a command opens: a literal leading `~` is a directory `~`. */
function openedPath(word: Word): string {
  return isStatic(word) && word.text.startsWith("~") ? `./${word.text}` : word.text;
}

/**
 * The `name` children of a named function definition, as plain words, or
 * undefined for an anonymous function or a name that is not a plain word.
 */
function functionNames(node: Node): string[] | undefined {
  const nodes = node.childrenForFieldName("name");
  if (nodes.length === 0 || nodes.some((n) => n.type !== "word")) return undefined;
  return nodes.map((n) => n.text.replace(/\\([\s\S])/g, "$1"));
}

/** One walk of a command: its results, and the bytes the command writes before each point. */
class Walker {
  private readonly results: Results = { leaves: [], leafIndex: new Map(), effects: new Map(), unknowns: new Map() };
  /** Something that may have changed files has run: no code is read from disk. */
  private taint = false;
  /** The bytes that writes earlier in the command leave in each resolved path, false when not known. */
  private readonly written = new Map<string, string | false>();

  private readonly options: WalkOptions;
  /** Function names that a definition with an unsafe body redefines, for the whole command. */
  private readonly shadowed: Set<string>;
  private readonly memo: Map<string, unknown>;
  /** Statements visited, shared with the walks of function bodies. */
  private readonly budget: { steps: number };
  /** The top-level source, which every range indexes. */
  private readonly top: string;

  constructor(options: WalkOptions, shadowed: Set<string>, memo: Map<string, unknown>, top: string, budget = { steps: 0 }) {
    this.options = options;
    this.budget = budget;
    this.shadowed = shadowed;
    this.memo = memo;
    this.top = top;
  }

  analysis(): Analysis {
    return {
      leaves: [...this.results.leaves],
      effects: [...this.results.effects.values()],
      unknowns: [...this.results.unknowns.values()],
    };
  }

  // ── Results ────────────────────────────────────────────────────────────────

  /** The place of a node in the top-level source. */
  private range(node: Node, frame: Frame): Range {
    const place = frame.place;
    if ("range" in place) return place.range;
    const clip = (i: number) => Math.min(Math.max(place.offset + i, place.clip[0]), place.clip[1]);
    return utf8Range(this.top, clip(node.startIndex), clip(node.endIndex));
  }

  /**
   * Records an unknown. Equal unknowns, such as those of a node walked
   * again, are recorded once, with the union of their cwds.
   *
   * @param code Why the part is not seen.
   * @param node The part.
   * @param frame The frame of the source that holds the part.
   * @param cwds The directories the part may run in.
   * @param detail Why, where the code alone does not say.
   * @param subject The command part that is not seen.
   * @param leaf The index in the leaves of the simple command that the part is.
   */
  private addUnknown(code: UnknownCode, node: Node, frame: Frame, cwds: Cwds, detail?: string, subject?: string, leaf?: number) {
    const u: Unknown = {
      code,
      range: this.range(node, frame),
      ...(detail ? { detail } : {}),
      ...(subject ? { subject } : {}),
      ...(leaf === undefined ? {} : { leaf }),
    };
    const key = JSON.stringify([u.code, u.range, u.detail, u.subject, u.leaf]);
    const seen = this.results.unknowns.get(key);
    const all = seen === undefined ? cwds : union(seen.cwds, cwds);
    if (all !== undefined) u.cwds = [...all];
    this.results.unknowns.set(key, u);
  }

  /**
   * Records an effect on a file (`path`) or directory (`dir`) from each of
   * `cwds`; a relative target that resolves to several paths marks each
   * `alternative`. A relative target stays as written when the cwds are unknown.
   * Equal effects are recorded once. An effect in read code is marked so.
   */
  private effect(fields: Omit<Effect, "path" | "dir">, target: { path: string } | { dir: string } | undefined, cwds: Cwds, frame?: Frame) {
    const key = target === undefined ? undefined : "path" in target ? "path" : "dir";
    const value = target === undefined ? undefined : "path" in target ? target.path : target.dir;
    const values =
      value === undefined ? [undefined] : value.startsWith("/") ? [posix.normalize(value)] : cwds === undefined ? [value] : cwds.map((d) => posix.join(d, value));
    for (const v of values) {
      const effect: Effect = {
        ...fields,
        ...(v === undefined ? {} : { [key!]: v }),
        ...(frame?.readCode ? { readCode: true as const } : {}),
        ...(values.length > 1 ? { alternative: true as const } : {}),
      };
      this.results.effects.set(canonicalJson(effect), effect);
    }
  }

  /**
   * The canonical form of a path: the parent resolved by the file system, the
   * last component as written. Undefined for a relative path with no cwd.
   */
  private resolve(path: string, cwd: string | undefined): string | undefined {
    if (!path.startsWith("/")) {
      if (cwd === undefined) return undefined;
      path = posix.join(cwd, path);
    }
    const base = posix.basename(path);
    const parent = posix.dirname(path);
    if (base === "" || base === "." || base === "..") return this.options.fs.realpath(path) ?? posix.normalize(path);
    const real = this.options.fs.realpath(parent);
    return real === undefined ? posix.normalize(path) : posix.join(real, base);
  }

  /** Records that `paths` hold `content` after this point; a second write, or a write under several cwds, holds bytes that are not known. */
  private recordWrites(paths: readonly string[], content: string | undefined, cwds: Cwds) {
    for (const path of paths) {
      const keys = path.startsWith("/") ? [this.resolve(path, undefined)] : cwds === undefined ? [] : cwds.map((d) => this.resolve(path, d));
      for (const key of keys) {
        if (key === undefined) continue;
        this.written.set(key, keys.length === 1 && !this.written.has(key) && content !== undefined ? content : false);
      }
    }
  }

  // ── Statements ─────────────────────────────────────────────────────────────

  /**
   * Walks statements in order (`program`, `list`, a brace group, a `do_group`),
   * with the operators between them. A sequence with a background statement
   * runs unordered.
   */
  sequence(node: Node, frame: Frame, scope: Scope, cwds: Cwds): Exit {
    const once = () => {
      let ok = cwds;
      let fail = cwds;
      let op: string | undefined;
      let first = true;
      for (const child of node.children) {
        if (!child.isNamed) {
          op = child.type;
          continue;
        }
        if (child.type === "comment") continue;
        const from = first ? cwds : op === "&&" ? ok : op === "||" ? fail : union(ok, fail);
        const background = isBackground(child);
        const known = background ? new Set(this.results.effects.keys()) : undefined;
        let exit = this.statement(child, frame, scope, from);
        if (known) {
          exit = { ok: from, fail: from };
          if ([...this.results.effects].some(([k, e]) => !known.has(k) && changes(e))) this.addUnknown("background", child, frame, from, "a statement that may change files after the command returns");
        }
        if (first || (op !== "&&" && op !== "||")) [ok, fail] = [exit.ok, exit.fail];
        else if (op === "&&") [ok, fail] = [exit.ok, union(fail, exit.fail)];
        else [ok, fail] = [union(ok, exit.ok), exit.fail];
        first = false;
        op = undefined;
        updateEnv(scope, child, this.shadowed);
      }
      return { ok, fail };
    };
    return node.namedChildren.some(isBackground) ? this.unordered(once) : once();
  }

  /**
   * Walks statements that may run after a write that the walk reaches later:
   * loop iterations, pipeline elements, a background statement and the ones
   * after it. When the first walk sets the taint, they are walked again with
   * the taint set from the start.
   */
  private unordered<T>(once: () => T): T {
    const tainted = this.taint;
    const result = once();
    return tainted || !this.taint ? result : once();
  }

  /**
   * Walks one statement. Each statement counts toward `MAX_STEPS`. A node type
   * that the walk does not model is refused, and the commands in it are still
   * walked.
   */
  private statement(node: Node, frame: Frame, scope: Scope, cwds: Cwds, stdin?: Stdin): Exit {
    if (++this.budget.steps > MAX_STEPS) {
      this.addUnknown("structure", node, frame, cwds, "a command too large to check");
      return { ok: undefined, fail: undefined };
    }
    const same = { ok: cwds, fail: cwds };
    if (node.type === "declaration_command" && this.isPlainExport(node)) {
      for (const child of node.namedChildren) if (child.type === "variable_assignment") this.assignment(child, frame, scope, cwds);
      return same;
    }
    switch (node.type) {
      case "command":
        return this.command(node, frame, scope, cwds, stdin);
      case "redirected_statement":
        return this.redirected(node, frame, scope, cwds);
      case "variable_assignment":
        this.assignment(node, frame, scope, cwds);
        return same;
      case "variable_assignments":
        for (const child of node.namedChildren) this.statement(child, frame, scope, cwds);
        return same;
      case "function_definition":
        return this.functionDefinition(node, frame, scope, cwds);
      case "list":
      case "compound_statement":
        return this.sequence(node, frame, inner(scope), cwds);
      case "subshell":
        this.sequence(node, frame, inner(scope), cwds);
        return same;
      case "negated_command": {
        const exit = this.sequence(node, frame, inner(scope), cwds);
        return { ok: exit.fail, fail: exit.ok };
      }
      case "pipeline":
        return this.pipeline(
          node.namedChildren.filter((c) => c.type !== "comment"),
          frame,
          scope,
          cwds,
        );
      case "test_command":
        this.substitutions(node, frame, scope, cwds);
        return same;
      case "if_statement": {
        const after = this.ifStatement(node, frame, scope, cwds);
        return { ok: after, fail: after };
      }
      case "case_statement": {
        const after = this.caseStatement(node, frame, scope, cwds);
        return { ok: after, fail: after };
      }
      case "for_statement":
        return this.loop(node, cwds, (start) => this.forStatement(node, frame, scope, start));
      case "while_statement":
        return this.loop(node, cwds, (start) => this.whileStatement(node, frame, scope, start));
      default:
        // Still classify every command inside, so that a deny rejects.
        this.addUnknown("structure", node, frame, cwds, `a ${node.type.replaceAll("_", " ")}`);
        for (const part of runnableParts(node)) {
          if (SUBSHELL_TYPES.has(part.type)) this.sequence(part, frame, inner(scope), undefined);
          else this.statement(part, frame, inner(scope), undefined);
        }
        return { ok: undefined, fail: undefined };
    }
  }

  /**
   * Walks a loop from `cwds`. When the body may change directory, walks it
   * once from unknown cwds. When the body ends in other cwds than it started
   * from, walks it again from unknown cwds, and the cwds after the loop are
   * unknown.
   */
  private loop(node: Node, cwds: Cwds, walk: (start: Cwds) => Cwds): Exit {
    const unknown = { ok: undefined, fail: undefined };
    if (changesDir(node)) {
      this.unordered(() => walk(undefined));
      return unknown;
    }
    const end = this.unordered(() => walk(cwds));
    if (sameCwds(end, cwds)) return { ok: cwds, fail: cwds };
    this.unordered(() => walk(undefined));
    return unknown;
  }

  /** Walks the elements of a pipeline, each from `cwds`. */
  private pipeline(elements: Node[], frame: Frame, scope: Scope, cwds: Cwds): Exit {
    return this.unordered(() => {
      let exit: Exit = { ok: cwds, fail: cwds };
      for (const element of elements) exit = this.statement(element, frame, inner(scope), cwds);
      // zsh runs the last element in the current shell; bash and sh in a subshell.
      return { ok: union(cwds, exit.ok), fail: union(cwds, exit.fail) };
    });
  }

  /** Walks every substitution in a subtree. Their output is data; their commands run. */
  private substitutions(node: Node, frame: Frame, scope: Scope, cwds: Cwds) {
    for (const s of substitutionsIn(node)) this.sequence(s, frame, inner(scope), cwds);
  }

  /**
   * Walks an `if` statement. The bindings of a condition reach its branch and
   * every later clause.
   *
   * @returns The cwds after any branch, and after the last condition fails when
   *          there is no `else`.
   */
  private ifStatement(node: Node, frame: Frame, scope: Scope, cwds: Cwds): Cwds {
    const split = (n: Node) => {
      const condition: Node[] = [];
      const body: Node[] = [];
      const clauses: Node[] = [];
      let part = condition;
      for (const child of n.children) {
        if (child.type === "then") part = body;
        else if (child.type === "elif_clause" || child.type === "else_clause") clauses.push(child);
        else part.push(child);
      }
      return { condition, body, clauses };
    };
    // A condition's bindings reach its branch and every later clause.
    let reached = inner(scope);
    const run = (nodes: Node[], start: Cwds, into: Scope) => this.sequenceOf(nodes, frame, into, start);
    const { condition, body, clauses } = split(node);
    const cond = run(condition, cwds, reached);
    let after = union(...Object.values(run(body, cond.ok, inner(reached))));
    let failure = cond.fail;
    let hasElse = false;
    for (const clause of clauses) {
      if (clause.type === "else_clause") {
        hasElse = true;
        after = union(after, ...Object.values(run(clause.children, failure, inner(reached))));
      } else {
        const c = split(clause);
        reached = inner(reached);
        const e = run(c.condition, failure, reached);
        after = union(after, ...Object.values(run(c.body, e.ok, inner(reached))));
        failure = e.fail;
      }
    }
    return hasElse ? after : union(after, failure);
  }

  /**
   * Walks statement nodes in order, each from the union of the cwds after the
   * previous statement's success and failure. For the parts of an `if`,
   * `case` or `while` that keywords separate.
   */
  private sequenceOf(nodes: Node[], frame: Frame, scope: Scope, cwds: Cwds): Exit {
    const statements = nodes.filter((n) => n.isNamed && n.type !== "comment");
    let exit: Exit = { ok: cwds, fail: cwds };
    for (const s of statements) {
      exit = this.statement(s, frame, scope, union(exit.ok, exit.fail));
      updateEnv(scope, s, this.shadowed);
    }
    return exit;
  }

  /** Walks a `case` statement: the substitutions of the value and the patterns, and each item's body. Returns the cwds after any body or none. */
  private caseStatement(node: Node, frame: Frame, scope: Scope, cwds: Cwds): Cwds {
    let after = cwds;
    for (const [i, child] of node.children.entries()) {
      if (node.fieldNameForChild(i) === "value") {
        this.substitutions(child, frame, scope, cwds);
      } else if (child.type === "case_item") {
        const body: Node[] = [];
        for (const [j, part] of child.children.entries()) {
          const field = child.fieldNameForChild(j);
          if (field === "value") this.substitutions(part, frame, scope, cwds);
          else if (field !== "termination" && field !== "fallthrough") body.push(part);
        }
        // A fall-through (`;&`, `;|`) may run a body after an earlier one.
        after = union(after, ...Object.values(this.sequenceOf(body, frame, inner(scope), after)));
      } else if (child.isNamed && child.type !== "comment") {
        this.addUnknown("structure", child, frame, cwds, "an unknown part of a case statement");
      }
    }
    return after;
  }

  /**
   * Walks a `for` body. A loop over at most `forBudget` literal values is
   * unrolled: the body is walked once for each value.
   *
   * @returns The cwds after the last iteration when the loop is unrolled, else
   *          after one iteration.
   */
  private forStatement(node: Node, frame: Frame, scope: Scope, cwds: Cwds): Cwds {
    const variable = node.childForFieldName("variable");
    const body = node.childForFieldName("body");
    const items = node.childrenForFieldName("value").filter((c) => c.isNamed);
    const name = variable?.text;
    if (!body || name === undefined || !isSafeVarName(name)) {
      this.addUnknown("structure", variable ?? node, frame, cwds, "a loop variable that may change what runs");
      this.substitutions(node, frame, scope, cwds);
      return undefined;
    }
    const values = items.map((item) => deliver(item, scope.env));
    const literal = values.every((w) => w !== undefined && isStatic(w) && isSafeLiteral(w.text));
    if (/^\w+$/.test(name) && items.length > 0 && literal && values.length <= scope.forBudget) {
      const budget = Math.max(1, Math.floor(scope.forBudget / values.length));
      let end: Cwds = cwds;
      for (const v of values) {
        const seeded = newScope(undefined, budget);
        seeded.env.set(name, v!.text);
        const exit = this.sequence(body, frame, seeded, end);
        end = union(exit.ok, exit.fail);
      }
      return end;
    }
    for (const item of items) this.substitutions(item, frame, scope, cwds);
    const exit = this.sequence(body, frame, newScope(undefined, scope.forBudget), cwds);
    return union(exit.ok, exit.fail);
  }

  /** Walks a `while` loop: the condition, then the body from the condition's success. Returns the cwds after the condition fails or the body ends. */
  private whileStatement(node: Node, frame: Frame, scope: Scope, cwds: Cwds): Cwds {
    const condition = node.childrenForFieldName("condition").filter((c) => c.isNamed);
    const body = node.childForFieldName("body");
    if (condition.length === 0 || !body) {
      this.addUnknown("structure", node, frame, cwds, "a loop without a condition or body");
      this.substitutions(node, frame, scope, cwds);
      return undefined;
    }
    const cond = this.sequenceOf(condition, frame, newScope(undefined, scope.forBudget), cwds);
    const exit = this.sequence(body, frame, newScope(undefined, scope.forBudget), cond.ok);
    return union(cond.fail, exit.ok, exit.fail);
  }

  /**
   * Whether a declaration command is `export` with no options, whose every
   * argument is an assignment or a safe variable name: it sets and exports
   * variables, as the assignments alone would, and runs nothing else.
   */
  private isPlainExport(node: Node): boolean {
    if (node.child(0)?.text !== "export") return false;
    return node.namedChildren.every((c) => c.type === "variable_assignment" || (c.type === "word" && isSafeVarName(c.text)));
  }

  /** Walks an assignment statement: refuses a name that may change what runs, and walks the substitutions of the value. */
  private assignment(node: Node, frame: Frame, scope: Scope, cwds: Cwds) {
    const name = node.childForFieldName("name");
    if (!name || !isSafeVarName(name.text)) this.addUnknown("structure", node, frame, cwds, "an assignment to a variable that may change what runs");
    const value = node.childForFieldName("value");
    if (value) this.substitutions(value, frame, scope, cwds);
  }

  /**
   * Walks a function definition. Defining a named function runs nothing: its
   * body is walked separately, and decides what a later call records. A
   * clean body (no unknown but background statements, no unsafe redirect on
   * the definition) records the name in the sequence with the body's
   * analysis, which each call records; any other body shadows the name for
   * the whole command. An anonymous function runs
   * at once, in the current shell.
   */
  private functionDefinition(node: Node, frame: Frame, scope: Scope, cwds: Cwds): Exit {
    const body = node.childForFieldName("body");
    if (node.childrenForFieldName("name").length === 0) {
      if (!body) return { ok: undefined, fail: undefined };
      const writes = node.childrenForFieldName("redirect").flatMap((r) => this.redirect(r, frame, scope, cwds) ?? []);
      this.recordWrites(
        writes.map((w) => w.path),
        undefined,
        cwds,
      );
      const exit = this.sequence(body, frame, inner(scope), cwds);
      this.addWrites(writes, cwds, frame);
      return exit;
    }
    const names = functionNames(node);
    if (!names || names.some(runsWithoutCall)) {
      this.addUnknown("structure", node, frame, cwds, "a function that zsh calls by its name, or a name that is not a word");
      return { ok: cwds, fail: cwds };
    }
    const scratch = new Walker(this.options, this.shadowed, this.memo, this.top, this.budget);
    // The body runs at a call, after any write of the command.
    scratch.taint = true;
    const bodyFrame = { ...frame, readFiles: false };
    if (body) scratch.sequence(body, bodyFrame, newScope(), undefined);
    const redirectsSafe = node.childrenForFieldName("redirect").every((r) => {
      const kind = classifyRedirect(r, scope.env).kind;
      return kind === "safe" || kind === "read";
    });
    const result = scratch.analysis();
    const clean = body !== null && redirectsSafe && result.unknowns.every((u) => u.code === "background");
    const readOnly = result.effects.every((e) => !changes(e));
    for (const name of names) {
      if (clean) scope.funcs.set(name, { readOnly, ...result });
      else this.shadowed.add(name);
    }
    const after = body && changesDir(body) ? undefined : cwds;
    return { ok: after, fail: after };
  }

  // ── Redirected statements ──────────────────────────────────────────────────

  /**
   * Walks the substitutions of one redirect and refuses an unmodelled one.
   * Returns the written path, the mode of the write and the redirect's range,
   * or undefined when it does not write.
   */
  private redirect(r: Node, frame: Frame, scope: Scope, cwds: Cwds): { path: string; mode: WriteMode; range: Range } | undefined {
    // A heredoc's other children are the rest of its line, walked as statements.
    const expanded = r.type === "heredoc_redirect" ? r.children.filter((c) => c.type === "heredoc_body") : [r];
    for (const e of expanded) this.substitutions(e, frame, scope, cwds);
    const c = classifyRedirect(r, scope.env);
    if (c.kind === "unmodelled") this.addUnknown("redirect", r, frame, cwds);
    if (c.kind === "read") this.effect({ kind: "read", via: "redirect", range: this.range(r, frame) }, c.path === undefined ? undefined : { path: c.path }, cwds, frame);
    return c.kind === "write" ? { path: c.path, mode: c.mode, range: this.range(r, frame) } : undefined;
  }

  /** Adds a write effect for each redirect that writes, and marks the command's files as changed (`taint`) when there is one. */
  private addWrites(writes: readonly { path: string; mode: WriteMode; range: Range }[], cwds: Cwds, frame: Frame) {
    for (const w of writes) this.effect({ kind: "write", mode: w.mode, via: "redirect", range: w.range }, { path: w.path }, cwds, frame);
    if (writes.length > 0) this.taint = true;
  }

  /**
   * Walks a `redirected_statement` as zsh reads it (`redirectedParts`): the
   * body with its redirects, then the chain or pipeline that a heredoc's line
   * continues into. A line that zsh may group otherwise is refused, and the
   * commands in it are still walked.
   */
  private redirected(node: Node, frame: Frame, scope: Scope, cwds: Cwds): Exit {
    const parts = redirectedParts(node);
    if (!parts) {
      this.addUnknown("structure", node, frame, cwds, "a heredoc line that zsh may group otherwise");
      for (const part of runnableParts(node)) {
        if (SUBSHELL_TYPES.has(part.type)) this.sequence(part, frame, inner(scope), undefined);
        else this.statement(part, frame, inner(scope), undefined);
      }
      return { ok: undefined, fail: undefined };
    }
    for (const w of parts.words) this.addUnknown("redirect", w, frame, cwds, "a word after a redirect target");
    const once = (): Exit => {
      let exit: Exit;
      const body = parts.body;
      const kids = body?.type === "list" ? body.namedChildren.filter((c) => c.type !== "comment") : [];
      if (kids.length === 2) {
        // zsh applies the redirects of an `&&`/`||` chain to its last command,
        // in the directory that the chain reaches.
        const op = body!.children.find((c) => !c.isNamed && (c.type === "&&" || c.type === "||"))?.type;
        const left = this.statement(kids[0]!, frame, scope, cwds);
        updateEnv(scope, kids[0]!, this.shadowed);
        const from = op === "&&" ? left.ok : op === "||" ? left.fail : union(left.ok, left.fail);
        const e = this.redirectedBody(parts, kids[1]!, frame, scope, from);
        exit = op === "&&" ? { ok: e.ok, fail: union(left.fail, e.fail) } : op === "||" ? { ok: union(left.ok, e.ok), fail: e.fail } : e;
      } else {
        exit = this.redirectedBody(parts, body, frame, scope, cwds);
      }
      if (parts.restOp === "|") return this.pipeline(parts.rest, frame, scope, cwds);
      for (const element of parts.rest) {
        if (parts.restOp === "&&") {
          const e = this.statement(element, frame, scope, exit.ok);
          exit = { ok: e.ok, fail: union(exit.fail, e.fail) };
        } else {
          const e = this.statement(element, frame, scope, exit.fail);
          exit = { ok: union(exit.ok, e.ok), fail: e.fail };
        }
      }
      return exit;
    };
    return parts.restOp === "|" ? this.unordered(once) : once();
  }

  /**
   * Walks the redirects of a redirected statement, then `body`, which they
   * apply to, with the stdin of its one heredoc or herestring. For
   * `cat > f <<'EOF'`, records the heredoc as the bytes of f.
   */
  private redirectedBody(parts: RedirectedParts, body: Node | undefined, frame: Frame, scope: Scope, cwds: Cwds): Exit {
    const writes = parts.redirects.flatMap((r) => this.redirect(r, frame, scope, cwds) ?? []);
    const heredocs = parts.redirects.filter((r) => r.type === "heredoc_redirect");
    // `cat > f <<'EOF'` leaves the heredoc in f, for code that later reads f.
    const only = heredocs.length === 1 && parts.redirects.length === 2 && writes.length === 1 ? heredocContent(heredocs[0]!, frame.src) : undefined;
    const catIsCat = !scope.funcs.has("cat") && !this.shadowed.has("cat");
    const content =
      only !== undefined && catIsCat && writes[0]!.mode === "truncate" && parts.words.length === 0 && parts.restOp !== "||" && parts.restOp !== "|" && isBareCat(body)
        ? only
        : undefined;
    // The shell opens the files before the body runs.
    this.recordWrites(
      writes.map((w) => w.path),
      content,
      cwds,
    );
    const inputs = parts.redirects.filter((r) => r.type === "heredoc_redirect" || r.type === "herestring_redirect");
    const stdin = inputs.length === 1 ? stdinOf(inputs[0]!, frame.src, scope.env) : undefined;
    const exit: Exit = body ? this.statement(body, frame, scope, cwds, stdin) : { ok: cwds, fail: cwds };
    this.addWrites(writes, cwds, frame);
    return exit;
  }

  // ── Commands ───────────────────────────────────────────────────────────────

  /**
   * The words of a command's arguments. A substitution argument (`$(…)`,
   * `"$(…)"`, a quoted string of text and substitutions) runs its commands and
   * gives one dynamic word; a process substitution gives the static word
   * `/dev/fd`. Byte-adjacent nodes (`--include=*.{ts,tsx}`) are one dynamic
   * word. A refused argument gives a dynamic word of its text.
   *
   * @returns The words, and the node of each word (the first node of a joined
   *          word). Undefined when a child is not an argument or a prefix
   *          assignment.
   */
  private words(node: Node, frame: Frame, scope: Scope, cwds: Cwds): { words: Word[]; nodes: Node[] } | undefined {
    let broken = false;
    const words: Word[] = [];
    const nodes: Node[] = [];
    for (const [i, child] of node.children.entries()) {
      const field = node.fieldNameForChild(i);
      if (!child.isNamed || child.type === "comment" || field === "name") continue;
      if (child.type === "variable_assignment") {
        const name = child.childForFieldName("name");
        const value = child.childForFieldName("value");
        if (!name || !isSafeVarName(name.text)) this.addUnknown("structure", child, frame, cwds, "an assignment to a variable that may change what runs");
        if (value && substitutionsIn(value).length > 0) {
          this.addUnknown("dirty-subst", child, frame, cwds, "a substitution in a prefix assignment");
          this.substitutions(value, frame, scope, cwds);
        }
        continue;
      }
      if (field !== "argument") {
        this.addUnknown("structure", child, frame, cwds, `a ${child.type.replaceAll("_", " ")} in a command`);
        this.substitutions(child, frame, scope, cwds);
        broken = true;
        continue;
      }
      const subs = substitutionsIn(child);
      if (subs.length > 0) {
        for (const s of subs) this.sequence(s, frame, inner(scope), cwds);
        if (child.type === "process_substitution") words.push({ text: "/dev/fd", knowledge: "static" });
        else if (isSubstitutionWord(child)) words.push({ text: child.text, knowledge: "dynamic" });
        else {
          this.addUnknown("dirty-subst", child, frame, cwds, "a substitution joined to other text");
          words.push({ text: child.text, knowledge: "dynamic" });
        }
        nodes.push(child);
        continue;
      }
      const word = deliver(child, scope.env, true);
      if (!word) this.addUnknown("structure", child, frame, cwds, "a word whose text the check cannot read");
      words.push(word ?? { text: child.text, knowledge: "dynamic" });
      nodes.push(child);
    }
    if (broken) return undefined;
    // Join byte-adjacent nodes: the grammar splits a word at a glob or brace part.
    const joinedWords: Word[] = [];
    const joinedNodes: Node[] = [];
    for (let i = 0; i < nodes.length; ) {
      let j = i;
      while (j + 1 < nodes.length && nodes[j]!.endIndex === nodes[j + 1]!.startIndex) j++;
      joinedNodes.push(nodes[i]!);
      joinedWords.push(j === i ? words[i]! : { text: frame.src.slice(nodes[i]!.startIndex, nodes[j]!.endIndex), knowledge: "dynamic" });
      i = j + 1;
    }
    return { words: joinedWords, nodes: joinedNodes };
  }

  /**
   * Walks a simple command. Code that it runs (a `-c` body, `eval` code, a
   * wrapped command, code that it reads from a file) is walked in place of
   * the command. A code-taking builtin whose code is not walked is a
   * `code-builtin` unknown. Else the command is judged and recorded as a
   * leaf, after the walk of an action host's actions.
   */
  private command(node: Node, frame: Frame, scope: Scope, cwds: Cwds, stdin = frame.stdin): Exit {
    const unknown = { ok: undefined, fail: undefined };
    const nameNode = node.childForFieldName("name")?.namedChild(0) ?? null;
    if (nameNode) this.substitutions(nameNode, frame, scope, cwds);
    const extracted = this.words(node, frame, scope, cwds);
    const nameWord = nameNode ? deliver(nameNode, scope.env) : undefined;
    if (!nameNode || !nameWord || !isStatic(nameWord)) {
      this.addUnknown("dynamic", nameNode ?? node, frame, cwds, "a command name with no value until it runs");
      return unknown;
    }
    const written = nameWord.text;
    const name = stripCommandPath(written);
    if (!extracted) return DIR_CHANGERS.has(name) || CODE_TAKING_BUILTINS.has(name) ? unknown : { ok: cwds, fail: cwds };
    const { words, nodes } = extracted;
    const text = [written, ...words.map((w) => w.text)].join(" ");

    const targets = builtinBindTargets(name, words);
    if (
      builtinArgsReadValue(name, words) ||
      targets === undefined ||
      !targets.every(isSafeVarName) ||
      this.shadowed.has(written)
    ) {
      this.addUnknown("code-builtin", node, frame, cwds, undefined, text);
      return CODE_TAKING_BUILTINS.has(name) || DIR_CHANGERS.has(name) ? unknown : { ok: cwds, fail: cwds };
    }

    const func = scope.funcs.get(written);
    if (func) {
      this.functionCall(func, node, frame, cwds);
      return { ok: cwds, fail: cwds };
    }

    const prefixPath = node.children.some((c) => c.type === "variable_assignment" && SEARCH_PATH_PARAMS.has(assignedName(c) ?? ""));
    const pathKnown = scope.pathKnown && !prefixPath;

    if (frame.depth < NESTED_MAX_DEPTH) {
      const inner = this.innerSource(name, node, words, nodes, frame);
      if (inner) {
        const sameShell = name === "time" || name === "eval";
        // A copy that shares the variables and functions: `eval` defines functions for the rest.
        const innerScope = sameShell ? { ...inner.scope(scope), pathKnown } : newScope();
        const exit = this.nested(inner.src, inner.place, frame, node, innerScope, cwds, frame.readFiles, inner.readsStdin ? stdin : undefined);
        if (name === "eval") {
          const after = keepsCwds(exit, cwds) ? cwds : undefined;
          return { ok: after, fail: after };
        }
        return name === "time" ? exit : { ok: cwds, fail: cwds };
      }
    }

    const reader = this.options.readers?.get(name);
    if (reader && frame.readFiles && frame.depth < NESTED_MAX_DEPTH) {
      const bodies = this.readCode(reader, words, cwds, pathKnown ? (this.options.searchPath ?? []) : []);
      if (bodies) {
        const place = { range: this.range(node, frame) };
        const sourced = CODE_TAKING_BUILTINS.has(name);
        let after: Cwds = cwds;
        for (const body of bodies) {
          const start: Cwds = body.dir === undefined ? undefined : [body.dir];
          // A sourced file runs in the current shell, with its `$path`.
          const bodyScope = newScope(undefined, FOR_UNROLL_CAP, sourced && pathKnown);
          const exit = this.nested(body.src, place, { ...frame, readCode: true }, node, bodyScope, start, true);
          if (sourced && !keepsCwds(exit, start)) after = undefined;
        }
        return { ok: after, fail: after };
      }
    }

    if (CODE_TAKING_BUILTINS.has(name)) {
      this.addUnknown("code-builtin", node, frame, cwds, undefined, text);
      return unknown;
    }

    const leaf: Leaf = { name, words };
    const key = leafKey(leaf);
    let c = this.options.classify(leaf);

    let hostWords = words;
    if (frame.depth < NESTED_MAX_DEPTH) {
      const actions = hostActions(name, words);
      const tree = actions && parse(this.options.parser, actions.inner);
      if (actions && tree?.ok) {
        tree.tree.delete();
        const effects = this.results.effects.size;
        const place = { range: this.range(node, frame) };
        this.nested(actions.inner, place, frame, node, newScope(), actions.foreignCwd ? undefined : cwds, frame.readFiles && !actions.foreignCwd);
        // A relative path in an action that runs elsewhere names another file.
        if (actions.foreignCwd && this.results.effects.size > effects) this.addUnknown("inner-code", node, frame, undefined, "an action that writes outside the current directory");
        hostWords = actions.words;
        c = this.options.classify({ name, words: hostWords });
      }
    }

    const shows = name === "uv" ? wrapperOperands(name, words, true) : undefined;
    const shown = shows && !shows.code ? words[shows.inner] : undefined;
    const runs =
      shown && isStatic(shown) ? { name: stripCommandPath(shown.text), words: words.slice(shows!.inner + 1), nodes: nodes.slice(shows!.inner + 1) } : undefined;
    const range = this.range(node, frame);
    const id = JSON.stringify([range, key]);
    const index = this.results.leafIndex.get(id) ?? this.results.leaves.length;
    const fields = { range, leaf: index };
    this.leafEffects(name, hostWords, c, hostWords === words, fields, frame, cwds);
    this.pythonEffects(runs ?? { name, words, nodes }, fields, frame, cwds, stdin);
    this.unknownCall(name, hostWords, c, node, frame, cwds, text, index);
    const record: WalkLeaf = { name, words: hostWords, class: c, range, readCode: frame.readCode, cwds, key };
    if (runs) record.shows = { name: runs.name, words: runs.words };
    this.results.leaves[index] = record;
    this.results.leafIndex.set(id, index);

    if (name === "cd" || name === "chdir" || name === "pushd") return { ok: enter(cwds, cdTarget(name, words)), fail: cwds };
    if (name === "popd") return unknown;
    return { ok: cwds, fail: cwds };
  }

  /**
   * Records a call of a function at the call's place: the leaves of its
   * body, with the call's range and cwds, their effects and unknowns, and
   * its background statements. The body was walked with unknown cwds: a
   * relative target resolves against the call's cwds, and an unknown of the
   * body that may run in any directory gets the call's cwds.
   *
   * @param func The function's body, as its definition walked it.
   * @param node The call's node.
   * @param frame The frame of the source that holds the call.
   * @param cwds The directories the call may run in.
   */
  private functionCall(func: FunctionBody, node: Node, frame: Frame, cwds: Cwds) {
    const range = this.range(node, frame);
    const index = func.leaves.map((leaf) => {
      const id = JSON.stringify([range, leaf.key]);
      const i = this.results.leafIndex.get(id) ?? this.results.leaves.length;
      this.results.leaves[i] = { ...leaf, range, readCode: frame.readCode, cwds };
      this.results.leafIndex.set(id, i);
      return i;
    });
    const leaf = (i: number | undefined) => (i === undefined ? {} : { leaf: index[i]! });
    for (const { path, dir, leaf: i, ...e } of func.effects) {
      this.effect({ ...e, range, ...leaf(i) }, path !== undefined ? { path } : dir !== undefined ? { dir } : undefined, cwds, frame);
    }
    for (const u of func.unknowns) this.addUnknown(u.code, node, frame, u.cwds ?? cwds, u.detail, u.subject, u.leaf === undefined ? undefined : index[u.leaf]);
    if (!func.readOnly) this.taint = true;
  }

  /**
   * Records what a simple command does by its command data, known or not:
   * one effect per effect of its class, and a possible run effect
   * when a config file of its `runs` items may make it load code. A file
   * target that starts with a literal `~` names a directory `~`. Marks
   * the command's files as changed (`taint`) when it writes, runs code or
   * changes the system, and records the written paths for code that later
   * reads them.
   *
   * @param name The command name.
   * @param words The words that the class is of.
   * @param c The command's class.
   * @param ownWords The class is of the command's own words, not of the host
   *                 words left after `find -exec` actions: a target that the
   *                 actions' words would hide is not known.
   * @param fields The range of the command and its index in the leaves.
   * @param frame The frame of the source that holds the command.
   * @param cwds The directories the command may run in.
   */
  private leafEffects(name: string, words: readonly Word[], c: LeafClass, ownWords: boolean, fields: Pick<Effect, "range" | "leaf">, frame: Frame, cwds: Cwds) {
    const paths: string[] = [];
    for (const e of c.effects) {
      const base: Omit<Effect, "path" | "dir"> = {
        kind: e.kind,
        ...(e.mode ? { mode: e.mode } : {}),
        via: "rule",
        command: name,
        ...fields,
        ...(e.possible ? { possible: true as const } : {}),
        ...(e.inPlace ? { inPlace: true as const } : {}),
        ...(e.fromInput ? { fromInput: true as const } : {}),
        ...(e.unknownTarget || (!ownWords && e.target) ? { unknownTarget: true as const } : {}),
      };
      const value = ownWords ? e.target?.value : undefined;
      if (e.kind === "net") {
        this.effect({ ...base, ...(value === undefined ? {} : netTarget(value)) }, undefined, cwds, frame);
        continue;
      }
      const path = value === undefined ? undefined : value.startsWith("~") ? `./${value}` : value;
      this.effect(base, path === undefined ? undefined : { path }, cwds, frame);
      if (path !== undefined && e.kind === "write" && e.mode !== "delete") paths.push(path);
    }
    if (c.runs.length > 0 && (this.taint || cwds === undefined || cwds.some((d) => this.options.runsCode?.(c.runs, words, d, this.options.fs) ?? true))) {
      this.effect({ kind: "run", via: "rule", command: name, ...fields, possible: true }, undefined, cwds, frame);
      this.taint = true;
    }
    this.recordWrites(paths, undefined, cwds);
    if (c.effects.some(changes)) this.taint = true;
  }

  /**
   * Records the files that a command's inline python writes: a `-c` word, or
   * its stdin. A target that is not a literal counts only when the code also
   * reads a file: code that reads nothing generates its output rather than
   * rewriting an input. Marks the command's files as changed (`taint`) when
   * it writes a known path.
   *
   * @param runs The command that may be python, with the node of each word:
   *             the command itself, or the command that `uv run` runs.
   * @param fields The range of the command and its index in the leaves.
   * @param frame The frame of the source that holds the command.
   * @param cwds The directories the command may run in.
   * @param stdin The command's stdin from a heredoc or herestring.
   */
  private pythonEffects(
    runs: { name: string; words: readonly Word[]; nodes: readonly Node[] },
    fields: Pick<Effect, "range" | "leaf">,
    frame: Frame,
    cwds: Cwds,
    stdin: Stdin | undefined,
  ) {
    const python = this.options.pythonParser ? inlinePython(runs.name, runs.words, runs.nodes, stdin) : undefined;
    if (!python) return;
    const found = pythonWrites(this.options.pythonParser!, python.text, python.dynamic);
    const paths: string[] = [];
    for (const t of found.targets) {
      if (t.path === undefined && !found.reads) continue;
      this.effect({ kind: "write", mode: t.mode, via: "python", ...fields }, t.path === undefined ? undefined : { path: t.path }, cwds, frame);
      if (t.path !== undefined) paths.push(t.path);
    }
    this.recordWrites(paths, undefined, cwds);
    if (paths.length > 0) this.taint = true;
  }

  /**
   * Records an unknown for a classified simple command that its data do not
   * know. A call that is not known marks the command's files as changed
   * (`taint`): it may do anything.
   *
   * @param name The command name.
   * @param words The words that the class is of.
   * @param c The command's class.
   * @param node The command's node.
   * @param frame The frame of the source that holds the command.
   * @param cwds The directories the command may run in.
   * @param text The command as written, the subject of the unknown.
   * @param leaf The command's index in the leaves.
   */
  private unknownCall(name: string, words: readonly Word[], c: LeafClass, node: Node, frame: Frame, cwds: Cwds, text: string, leaf: number) {
    if (c.known) return;
    this.taint = true;
    this.addUnknown(this.dynamicReason(name, words) ? "dynamic" : "unknown-command", node, frame, cwds, undefined, text, leaf);
  }

  /**
   * Whether the words that are not static are why a command is not known:
   * read as written, they would match a `calls` pattern.
   *
   * @param name The command name.
   * @param words The command's words.
   */
  private dynamicReason(name: string, words: readonly Word[]): boolean {
    if (words.every(isStatic)) return false;
    return this.options.classify({ name, words: words.map((w) => ({ text: w.text, knowledge: "static" })) }).known;
  }

  /**
   * The code that a shell runs from `-c`, the code that `eval` runs, or the
   * command that an exec-wrapper runs. `eval` joins its arguments with single
   * spaces, as zsh does, after a leading `-` or `--`, and runs them in the
   * current shell. A single-quoted `-c` body or lone `eval` argument and a
   * wrapped command map to their place in the source; any other quoting
   * changes the body's text from the source, so its parts map to the whole
   * command.
   *
   * @returns The source, its place, the scope it runs in, and whether it reads
   *          the command's stdin (`eval` code and a wrapped command). Undefined when the
   *          command runs no such code, a code word is not static, or xargs
   *          replaces a string in the command.
   */
  private innerSource(
    name: string,
    node: Node,
    words: readonly Word[],
    nodes: readonly Node[],
    frame: Frame,
  ): { src: string; place: Place; scope: (s: Scope) => Scope; readsStdin: boolean } | undefined {
    const host = { range: this.range(node, frame) };
    const code = (i: number | undefined) => {
      const w = i === undefined ? undefined : words[i];
      if (!w || !isStatic(w)) return undefined;
      const n = nodes[i!]!;
      const place: Place = n.type === "raw_string" ? this.shift(frame, n.startIndex + 1, node) : host;
      return { src: w.text, place, scope: () => newScope(), readsStdin: false };
    };
    if (name === "eval") {
      const skip = words[0] && isStatic(words[0]) && (words[0].text === "-" || words[0].text === "--") ? 1 : 0;
      const args = words.slice(skip);
      if (!args.every(isStatic)) return undefined;
      const place: Place = args.length === 1 && nodes[skip]!.type === "raw_string" ? this.shift(frame, nodes[skip]!.startIndex + 1, node) : host;
      return { src: args.map((w) => w.text).join(" "), place, scope: (s) => s, readsStdin: true };
    }
    const shell = shellCodeIndex(name, words);
    if (shell !== undefined) return code(shell);
    const operands = wrapperOperands(name, words);
    if (!operands) return undefined;
    // xargs puts each stdin item in place of a replacement string, also in code.
    if (name === "xargs" && words.slice(0, operands.inner).some((w) => /^-[Ii]|^--replace/.test(w.text))) return undefined;
    if (operands.code) return code(operands.inner);
    const first = nodes[operands.inner];
    if (!first) return undefined;
    let src = frame.src.slice(first.startIndex, node.endIndex);
    if (name === "xargs") src += ` ${XARGS_STDIN}`;
    // xargs reads its stdin as arguments: the command it runs does not get it.
    return { src, place: this.shift(frame, first.startIndex, node), scope: (s) => inner(s), readsStdin: name !== "xargs" };
  }

  /** The place of a nested source that starts at index `start` of the frame's source, clipped to `node`. */
  private shift(frame: Frame, start: number, node: Node): Place {
    const place = frame.place;
    if ("range" in place) return place;
    const clip = (i: number) => Math.min(Math.max(place.offset + i, place.clip[0]), place.clip[1]);
    return { offset: place.offset + start, clip: [clip(node.startIndex), clip(node.endIndex)] };
  }

  /**
   * Parses and walks a nested source one level deeper. A source that does not
   * parse is refused at `node`. `stdin`: the stdin of a wrapped command.
   */
  private nested(src: string, place: Place, frame: Frame, node: Node, scope: Scope, cwds: Cwds, readFiles: boolean, stdin?: Stdin): Exit {
    const parsed = parse(this.options.parser, src);
    if (!parsed.ok) {
      this.addUnknown("unparsed", node, frame, cwds, parsed.unknown.detail);
      return { ok: undefined, fail: undefined };
    }
    try {
      const child: Frame = { src, place, depth: frame.depth + 1, readCode: frame.readCode, readFiles, ...(stdin ? { stdin } : {}) };
      return this.sequence(parsed.tree.rootNode, child, scope, cwds);
    } finally {
      parsed.tree.delete();
    }
  }

  /**
   * The code a command reads, from every directory it may run in. Undefined
   * when the reader declines in some directory or finds no command: zero
   * commands would show nothing unknown with nothing read.
   */
  private readCode(reader: Reader, words: readonly Word[], cwds: Cwds, searchPath: readonly string[]): { src: string; dir: string | undefined }[] | undefined {
    const given = words.map((w) => (isStatic(w) ? { text: openedPath(w), knowledge: w.knowledge } : w));
    const read = this.fileReader();
    const bodies: { src: string; dir: string | undefined }[] = [];
    const take = (cwd: string | undefined) => {
      const code: Code | undefined = reader(given, cwd, read, this.memo, searchPath);
      if (!code) return false;
      for (const src of code.commands) bodies.push({ src, dir: code.dir });
      return true;
    };
    const took = cwds === undefined ? take(undefined) : cwds.every(take);
    return took && bodies.length > 0 ? bodies : undefined;
  }

  /** A file reader that sees writes earlier in the command, and nothing from disk once the taint is set. */
  private fileReader(): ReadFile {
    return (path) => {
      const key = this.resolve(path, undefined);
      if (key === undefined) return false;
      const bytes = this.written.get(key);
      if (bytes !== undefined) return bytes;
      if (this.taint) return false;
      if (!this.options.fs.exists(key)) return undefined;
      return this.options.fs.readFile(key) ?? false;
    };
  }
}

/** A copy of a scope for a block that runs once at its place: the variables go in, the functions do not. */
function inner(scope: Scope): Scope {
  return newScope(scope.env, scope.forBudget, scope.pathKnown);
}

/**
 * The outermost commands, redirected statements, subshells and substitutions
 * in a subtree: what runs in a node that the walk does not model.
 */
function runnableParts(node: Node): Node[] {
  return node.namedChildren.flatMap((c) =>
    c.type === "command" || c.type === "redirected_statement" || SUBSHELL_TYPES.has(c.type) ? [c] : runnableParts(c),
  );
}

/**
 * The bytes that a heredoc gives on stdin, when the source shows them: the
 * body has no expansion, and with an unquoted delimiter no backslash, whose
 * escapes zsh removes. `<<-` removes leading tabs.
 */
function heredocContent(hr: Node, src: string): string | undefined {
  const { text, dynamic } = heredocText(hr, src);
  const quoted = /['"\\]/.test(hr.children.find((c) => c.type === "heredoc_start")?.text ?? "");
  if (dynamic || (!quoted && text.includes("\\"))) return undefined;
  return hr.children.some((c) => c.type === "<<-") ? text.replace(/^\t+/gm, "") : text;
}

/** The stdin that a heredoc or herestring gives: its text, and whether the shell expands it. */
function stdinOf(r: Node, src: string, env: Env): Stdin | undefined {
  if (r.type === "heredoc_redirect") {
    const heredoc = heredocText(r, src);
    // `<<-` removes leading tabs.
    return r.children.some((c) => c.type === "<<-") ? { ...heredoc, text: heredoc.text.replace(/^\t+/gm, "") } : heredoc;
  }
  const word = r.namedChildren.at(-1);
  if (!word) return undefined;
  const delivered = deliver(word, env);
  // zsh ends a herestring with a newline.
  return delivered?.knowledge === "static" ? { text: `${delivered.text}\n`, dynamic: false } : { text: `${unquotedText(word)}\n`, dynamic: true };
}

/**
 * The code of inline python: the `-c` word, or the stdin when python reads
 * its code there. A `-c` word whose value is only known when it runs gives
 * its text with the quotes removed and the expansions as written.
 *
 * @param name The command name.
 * @param words The command's words.
 * @param nodes The node of each word.
 * @param stdin The command's stdin from a heredoc or herestring.
 *
 * @returns The code and whether the shell expands it, or undefined when the
 *          command runs no inline python.
 */
function inlinePython(name: string, words: readonly Word[], nodes: readonly Node[], stdin: Stdin | undefined): Stdin | undefined {
  const source = pythonSource(posix.basename(name), words);
  if (source?.kind === "stdin") return stdin;
  if (source === undefined) return undefined;
  const word = words[source.word]!;
  if (isStatic(word)) return { text: word.text.slice(source.offset), dynamic: false };
  // A word joined from several nodes has no one node to unquote.
  const node = nodes[source.word]!;
  return node.text === word.text ? { text: unquotedText(node).slice(source.offset), dynamic: true } : undefined;
}

/** Whether a statement runs in the background (`a &`). */
function isBackground(node: Node): boolean {
  const next = node.nextSibling;
  return next !== null && (next.type === "&" || next.type === "&|" || next.type === "&!");
}

/** Whether a word is one substitution: `$(…)` or `"$(…)"`, or a quoted string of text and substitutions. */
function isSubstitutionWord(node: Node): boolean {
  if (node.type === "command_substitution") return true;
  if (node.type !== "string") return false;
  const kids = node.namedChildren;
  return kids.some((k) => k.type === "command_substitution") && kids.every((k) => k.type === "string_content" || k.type === "command_substitution");
}

/** Whether a command node is `cat` with no words, so that its output is its stdin. */
function isBareCat(body: Node | undefined): boolean {
  if (body?.type !== "command" || body.namedChildCount !== 1) return false;
  return posix.basename(body.childForFieldName("name")?.text ?? "") === "cat";
}

/**
 * Whether a subtree may change the shell's directory outside a child shell: a
 * directory builtin, `source`, `eval` or a dynamic command name, also behind
 * same-shell prefixes.
 */
function changesDir(node: Node): boolean {
  if (SUBSHELL_TYPES.has(node.type)) return false;
  if (node.type === "command") {
    const words = [node.childForFieldName("name"), ...node.childrenForFieldName("argument")].map((n) => n?.namedChild(0) ?? n);
    for (const w of words) {
      if (!w || /[$`*?[{]/.test(w.text)) return true;
      const name = stripCommandPath(w.text.replace(/^['"]|['"]$/g, ""));
      if (DIR_CHANGERS.has(name) || name === "source" || name === "." || name === "eval") return true;
      if (!SAME_SHELL_PREFIXES.has(name)) break;
    }
  }
  return node.namedChildren.some(changesDir);
}

/** Builtins whose normal action binds names that a token scan cannot list. */
const NAMESPACE_MUTATING = new Set([
  "read",
  "print",
  "mapfile",
  "readarray",
  "getopts",
  "set",
  "unset",
  "export",
  "eval",
  "source",
  ".",
  "let",
  "declare",
  "typeset",
  "local",
  "readonly",
]);

/** Control-flow and grouping containers whose named children are all statements. */
const STATEMENT_CONTAINERS = new Set([
  "if_statement",
  "elif_clause",
  "else_clause",
  "list",
  "pipeline",
  "do_group",
  "compound_statement",
  "negated_command",
]);

/**
 * Adds to `out` the names that a statement may bind in its sequence. Bindings
 * in a child shell do not count.
 *
 * @param node The statement.
 * @param out The names found so far.
 * @param isFunction Whether a command name calls a function.
 *
 * @returns False when the names cannot be listed: a builtin that binds names, an
 *          assignment to a name that is not plain, a declaration, a command name
 *          that is not literal, a call to a function, an anonymous function, `=~`,
 *          or a node type the scan does not model.
 */
function bindings(node: Node, out: Set<string>, isFunction: (name: string) => boolean): boolean {
  const t = node.type;
  const recurse = (c: Node) => bindings(c, out, isFunction);
  const fields = (only?: readonly string[]) =>
    node.children.every((c, i) => !c.isNamed || c.type === "comment" || (only && !only.includes(node.fieldNameForChild(i) ?? "")) || recurse(c));
  if (SUBSHELL_TYPES.has(t) || t === "comment") return true;
  // `=~` sets `match`, `mbegin` and `mend`.
  if (t === "test_command") return !node.text.includes("=~");
  if (t === "variable_assignment") {
    const name = node.childForFieldName("name")?.text;
    if (name === undefined || !/^\w+$/.test(name)) return false;
    out.add(name);
    return true;
  }
  if (t === "for_statement") {
    const name = node.childForFieldName("variable")?.text;
    if (name === undefined || !/^\w+$/.test(name)) return false;
    out.add(name);
    return fields(["body"]);
  }
  if (t === "while_statement") return fields(["condition", "body"]);
  if (t === "case_statement") return node.namedChildren.filter((c) => c.type === "case_item").every(recurse);
  if (t === "case_item") return node.children.every((c, i) => !c.isNamed || c.type === "comment" || node.fieldNameForChild(i) === "value" || recurse(c));
  if (t === "redirected_statement") {
    const parts = redirectedParts(node);
    return parts !== undefined && [parts.body, ...parts.rest].every((s) => s === undefined || recurse(s));
  }
  if (t === "command") {
    // The command behind same-shell prefixes and `command`.
    const words = [node.childForFieldName("name"), ...node.childrenForFieldName("argument")].map((n) => n?.text);
    let i = 0;
    while (words[i] !== undefined && (SAME_SHELL_PREFIXES.has(stripCommandPath(words[i]!)) || words[i] === "command" || words[i] === "-")) i++;
    const name = words[i];
    if (name === undefined || /[$`*?[{'"\\]/.test(name) || isFunction(name)) return false;
    const stripped = stripCommandPath(name);
    if (stripped === "printf") {
      // `-v NAME` binds NAME.
      for (let j = i + 1; j < words.length; j++) {
        const a = words[j]!;
        if (a === "--" || !a.startsWith("-")) break;
        if (a === "-v") {
          const target = words[j + 1];
          if (target === undefined || !/^\w+$/.test(target)) return false;
          out.add(target);
          j++;
        } else if (a.includes("v")) return false;
      }
      return true;
    }
    return !NAMESPACE_MUTATING.has(stripped);
  }
  // A named definition binds nothing; an anonymous function runs at once.
  if (t === "function_definition") return node.childrenForFieldName("name").length > 0;
  if (STATEMENT_CONTAINERS.has(t)) return fields();
  return false;
}

/** The parameter that an assignment binds, without a subscript (`path[1]=x` binds `path`); undefined when it has no name. */
function assignedName(assignment: Node): string | undefined {
  return assignment.childForFieldName("name")?.text.replace(/\[.*$/s, "");
}

/**
 * Updates a sequence's known variables after one statement. A literal
 * assignment binds its name; any other statement drops the names it may
 * bind, or every name when they cannot be listed. `$path` is no longer
 * known once a statement may bind `PATH` or `path`.
 */
function updateEnv(scope: Scope, node: Node, shadowed?: ReadonlySet<string>) {
  const env = scope.env;
  if (node.type === "variable_assignment") {
    const nameNode = node.childForFieldName("name");
    if (!nameNode) {
      scope.pathKnown = false;
      return;
    }
    const partial = nameNode.type === "subscript" || node.children.some((c) => c.type === "+=");
    const name = assignedName(node)!;
    if (SEARCH_PATH_PARAMS.has(name)) scope.pathKnown = false;
    const value = node.childForFieldName("value");
    const word = !partial && value ? deliver(value, new Map()) : undefined;
    if (word && isStatic(word) && isSafeLiteral(word.text)) env.set(name, word.text);
    else env.delete(name);
    return;
  }
  const names = new Set<string>();
  const isFunction = (name: string) => scope.funcs.has(name) || (shadowed?.has(name) ?? false);
  const listed = bindings(node, names, isFunction);
  if (listed) for (const n of names) env.delete(n);
  else env.clear();
  if (!listed || [...SEARCH_PATH_PARAMS].some((n) => names.has(n))) scope.pathKnown = false;
}

export type { Env };
