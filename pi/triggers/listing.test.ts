import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { topicHint } from "./listing.ts";
import type { Trigger } from "./match.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "triggers-listing-")));
const topic = join(root, "docs", "topic");
const files: Record<string, string> = {
  "triggers.yaml": "prompt: [topicword]\n",
  "fm.md": "---\nname: x\n---\n\n# FM title\nbody\n",
  "notitle.md": "text\n# Late\n",
  "unclosed.md": "---\nname: x\n# T\n",
  "Upper.md": "# Upper\n",
  "a-b.md": "# Dash\n",
  "a_b.md": "# Under\n",
  "a.md": "# A title\n",
  "a/x.md": "# X\n",
  "data.txt": "# Not markdown\n",
  "EDITING.md": "# Editing\n",
  "x.editing.md": "# Sidecar\n",
  ".hidden.md": "# Hidden\n",
  ".git/y.md": "# In hidden dir\n",
  "sub/triggers.yaml": "prompt: [subword]\n",
  "sub/y.md": "# Y\n",
};
for (const [name, text] of Object.entries(files)) {
  mkdirSync(dirname(join(topic, name)), { recursive: true });
  writeFileSync(join(topic, name), text);
}
writeFileSync(join(root, "outside.md"), "# Linked\n");
symlinkSync(join(root, "outside.md"), join(topic, "link.md"));
mkdirSync(join(root, "docs", "bare"));
writeFileSync(join(root, "docs", "bare", "triggers.yaml"), "prompt: [bareword]\n");

after(() => rmSync(root, { recursive: true }));

/** Returns a `prompt` topic trigger of `<dir>/triggers.yaml` with the entry `word`. */
const trigger = (dir: string, word: string) =>
  ({ file: join(dir, "triggers.yaml"), topic: true, kind: "prompt", pattern: word, resolved: word, exclude: false, require: false, scratch: false, inject: false, regex: /x/ }) satisfies Trigger;

test("a topic hint lists the topic files in C order, with the title of each markdown file", () => {
  assert.equal(
    topicHint(trigger(topic, "topicword")),
    [
      `Docs: ${topic}/ (matched prompt "topicword").`,
      "- Upper.md: Upper",
      "- a-b.md: Dash",
      "- a.md: A title",
      "- a/x.md: X",
      "- a_b.md: Under",
      "- data.txt",
      "- fm.md: FM title",
      "- link.md: Linked",
      "- notitle.md",
      "- sub/y.md: Y",
      "- unclosed.md",
    ].join("\n"),
  );
});

test("a topic with only triggers.yaml gives the Docs: line", () =>
  assert.equal(topicHint(trigger(join(root, "docs", "bare"), "bareword")), `Docs: ${join(root, "docs", "bare")}/ (matched prompt "bareword").`));
