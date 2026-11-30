import { parse as parseToml } from "smol-toml";

export type ConfigFormat = "toml" | "ini" | "json";

/**
 * Key paths to the leaf values of a config file. A path does not index into
 * arrays: it ends at an array of plain values and continues into table
 * elements, so `[[bin]]` keys and `x = [{ y = 1 }]` give `bin.*` and `x.y`.
 * An empty table, section, object or array is a leaf. Duplicate paths appear
 * once.
 *
 * Args:
 *     text: The file content.
 *     format: `toml` (TOML 1.1); `ini` (the Python configparser dialect, keys
 *         lowercased, section names as written); `json` (comments allowed,
 *         trailing commas not).
 *
 * Returns:
 *     The paths in document order, each a list of key segments. Undefined when
 *     the text does not parse or the root is not a table.
 */
export function keyPaths(text: string, format: ConfigFormat): string[][] | undefined {
  if (format === "ini") return iniPaths(text);
  const root = format === "toml" ? tomlRoot(text) : jsonRoot(text);
  if (root === undefined) return undefined;
  const paths = new PathSet();
  for (const [key, value] of Object.entries(root)) addLeafPaths(value, [key], paths);
  return paths.paths;
}

/** An ordered set of key paths. */
class PathSet {
  readonly paths: string[][] = [];
  readonly #seen = new Set<string>();

  /** Appends `path` when it is not in the set yet. */
  add(path: string[]): void {
    const id = path.join("\0");
    if (this.#seen.has(id)) return;
    this.#seen.add(id);
    this.paths.push(path);
  }
}

/** Whether a parsed value is a table: a plain or null-prototype object, not an array or a date. */
function isTable(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/**
 * Adds the leaf paths of a parsed value at `path`. Tables, also inside
 * arrays, extend the path; any other value, and an empty table or array, ends
 * it.
 */
function addLeafPaths(value: unknown, path: string[], paths: PathSet): void {
  if (isTable(value) && Object.keys(value).length > 0) {
    for (const [key, child] of Object.entries(value)) addLeafPaths(child, [...path, key], paths);
  } else if (Array.isArray(value) && value.length > 0) {
    for (const element of value) addLeafPaths(element, path, paths);
  } else {
    paths.add(path);
  }
}

function tomlRoot(text: string): Record<string, unknown> | undefined {
  try {
    return parseToml(text);
  } catch {
    return undefined;
  }
}

function jsonRoot(text: string): Record<string, unknown> | undefined {
  const uncommented = withoutJsonComments(text);
  if (uncommented === undefined) return undefined;
  try {
    const root: unknown = JSON.parse(uncommented);
    return isTable(root) ? root : undefined;
  } catch {
    return undefined;
  }
}

/** A JSON string from its opening quote; an unterminated one runs to the end. */
const JSON_STRING = /"(?:[^"\\]|\\.)*"?/sy;

/**
 * JSON text with each `//` line comment and `/* *\/` block comment outside a
 * string replaced by a space.
 *
 * Args:
 *     text: JSON text with comments.
 *
 * Returns:
 *     The text without comments, or undefined when a block comment does not
 *     end.
 */
function withoutJsonComments(text: string): string | undefined {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      JSON_STRING.lastIndex = i;
      const end = i + JSON_STRING.exec(text)![0].length;
      out += text.slice(i, end);
      i = end;
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      out += " ";
      i = end === -1 ? text.length : end;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return undefined;
      out += " ";
      i = end + 2;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** ASCII whitespace: space, tab, newline, vertical tab, form feed, carriage return. */
const SPACE = "[ \\t\\n\\v\\f\\r]";
const TRIM = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");
const INDENT = new RegExp(`^${SPACE}`);
const KEY = new RegExp(`^(.*?)${SPACE}*[=:]`, "s");

/**
 * Key paths of INI text, read as Python's configparser reads it with default
 * settings (as setuptools, flake8, mypy, tox and pylint use it). As in
 * configparser, a key before any section and a line without `=` or `:` are
 * errors, and a `[DEFAULT]` key is also a key of every other section.
 *
 * Args:
 *     text: The INI file content.
 *
 * Returns:
 *     The paths `[section, key]`, and `[section]` for a section without keys.
 *     Undefined when a line is not a section, key, comment or value
 *     continuation.
 */
function iniPaths(text: string): string[][] | undefined {
  const paths = new PathSet();
  const sections: string[] = [];
  const keyedSections = new Set<string>();
  const defaultKeys: string[] = [];
  let section: string | undefined;
  let inValue = false;
  const closeSection = () => {
    if (section !== undefined && !keyedSections.has(section)) paths.add([section]);
  };
  for (const line of text.split("\n")) {
    const trimmed = line.replace(TRIM, "");
    const indented = INDENT.test(line);
    const header = /^\[(.+)\]$/s.exec(trimmed)?.[1];
    const key = KEY.exec(trimmed)?.[1];
    if (trimmed === "" || /^[#;]/.test(trimmed) || (indented && inValue)) continue;
    if (indented) return undefined;
    if (header !== undefined) {
      closeSection();
      section = header;
      inValue = false;
      sections.push(header);
    } else if (section !== undefined && key) {
      const lowered = key.toLowerCase();
      inValue = true;
      keyedSections.add(section);
      paths.add([section, lowered]);
      if (section === "DEFAULT") defaultKeys.push(lowered);
    } else {
      return undefined;
    }
  }
  closeSection();
  for (const name of sections) {
    if (name !== "DEFAULT") for (const defaultKey of defaultKeys) paths.add([name, defaultKey]);
  }
  return paths.paths;
}
