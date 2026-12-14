import { homedir } from "node:os";
import { posix } from "node:path";
import { formatTakesArithmetic, readsValue, subscriptReadsValue } from "./arithmetic.ts";
import type { Word } from "./words.ts";
import { ZSH_SPECIAL_PARAMS } from "./zsh-special-params.ts";

// ── Variable names ───────────────────────────────────────────────────────────

/**
 * Env names that only change behaviour: setting one cannot change which
 * binary runs or inject code. Keep this list conservative.
 */
const SAFE_ENV_NAMES = new Set([
  "PYTHONUNBUFFERED",
  "PYTHONIOENCODING",
  "PYTHONHASHSEED",
  "NODE_NO_WARNINGS",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TERM",
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "COLUMNS",
  "LINES",
  "GREP_COLOR",
  "GREP_COLORS",
]);

/** Lowercase env names that programs read: `*_proxy` (curl, git, pip), `npm_config_*`. */
const ENV_READ_PATTERNS = [/_proxy$/, /^npm_config_/];

/**
 * zsh hook functions: zsh calls each by name on its event. `precmd`,
 * `preexec`, `periodic` and `zshaddhistory` do not fire under `zsh -c`, but
 * the shell mode a command runs in is not known here.
 */
const ZSH_HOOK_FUNCTIONS = ["chpwd", "periodic", "precmd", "preexec", "zshaddhistory", "zshexit"];

/** zsh hook arrays: zsh calls every function they name. */
const ZSH_HOOK_ARRAYS = new Set(ZSH_HOOK_FUNCTIONS.map((hook) => `${hook}_functions`));

/**
 * Whether zsh calls a function of this name with no call site in the command:
 * a hook function, a `TRAP*` signal trap, `command_not_found_handler`, or
 * `zsh_directory_name` (`~[…]` expansion).
 *
 * @param name A function name.
 *
 * @returns True when zsh may call the function on its own.
 */
export function runsWithoutCall(name: string): boolean {
  return ZSH_HOOK_FUNCTIONS.includes(name) || name === "command_not_found_handler" || name === "zsh_directory_name" || name.startsWith("TRAP");
}

/**
 * Whether binding a variable cannot change execution: a behaviour-only env
 * name (`LANG`, `LC_*`, `TERM`), a single uppercase letter, or a name that
 * starts lowercase after leading underscores and is not a zsh special
 * parameter, a zsh hook array, or an env name that programs read. Other
 * uppercase names include variables that change which program runs or what it
 * loads (`PATH`, `LD_PRELOAD`). Lowercase zsh special parameters (`path`,
 * `functions`) also change execution. A
 * subscript (`x[1]`) binds an element of its base parameter, so the base is
 * judged.
 *
 * @param name A parameter name, optionally subscripted.
 *
 * @returns True when the binding is safe.
 */
