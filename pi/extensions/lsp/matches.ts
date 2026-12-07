import { execFile } from "node:child_process";

/** One occurrence of a name in a file, at a 0-based line and a 0-based character in UTF-16 code units. */
export type TextMatch = { file: string; line: number; character: number };

/** Text or bytes as `rg --json` gives them: `bytes` is base64, for data that is not valid UTF-8. */
type RgData = { text?: string; bytes?: string };

const decode = (data: RgData) => (data.text !== undefined ? Buffer.from(data.text) : Buffer.from(data.bytes ?? "", "base64"));

/**
 * Finds the whole-word occurrences of a name with ripgrep, which skips the
 * files that `.gitignore` and hidden-file rules exclude.
 *
 * @param name The name, searched as literal text.
 * @param paths The files and directories to search. Each match's `file` is
 *              given as rg prints it: absolute for absolute `paths`.
 * @param signal Aborting it kills rg.
 *
 * @returns Every occurrence, also several on one line, in rg's order.
 *
 * @throws {Error} When rg is missing or exits with an error (code 2).
 * @throws The reason of `signal` when it aborts.
 */
export function textMatches(name: string, paths: string[], signal?: AbortSignal): Promise<TextMatch[]> {
  return new Promise((resolve, reject) => {
    execFile("rg", ["--json", "--word-regexp", "--fixed-strings", "--", name, ...paths], { signal, maxBuffer: 1024 ** 3 }, (error, stdout, stderr) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error && error.code !== 1) return reject(new Error(`rg: ${stderr.trim() || error.message}`));
      const matches: TextMatch[] = [];
      for (const line of stdout.split("\n")) {
        if (line === "") continue;
        const { type, data } = JSON.parse(line);
        if (type !== "match") continue;
        const file = decode(data.path).toString();
        const text = decode(data.lines);
        for (const { start } of data.submatches) {
          matches.push({ file, line: data.line_number - 1, character: text.subarray(0, start).toString().length });
        }
      }
      resolve(matches);
    });
  });
}

const WORD = /[\p{L}\p{N}_$]/u;

/**
 * Returns the word at a character of a line: the run of letters, digits, `_`
 * and `$` that holds it or ends just before it.
 *
 * @param line The text of one line.
 * @param character A 0-based UTF-16 character.
 *
 * @returns The word, or an empty string where there is none.
 */
export function wordAt(line: string, character: number): string {
  let start = Math.min(character, line.length);
  while (start > 0 && WORD.test(line[start - 1])) start--;
  let end = start;
  while (end < line.length && WORD.test(line[end])) end++;
  return line.slice(start, end);
}
