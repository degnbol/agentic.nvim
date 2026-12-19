import type { Word } from "../words.ts";

/** The shell commands that a command runs from code it reads. */
export type Code = {
  /** The directory that the commands start in; undefined when not known. */
  dir: string | undefined;
  /** Shell source, one entry for each command that runs separately. */
  commands: string[];
};

/**
 * The bytes of a file as the command would read them: undefined when the file
 * is missing, false when it may exist with bytes that are not known.
 */
export type ReadFile = (path: string) => string | false | undefined;

/**
 * Turns a command into the shell commands it runs from the code it reads. A
 * reader judges a file only by what `read` gives.
 *
 * @param words The words after the command name. A static word that starts
 *              with a literal `~` is given as `./~…`, the path the command opens.
 * @param cwd The directory the command runs in, or undefined when not known.
 * @param read The file reader.
 * @param memo A cache that the reader may use for the length of one analysis.
 * @param searchPath The directories of the shell's `$path` at the command, in
 *                   order. Empty when not known.
 *
 * @returns The code, or undefined to decline the command.
 */
export type Reader = (
  words: readonly Word[],
  cwd: string | undefined,
  read: ReadFile,
  memo: Map<string, unknown>,
  searchPath: readonly string[],
) => Code | undefined;
