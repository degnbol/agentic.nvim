// The hint of a topic trigger: the topic directory and a listing of its
// files, read when the hint is given, so that a new file needs no other edit.
import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { walkDir } from "../lib/dir-walk.ts";
import { markdownTitle } from "../lib/markdown-lines.ts";
import { isEditingSidecar, matchedText, TOPIC_FILE, type Trigger } from "./match.ts";

/**
 * Returns the hint of the topic trigger `t`: the line
 * `Docs: <dir>/ (matched <label> "<entry>").` (see {@link matchedText}), then a line `- <path>` per
 * file under the topic directory, with `: <title>` for a `.md` file with a
 * title (see {@link markdownTitle}). Files sorted by path. Topic files,
 * editing sidecars and hidden names left out.
 *
 * @param t A trigger of a topic file.
 */
export function topicHint(t: Trigger): string {
  const dir = dirname(t.file);
  const { files } = walkDir(dir, (name) => name !== TOPIC_FILE && !isEditingSidecar(name));
  const entries = files.map((file) => {
    const title = file.endsWith(".md") ? markdownTitle(readFileSync(file, "utf8")) : undefined;
    return `- ${relative(dir, file)}${title === undefined ? "" : `: ${title}`}`;
  });
  return [`Docs: ${dir}/ (${matchedText(t)}).`, ...entries].join("\n");
}
