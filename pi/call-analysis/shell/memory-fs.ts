import { posix } from "node:path";
import { type FileAccess, MAX_READ_BYTES } from "./walk.ts";

/** A path without `.`, `..`, repeated slashes or a trailing slash. */
const canonical = (path: string) => posix.normalize(path).replace(/(?<=.)\/$/, "");

/**
 * File access over a fixed tree held in memory, with no symlinks.
 *
 * @param tree Each absolute path and the text of its regular file; a path
 *             that ends in `/` is a directory. Every parent of a path is a
 *             directory.
 *
 * @returns The file access, which sees only the tree.
 *
 * @throws {Error} When a path of the tree is not absolute, or is both a file
 *                 and a directory.
 */
export function memoryFileAccess(tree: Readonly<Record<string, string>>): FileAccess {
  const files = new Map<string, string>();
  const dirs = new Map<string, Set<string>>([["/", new Set()]]);
  const addEntry = (path: string) => {
    const parent = posix.dirname(path);
    addDir(parent);
    dirs.get(parent)!.add(posix.basename(path));
  };
  const addDir = (dir: string) => {
    if (dirs.has(dir)) return;
    addEntry(dir);
    dirs.set(dir, new Set());
  };
  for (const [key, text] of Object.entries(tree)) {
    if (!key.startsWith("/")) throw new Error(`not absolute: ${key}`);
    const path = canonical(key);
    if (key.endsWith("/")) addDir(path);
    else {
      addEntry(path);
      files.set(path, text);
    }
  }
  for (const path of files.keys()) if (dirs.has(path)) throw new Error(`a file and a directory: ${path}`);
  return {
    realpath: (path) => (files.has(canonical(path)) || dirs.has(canonical(path)) ? canonical(path) : undefined),
    exists: (path) => files.has(canonical(path)) || dirs.has(canonical(path)),
    readFile: (path) => {
      const text = files.get(canonical(path));
      return text !== undefined && Buffer.byteLength(text) <= MAX_READ_BYTES ? text : undefined;
    },
    isDirectory: (path) => dirs.has(canonical(path)),
    isFile: (path) => files.has(canonical(path)),
    readdir: (path) => [...(dirs.get(canonical(path)) ?? [])],
  };
}