export function isSafeVarName(name: string): boolean {
  const base = /^[^[]*/.exec(name)![0];
  if (SAFE_ENV_NAMES.has(base) || /^LC_[A-Z_]+$/.test(base) || /^[A-Z]$/.test(base)) return true;
  return /^_*[a-z]/.test(base) && !ZSH_SPECIAL_PARAMS.has(base) && !ZSH_HOOK_ARRAYS.has(base) && !ENV_READ_PATTERNS.some((p) => p.test(base));
}

// ── Command names ────────────────────────────────────────────────────────────

/**
 * Fixed system binary directories. Only these are stripped, so an absolute
 * path into a writable directory (`/tmp/evil/grep`) cannot impersonate an
 * allowed command.
 */
const SYSTEM_BIN_DIRS = ["/usr/local/bin/", "/opt/homebrew/bin/", "/usr/bin/", "/usr/sbin/", "/bin/", "/sbin/"];

/**
 * A command name without a leading system binary directory: `/usr/bin/grep`
 * is `grep`. Any other leading path stays.
 *
 * @param name A command name as delivered.
 *
 * @returns The name without the directory.
 */
export function stripCommandPath(name: string): string {
  const dir = SYSTEM_BIN_DIRS.find((d) => name.startsWith(d));
  return dir === undefined ? name : name.slice(dir.length);
}

/** Builtins whose argument is shell code: `eval`, `source`, `.`. */
export const CODE_TAKING_BUILTINS: ReadonlySet<string> = new Set(["eval", "source", "."]);

/** Shells whose `-c` operand is shell code and whose first operand names a script file. */
export const SHELL_C_COMMANDS: ReadonlySet<string> = new Set(["zsh", "bash", "sh", "dash"]);

const isStatic = (word: Word) => word.knowledge === "static";

/** Whether any of the first `n` words is not static. */
const anyNonStatic = (words: readonly Word[], n: number) => words.slice(0, n).some((w) => !isStatic(w));

// ── Builtin bindings and arithmetic ─────────────────────────────────────────

type OptionLetters = Readonly<Record<string, "value" | "number">>;

/**
 * Option letters of zsh's `print` and `read` that take a value
 * (zshbuiltins(1)): `value` takes the rest of the word, else the next word;
 * `number` takes attached digits, else a next word of digits only.
 */
const BUILTIN_VALUE_OPTIONS: ReadonlyMap<string, OptionLetters> = new Map<string, OptionLetters>([
  ["print", { C: "value", f: "value", u: "value", v: "value", x: "value", X: "value" }],
  ["read", { d: "value", u: "value", k: "number", t: "number" }],
]);

/**
 * The leading option words of a zsh builtin. Options end at a `--` or `-`
 * word (consumed) or at the first word that does not start with `-`.
 *
 * @param words The builtin's arguments.
 * @param spec The value-taking option letters.
 *
 * @returns The values of each `value` letter in order, the index of the first
 *          operand (`words.length` when there is none), and whether a `--` or `-`
 *          word ended the options.
 */
function builtinOptions(words: readonly Word[], spec: OptionLetters) {
  const values: Record<string, string[]> = {};
  let i = 0;
  while (i < words.length) {
    const word = words[i]!.text;
    if (!word.startsWith("-")) return { values, iOperand: i, terminated: false };
    i++;
    if (word === "--" || word === "-") return { values, iOperand: i, terminated: true };
    for (let j = 1; j < word.length; j++) {
      const letter = word[j]!;
      const kind = Object.hasOwn(spec, letter) ? spec[letter] : undefined;
      if (kind === "value") {
        let value = word.slice(j + 1);
        if (value === "" && i < words.length) value = words[i++]!.text;
        values[letter] = [...(values[letter] ?? []), value];
        break;
      }
      if (kind === "number") {
        const digits = /^\d*/.exec(word.slice(j + 1))![0];
        j += digits.length;
        if (digits === "" && j === word.length - 1 && /^\d+$/.test(words[i]?.text ?? "")) i++;
      }
    }
  }
  return { values, iOperand: i, terminated: false };
}

/**
 * printf's leading `-v NAME` and `-vNAME` options.
 *
 * @param words printf's arguments.
 *
 * @returns The `-v` names in order (`""` for a last bare `-v`), and the index of the
 *          first word after the options, a `--` or the format (`words.length` when
 *          there is none).
 */
function printfOptions(words: readonly Word[]): { targets: string[]; iOperand: number } {
  const targets: string[] = [];
  let i = 0;
  while (i < words.length && words[i]!.text.startsWith("-v")) {
    let name = words[i]!.text.slice(2);
    if (name === "") name = words[++i]?.text ?? "";
    targets.push(name);
    i++;
  }
  return { targets, iOperand: i };
}

/**
 * The parameter names a `printf`, `print` or `read` call binds by argument:
 * each `-v` name of printf and print, and each operand of read without its
 * `?prompt` suffix. Read's implicit `REPLY` and `reply` are not included.
 *
 * @param name The command name.
 * @param words The command's arguments.
 *
 * @returns The names, empty for any other command. Undefined when a word that
 *          may be a target, or may expand to an option, is not static.
 */
export function builtinBindTargets(name: string, words: readonly Word[]): string[] | undefined {
  if (name === "printf") {
    const { targets, iOperand } = printfOptions(words);
    return anyNonStatic(words, iOperand + 1) ? undefined : targets;
  }
  const spec = BUILTIN_VALUE_OPTIONS.get(name);
  if (!spec) return [];
  const { values, iOperand, terminated } = builtinOptions(words, spec);
  if (name === "print") {
    // An unterminated first operand may expand to an option.
    return anyNonStatic(words, terminated ? iOperand : iOperand + 1) ? undefined : (values.v ?? []);
  }
  if (anyNonStatic(words, words.length)) return undefined;
  return words.slice(iOperand).map((w) => w.text.replace(/\?[\s\S]*/, ""));
}

/** Builtins that evaluate each argument as arithmetic. */
const ARITHMETIC_ARG_BUILTINS = new Set(["shift", "return", "exit", "logout", "break", "continue", "let"]);

/**
 * Whether a word, evaluated as arithmetic, may read a variable. A word that
 * is not static reads one unless it holds only digits, `$#`, `$?`, `$$`, `$!`
 * and double quotes: a glob or brace expansion may give a name.
 */
function wordReadsValue(word: Word): boolean {
  return isStatic(word) ? readsValue(word.text) : !/^(?:\$[#?$!]|\d|")*$/.test(word.text);
}

/**
 * Whether a printf format may make an argument arithmetic. `format` is the
 * format text in `word` (`-fFMT` holds it after `-f`). True for a word that is
 * not static.
 */
const wordTakesArithmetic = (word: Word, format: string) => !isStatic(word) || formatTakesArithmetic(format);

/**
 * Whether a parameter name may have a subscript that reads a variable. `name`
 * is the name text in `word` (`-vNAME` holds it after `-v`). True for a word
 * that is not static.
 */
const nameReadsValue = (word: Word, name: string) => !isStatic(word) || subscriptReadsValue(name);

/**
 * Whether an argument that a builtin evaluates as arithmetic may read a
 * variable. Checks every argument of `shift`, `return`, `exit`, `logout`,
 * `break`, `continue` and `let`; for `printf` and `print`, the subscript of a
 * `-v` target name and the arguments after a format that takes arithmetic;
 * for `read`, the subscript of each target name and the `-t` value; for
 * `test` and `[`, the operand of `-t`. A word of `read`, or an option word of
 * `printf`, that is not static counts as a read. A word that is not static and
 * may expand to a `print` option is not checked.
 *
 * @param name The command name.
 * @param words The command's arguments.
 *
 * @returns True when such an argument may read a variable.
 */
export function builtinArgsReadValue(name: string, words: readonly Word[]): boolean {
  if (ARITHMETIC_ARG_BUILTINS.has(name)) return words.some(wordReadsValue);
  if (name === "printf") {
    const { targets, iOperand } = printfOptions(words);
    if (anyNonStatic(words, iOperand) || targets.some(subscriptReadsValue)) return true;
    const iFormat = words[iOperand]?.text === "--" ? iOperand + 1 : iOperand;
    const format = words[iFormat];
    return format !== undefined && wordTakesArithmetic(format, format.text) && words.slice(iFormat + 1).some(wordReadsValue);
  }
  if (name === "read") {
    // zsh evaluates a target's subscript, and the value of `-t`, as arithmetic.
    return words.some((word, i) => {
      if (!isStatic(word)) return true;
      if (word.text.includes("[") && subscriptReadsValue(word.text)) return true;
      const timeout = /^-[A-Za-z]*?t([\s\S]*)$/.exec(word.text)?.[1];
      if (timeout === undefined) return false;
      const value = timeout === "" ? words[i + 1] : { text: timeout, knowledge: "static" as const };
      return value !== undefined && wordReadsValue(value);
    });
  }
  // `test -t FD` and `[ -t FD ]` evaluate FD as arithmetic.
  if (name === "test" || name === "[") return words.some((word, i) => words[i - 1]?.text === "-t" && wordReadsValue(word));
  if (name !== "print") return false;
  // `print` options are found in every word, attached values included, so an
  // unmodelled option can only add a check.
  return words.some((word, i) => {
    const target = /^-[A-Za-z]*?v([\s\S]*)$/.exec(word.text)?.[1];
    const targetWord = target === "" ? words[i + 1] : word;
    if (target !== undefined && targetWord && nameReadsValue(targetWord, target || targetWord.text)) return true;
    const format = /^-[A-Za-z]*?f([\s\S]*)$/.exec(word.text)?.[1];
    if (format === undefined) return false;
    const iFormat = format === "" ? i + 1 : i;
    const formatWord = words[iFormat];
    return formatWord !== undefined && wordTakesArithmetic(formatWord, format || formatWord.text) && words.slice(iFormat + 1).some(wordReadsValue);
  });
}

// ── Shells and launchers ────────────────────────────────────────────────────

/** Long options of zsh and bash that take the next word as their value. */
const SHELL_LONG_VALUE_OPTIONS = new Set(["--emulate", "--rcfile", "--init-file"]);

/**
 * The index of the shell code word of `<shell> … -c … CODE`: with a `-c`
 * among the options, the first operand. Option clusters (`-lc`, `+x`) are
 * skipped; `-o NAME`, `+o NAME`, `-O NAME` and the long options with a value
 * also skip their value.
 *
 * @param name The command name.
 * @param words The command's arguments.
 *
 * @returns The index, also of a word that is not static where options or the code
 *          may start, as that word may be the code. Undefined for a command that is
 *          not in `SHELL_C_COMMANDS`, with no `-c` before the first operand, or no
 *          operand, or an option cluster with a value letter before its end
 *          (`-oc`) or a `+c`.
 */
export function shellCodeIndex(name: string, words: readonly Word[]): number | undefined {
  if (!SHELL_C_COMMANDS.has(name)) return undefined;
  let code = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (!isStatic(word)) return i;
    if (word.text === "--" || word.text === "-") {
      return code && i + 1 < words.length ? i + 1 : undefined;
    }
    let takesValue = SHELL_LONG_VALUE_OPTIONS.has(word.text);
    if (!word.text.startsWith("--")) {
      const cluster = /^([-+])([A-Za-z]+)$/.exec(word.text);
      if (!cluster) return code ? i : undefined;
      const letters = cluster[2]!;
      if (letters.includes("c")) {
        if (cluster[1] === "+") return undefined;
        code = true;
      }
      const iValue = letters.search(/[oO]/);
      if (iValue !== -1 && iValue !== letters.length - 1) return undefined;
      takesValue = iValue !== -1;
    }
    if (takesValue && words[++i] && !isStatic(words[i]!)) return i;
  }
  return undefined;
}

/**
 * The operand grammar of a launcher. Option forms, in
 * the order they are tried: `codeOpts`, `valueOpts`, `flagOpts`, `attached`.
 */
type WrapperSpec = {
  /** Options whose value is the next word (`-s KILL`). */
  valueOpts?: string[];
  /** Options that take no value. */
  flagOpts?: string[];
  /** Self-contained forms: an attached short value (`-oL`), `--long=value`, a bare number (`-5`). */
  attached?: RegExp[];
  /** Count of fixed operands before the inner command (timeout's DURATION). They are not inspected. */
  positionals?: number;
  /** A first operand the launcher must have (uv's `run`); options may come before and after it. */
  subcommand?: string;
  /** `NAME=value` operands may follow the options (env's). */
  assignments?: boolean;
  /** Options whose value is shell code (`script -c`). A short one may also end a cluster of `flagOpts` (`-qc`). */
  codeOpts?: string[];
};

/**
 * Launchers with no effect of their own: each only runs the command that
 * follows. Not here: `env`, `nohup`, `command -p`, `builtin` and `exec`, which
 * set variables, write `nohup.out`, change `PATH` or replace the shell
 * process. Also not here: `parallel`, which has its own `{}` language and
 * remote execution, and `uv run`, which runs `.venv/bin/COMMAND` first. xargs
 * appends stdin items to the command at runtime.
 */
const EXEC_WRAPPERS: ReadonlyMap<string, WrapperSpec> = new Map<string, WrapperSpec>([
  // [OPTION]... DURATION COMMAND
  [
    "timeout",
    {
      valueOpts: ["-s", "--signal", "-k", "--kill-after"],
      flagOpts: ["--preserve-status", "--foreground", "-v", "--verbose"],
      attached: [/^--signal=/, /^--kill-after=/],
      positionals: 1,
    },
  ],
  // [-p] only: a write option (-o, --output, -a, -f) is unknown, so the skip stops.
  ["time", { flagOpts: ["-p"] }],
  // (-i/-o/-e MODE | --input/--output/--error=MODE)...: none write.
  [
    "stdbuf",
    {
      valueOpts: ["-i", "-o", "-e", "--input", "--output", "--error"],
      attached: [/^-[ioe]./s, /^--input=/, /^--output=/, /^--error=/],
    },
  ],
  // Bare only, so -p, -v and -V stop the skip. It runs the external COMMAND with the same PATH.
  ["command", {}],
  [
    "xargs",
    {
      valueOpts: ["-I", "-n", "-P", "-a", "-L", "--arg-file", "--replace", "--max-args", "--max-procs", "--max-lines"],
      flagOpts: ["-0", "-r", "-t", "--null", "--no-run-if-empty", "--verbose"],
      attached: [/^-I/, /^-i/, /^-n\d/, /^-P\d/, /^-L\d/, /^--arg-file=/, /^--replace=/, /^--max-args=/, /^--max-procs=/, /^--max-lines=/],
    },
  ],
]);

/**
 * `EXEC_WRAPPERS` plus the launchers it leaves out for their other effects
 * (`sudo`, `env`, `nohup`, `exec`, `builtin`, …), for reporting what runs:
 * they still run the command. `uv run` also skips its code-injecting options
 * (`--with`, `--python`, …), which change the environment but not which
 * command runs; `--script`, `-s` and `--directory` stop the skip.
 */
const VISIBLE_WRAPPERS: ReadonlyMap<string, WrapperSpec> = new Map<string, WrapperSpec>([
  ...EXEC_WRAPPERS,
  [
    "sudo",
    {
      valueOpts: [
        ...["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-U"],
        ...["--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--role", "--type", "--other-user"],
      ],
      flagOpts: [
        ...["-A", "-b", "-E", "-H", "-k", "-n", "-P", "-S"],
        ...["--askpass", "--background", "--preserve-env", "--set-home", "--reset-timestamp", "--non-interactive", "--preserve-groups", "--stdin"],
      ],
      attached: [/^--[A-Za-z0-9-]+=/, /^-[ugpCDrtUh]./s],
    },
  ],
  // [OPTION]... [NAME=VALUE]... COMMAND; -S splits a string into words and stops the skip.
  [
    "env",
    {
      valueOpts: ["-u", "-C", "--unset", "--chdir"],
      flagOpts: ["-", "-i", "-0", "--ignore-environment", "--null"],
      attached: [/^--unset=/, /^--chdir=/, /^-[uC]./s],
      assignments: true,
    },
  ],
  ["nice", { valueOpts: ["-n", "--adjustment"], attached: [/^--adjustment=/, /^-n./s, /^-\d+$/] }],
  ["nohup", {}],
  ["exec", { valueOpts: ["-a"], flagOpts: ["-c", "-l"] }],
  ["builtin", {}],
  ["noglob", {}],
  ["nocorrect", {}],
  // BSD `[-adeFkpqr] [-T fmt] [file [command …]]`, util-linux `[options]
  // [-c command] [file]`. -t stops the skip: BSD's takes a value,
  // util-linux's an optional attached one.
  [
    "script",
    {
      valueOpts: [
        ...["-T", "-B", "-I", "-O", "-E", "-m", "-o"],
        ...["--log-io", "--log-in", "--log-out", "--log-timing", "--logging-format", "--output-limit", "--echo"],
      ],
      flagOpts: [
        ...["-a", "-d", "-e", "-F", "-f", "-k", "-p", "-q", "-r"],
        ...["--append", "--return", "--flush", "--force", "--quiet"],
      ],
      attached: [/^--log-io=/, /^--log-in=/, /^--log-out=/, /^--log-timing=/, /^--logging-format=/, /^--output-limit=/, /^--echo=/],
      codeOpts: ["-c", "--command"],
      positionals: 1, // the transcript file
    },
  ],
  [
    "uv",
    {
      subcommand: "run",
      valueOpts: ["--with", "-w", "--with-requirements", "--with-editable", "--python", "-p", "--project"],
      flagOpts: ["--no-project", "--quiet", "-q", "--no-sync", "--frozen", "--locked", "--offline", "--isolated"],
      attached: [/^--with=/, /^--python=/, /^--project=/, /^--with-requirements=/, /^--with-editable=/],
    },
  ],
]);

/** Where a launcher's inner command is among its arguments. */
export type WrapperOperands = {
  /** Index of the inner command's first word, or of the shell code when `code`. May be `words.length` or more: there is no inner command. */
  inner: number;
  /** The word at `inner` is the value of a code option (`script -c CODE`). */
  code: boolean;
  /** Indices of the `NAME=value` operands. */
  assignments: number[];
};

/** Whether `opt` is a code option of `spec`, alone or ending a cluster of flag options (`-qc`). */
function isCodeOption(opt: string, spec: WrapperSpec): boolean {
  if (!spec.codeOpts) return false;
  if (spec.codeOpts.includes(opt)) return true;
  const cluster = /^-([A-Za-z]+)([A-Za-z])$/.exec(opt);
  return cluster !== null && spec.codeOpts.includes(`-${cluster[2]}`) && [...cluster[1]!].every((c) => spec.flagOpts?.includes(`-${c}`));
}

/**
 * Skips the option words of a launcher from index `i`.
 *
 * @param words The launcher's arguments.
 * @param i The index to start at.
 * @param spec The launcher's grammar.
 *
 * @returns The next index, and whether the options end at a code option, so that
 *          the index is its value. Undefined at an unknown option.
 */
function skipOptions(words: readonly Word[], i: number, spec: WrapperSpec): { i: number; code: boolean } | undefined {
  while (i < words.length && words[i]!.text.startsWith("-")) {
    const opt = words[i]!.text;
    if (opt === "--") return { i: i + 1, code: false };
    if (isCodeOption(opt, spec)) return { i: i + 1, code: true };
    if (spec.valueOpts?.includes(opt)) i += 2;
    else if (spec.flagOpts?.includes(opt) || spec.attached?.some((p) => p.test(opt))) i++;
    else return undefined;
  }
  return { i, code: false };
}

/**
 * Locates the inner command of a launcher (`timeout 5 grep`, `sudo -u bob
 * rm`) by skipping its own operands. An unknown option stops the skip, as it
 * may take a value that the skip does not know. The fixed operands
 * (timeout's DURATION) are skipped by count, not inspected: a malformed one
 * fails when run.
 *
 * @param name The command name.
 * @param words The command's arguments.
 * @param visible Also accept launchers that have effects of their own (`sudo`,
 *                `env`, `nohup`, `exec`, `uv run`, …).
 *
 * @returns The operands. Undefined when `name` is no launcher, an option is
 *          unknown, the subcommand is missing, or a word before the inner command
 *          is `dynamic`: it may expand to several words or to an option.
 */
export function wrapperOperands(name: string, words: readonly Word[], visible = false): WrapperOperands | undefined {
  const spec = (visible ? VISIBLE_WRAPPERS : EXEC_WRAPPERS).get(name);
  if (!spec) return undefined;
  let options = skipOptions(words, 0, spec);
  if (options && !options.code && spec.subcommand !== undefined) {
    if (words[options.i]?.text !== spec.subcommand) return undefined;
    options = skipOptions(words, options.i + 1, spec);
  }
  if (!options) return undefined;
  let i = options.i;
  const assignments: number[] = [];
  if (!options.code) {
    while (spec.assignments && i < words.length && /^[A-Za-z_]\w*=/.test(words[i]!.text)) assignments.push(i++);
    i += spec.positionals ?? 0;
  }
  if (words.slice(0, i).some((w) => w.knowledge === "dynamic")) return undefined;
  return { inner: i, code: options.code, assignments };
}

// ── Action hosts ─────────────────────────────────────────────────────────────

/** The grammar of a command that runs an action command per match. Unlike a launcher, the host keeps effects of its own (`find -delete`). */
type ActionSpec = {
  /** Words that start an action. */
  opts: string[];
  /** Options that take no value: an action option may follow them. */
  flagOpts: string[];
  /** Options that take two values, so the second may look like an action option. */
  pairOpts: string[];
  /** Action options that run the action in the match's directory. */
  foreignCwdOpts: string[];
  /** Host options whose value becomes every action's cwd. A short one also counts inside a cluster (`-HC`). */
  chdirOpts: string[];
  /** `+` directly after `{}` ends an action. */
  plusEnds: boolean;
  /** The last action may run to the end of the arguments. */
  openEnded: boolean;
  /** Substrings that the host replaces by a match's path. */
  placeholders: string[];
  /** Substrings that make an action word unresolved. */
  escapes: string[];
  /** An action without a placeholder gets the path appended. */
  appendsPath: boolean;
};

/** find per BSD find(1) and the GNU findutils manual; fd per `fd --help` (10.5.0). */
const ACTION_HOSTS: ReadonlyMap<string, ActionSpec> = new Map([
  [
    "find",
    {
      opts: ["-exec", "-execdir", "-ok", "-okdir"],
      flagOpts: [
        // options
        ...["-H", "-L", "-P", "-E", "-X", "-d", "-s", "-x", "-depth", "-xdev", "-mount", "-follow", "-noleaf", "-daystart"],
        ...["-ignore_readdir_race", "-noignore_readdir_race", "-warn", "-nowarn"],
        // tests and actions
        ...["-empty", "-executable", "-readable", "-writable", "-nouser", "-nogroup", "-true", "-false"],
        ...["-prune", "-quit", "-delete", "-print", "-print0", "-ls"],
        // operators
        ...["-not", "-a", "-and", "-o", "-or"],
      ],
      pairOpts: ["-fprintf"],
      foreignCwdOpts: ["-execdir", "-okdir"],
      chdirOpts: [],
      plusEnds: true,
      openEnded: false,
      placeholders: ["{}"],
      escapes: [],
      appendsPath: false,
    },
  ],
  [
    "fd",
    {
      opts: ["-x", "--exec", "-X", "--exec-batch"],
      flagOpts: [
        ...["-H", "--hidden", "-I", "--no-ignore", "--no-ignore-vcs", "--no-require-git", "--no-ignore-parent", "-u", "--unrestricted"],
        ...["-s", "--case-sensitive", "-i", "--ignore-case", "-g", "--glob", "--regex", "-F", "--fixed-strings", "--exact"],
        ...["-a", "--absolute-path", "-l", "--list-details", "-L", "--follow", "-p", "--full-path", "-0", "--print0", "--prune"],
        ...["-1", "-q", "--quiet", "--show-errors", "--hyperlink", "--strip-cwd-prefix", "--one-file-system"],
      ],
      pairOpts: [],
      foreignCwdOpts: [],
      chdirOpts: ["-C", "--base-directory"],
      plusEnds: false,
      openEnded: true,
      placeholders: ["{}", "{/}", "{//}", "{.}", "{/.}"],
      escapes: ["{{", "}}"],
      appendsPath: true,
    },
  ],
]);

/** Stand-in word for the path an action receives at runtime. The obscure name avoids a variable assigned earlier in the command. */
const EXEC_PATH = "$__exec_path";

/** Index range of an action's words (without its option and terminator) and its option. */
type ActionSpan = { first: number; last: number; opt: string };

/**
 * The actions of an action host. Fails closed wherever the host may read the
 * words differently: an action word that is not static (it may expand to the
 * terminator), that starts with `;` or (after `{}`) `+` without being the
 * terminator, or that holds an escape; and an action option that an option
 * before it may take as its value: directly after a word that is not static,
 * `--`, or a dash-word that is neither a valueless option nor a
 * self-contained `--opt=value`, or second after a two-value option. An option
 * word inside an action is a word of it.
 *
 * @param words The host's arguments.
 * @param spec The host's grammar.
 *
 * @returns The spans in order, or undefined when unresolved, an action is empty,
 *          or an action that may not run to the end of the arguments has no
 *          terminator.
 */
function actionSpans(words: readonly Word[], spec: ActionSpec): ActionSpan[] | undefined {
  const spans: ActionSpan[] = [];
  let i = 0;
  while (i < words.length) {
    const opt = words[i]!.text;
    if (!spec.opts.includes(opt)) {
      i++;
      continue;
    }
    const prev = words[i - 1];
    if (
      (prev && !isStatic(prev)) ||
      (prev?.text.startsWith("-") && !spec.flagOpts.includes(prev.text) && !/^--[^=]+=/.test(prev.text)) ||
      spec.pairOpts.includes(words[i - 2]?.text ?? "")
    ) {
      return undefined;
    }
    const first = i + 1;
    let j = first;
    let ended = false;
    for (; j < words.length; j++) {
      const word = words[j]!;
      const plusEnds = spec.plusEnds && words[j - 1]!.text === "{}";
      if (word.text === ";" || (plusEnds && word.text === "+")) {
        ended = true;
        break;
      }
      if (!isStatic(word) || word.text.startsWith(";") || (plusEnds && word.text.startsWith("+")) || spec.escapes.some((e) => word.text.includes(e))) {
        return undefined;
      }
    }
    if (j === first || !(ended || spec.openEnded)) return undefined;
    spans.push({ first, last: j - 1, opt });
    i = j + 1;
  }
  return spans;
}

/** Whether `word` sets one of `opts`: the option, its `--opt=value` form, or a short option anywhere in a single-dash cluster. */
function setsOption(word: string, opts: readonly string[]): boolean {
  return opts.some((opt) => (opt.startsWith("--") ? word === opt || word.startsWith(`${opt}=`) : /^-[^-]/.test(word) && word.includes(opt.slice(1), 1)));
}

/** The action commands of an action host and the host's own words. */
export type HostActions = {
  /**
   * Shell source, one action per line. A word that holds a placeholder is
   * `$__exec_path`; other words are their delivered text in single quotes,
   * so each runs as the word it is (the host does not parse shell: `X=1` is
   * a program name). On a host that appends the path, an action without a
   * placeholder ends with ` $__exec_path`.
   */
  inner: string;
  /** The host's own words: no action option, action word or terminator. */
  words: Word[];
  /** Some action may run outside the cwd: a `-execdir`-like option, or a host word that sets or may set the action's cwd. */
  foreignCwd: boolean;
};

/**
 * Splits an action host (`find -exec`, `fd -x`) into its action commands and
 * its own words. Placeholders, terminators and escapes are read on the
 * delivered word; a word that holds a placeholder becomes the runtime path as
 * a whole.
 *
 * @param name The command name.
 * @param words The command's arguments.
 *
 * @returns The actions. Undefined when `name` is no action host, it has no
 *          action, an action is empty or has no terminator where it needs one, or
 *          the host may read an action's words differently (a word that is not
 *          static, a stray terminator, an escape, or an action option that an
 *          earlier option may take as its value).
 */
export function hostActions(name: string, words: readonly Word[]): HostActions | undefined {
  const spec = ACTION_HOSTS.get(name);
  const spans = spec && actionSpans(words, spec);
  if (!spec || !spans?.length) return undefined;
  const lines: string[] = [];
  const actionIndices = new Set<number>();
  let foreignCwd = false;
  for (const span of spans) {
    const parts = words
      .slice(span.first, span.last + 1)
      .map((w) => (spec.placeholders.some((p) => w.text.includes(p)) ? EXEC_PATH : `'${w.text.replaceAll("'", "'\\''")}'`));
    if (spec.appendsPath && !parts.includes(EXEC_PATH)) parts.push(EXEC_PATH);
    lines.push(parts.join(" "));
    for (let k = span.first - 1; k <= span.last + 1; k++) actionIndices.add(k);
    foreignCwd ||= spec.foreignCwdOpts.includes(span.opt);
  }
  const own = words.filter((_, k) => !actionIndices.has(k));
  // A dynamic word may expand to a cwd option.
  foreignCwd ||= own.some((w) => setsOption(w.text, spec.chdirOpts) || (spec.chdirOpts.length > 0 && w.knowledge === "dynamic"));
  return { inner: lines.join("\n"), words: own, foreignCwd };
}

// ── Operands ─────────────────────────────────────────────────────────────────

/**
 * The operands of an `rm`, and whether it deletes directories. A word
 * starting with `-` is an option unless it is a lone `-` or follows `--`. A
 * long option may be any prefix of its name, as GNU getopt accepts. A
 * `dynamic` word before `--` may expand to options and operands: it is a
 * dynamic operand and makes the delete recursive.
 *
 * @param words The words after `rm`.
 *
 * @returns The operands, each `dynamic` when its word is not static, and whether
 *          a `-r`, `-R`, `-d` or a prefix of `--recursive` or `--dir` is given.
 */
export function rmOperands(words: readonly Word[]): { operands: { path: string; dynamic: boolean }[]; recursive: boolean } {
  const operands: { path: string; dynamic: boolean }[] = [];
  let recursive = false;
  let endOfOptions = false;
  for (const word of words) {
    const text = word.text;
    if (text === "--" && !endOfOptions) {
      endOfOptions = true;
    } else if (endOfOptions || !text.startsWith("-") || text === "-" || word.knowledge === "dynamic") {
      operands.push({ path: text, dynamic: !isStatic(word) });
      recursive ||= !endOfOptions && word.knowledge === "dynamic";
    } else {
      const long = /^--([\s\S]+)$/.exec(text)?.[1];
      recursive ||= long !== undefined ? "recursive".startsWith(long) || "dir".startsWith(long) : /[rRd]/.test(text);
    }
  }
  return { operands, recursive };
}

/**
 * The directory a successful `cd`, `chdir` or `pushd` with these operands
 * enters. Known for no operand (home), `/…`, `./…` and `../…`; `..` is
 * collapsed lexically in an absolute path, as zsh's logical `cd` does. A bare
 * relative name may resolve through `cdpath` and `-` names a remembered
 * directory, so they are not known. A static word is delivered, so a leading
 * `~` in it is a literal character.
 *
 * @param name The command name.
 * @param words The operands.
 *
 * @returns The directory: absolute and normalised, or relative to the cwd before,
 *          starting `./` or `../`. False when unknown: an option, a word that is
 *          not static, two operands, or `pushd` with no operand (it swaps the
 *          directory stack).
 */
export function cdTarget(name: "cd" | "chdir" | "pushd", words: readonly Word[]): string | false {
  if (words.length === 0) return name !== "pushd" && homedir();
  const word = words[0]!;
  if (words.length > 1 || !isStatic(word)) return false;
  const dir = word.text;
  if (dir.startsWith("/")) return posix.normalize(dir).replace(/(?<=.)\/$/, "");
  if (dir.startsWith("./") || dir.startsWith("../")) return dir;
  return false;
}

/**
 * The script file operand of `<shell> <file>` (a shell in
 * `SHELL_C_COMMANDS`) or `source|. <file>`.
 *
 * @param name The command name.
 * @param words The command's arguments.
 *
 * @returns The operand's delivered text. Undefined for any other command, a
 *          missing, not static or option first argument (`-…`, and a shell's
 *          `+…`), and a `source` or `.` operand without a slash (a bare name
 *          searches `$path`).
 */
export function scriptFileSource(name: string, words: readonly Word[]): string | undefined {
  const isSource = name === "source" || name === ".";
  if (!SHELL_C_COMMANDS.has(name) && !isSource) return undefined;
  const word = words[0];
  if (!word || !isStatic(word) || word.text.startsWith("-") || (!isSource && word.text.startsWith("+"))) return undefined;
  if (isSource && !word.text.includes("/")) return undefined;
  return word.text;
}

/** The names of CPython's command: `python`, `python3`, `python3.N`. */
const PYTHON_NAME = /^python(3(\.\d+)?)?$/;

/** Where a python command reads the code it runs. */
export type PythonSource = { kind: "c"; word: number; offset: number } | { kind: "stdin" };

/**
 * Where CPython reads its code, by its argv rules: the value of `-c` (`-u`,
 * `-X opt` and `-W arg` may come before it), or stdin for `-` or no script.
 * The first value-taking letter of a short cluster (`c`, `m`, `W`, `X`)
 * takes the rest of the cluster, or the next word when the cluster ends
 * there.
 *
 * @param name The command name, without its directory.
 * @param words The command's arguments.
 *
 * @returns For `-c`, the word that holds the code and the offset of the code
 *          in it. `stdin` for `-` or no script. Undefined for another
 *          command, `-m`, or a script file.
 */
export function pythonSource(name: string, words: readonly Word[]): PythonSource | undefined {
  if (!PYTHON_NAME.test(name)) return undefined;
  for (let i = 0; i < words.length; ) {
    const text = words[i]!.text;
    if (text === "-") break;
    if (text === "--") {
      const operand = words[i + 1];
      if (operand !== undefined && operand.text !== "-") return undefined;
      break;
    }
    if (!text.startsWith("-")) return undefined;
    if (text === "--check-hash-based-pycs") {
      i += 2;
      continue;
    }
    if (text.startsWith("--")) {
      i += 1;
      continue;
    }
    const at = text.slice(1).search(/[cmWX]/) + 1;
    if (at === 0) {
      i += 1;
      continue;
    }
    const attached = at + 1 < text.length;
    const word = attached ? i : i + 1;
    if (text[at] === "c") return word < words.length ? { kind: "c", word, offset: attached ? at + 1 : 0 } : undefined;
    if (text[at] === "m") return undefined;
    i = word + 1;
  }
  return { kind: "stdin" };
}
