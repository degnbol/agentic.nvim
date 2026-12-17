import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadZsh, parse } from "./parse.ts";
import { classifyRedirect, type Redirect } from "./redirect.ts";

const parser = await loadZsh(join(import.meta.dirname, "../../dist"));

/** The classes of the redirects of `ls <redirects>`, with the variable `f` known as `/k`. */
function classes(redirects: string): Redirect[] {
  const result = parse(parser, `ls ${redirects}`);
  assert.ok(result.ok, redirects);
  const nodes = result.tree.rootNode.descendantsOfType(["file_redirect", "herestring_redirect", "heredoc_redirect"]);
  const out = nodes.map((n) => classifyRedirect(n, new Map([["f", "/k"]])));
  result.tree.delete();
  return out;
}

test("classifyRedirect classifies the safe forms as safe", () => {
  assert.deepEqual(classes("2>&1 >&2 >/dev/null 2>/dev/null >& /dev/null &>/dev/null >&- 2>&- <&0 <<< x"), Array(10).fill({ kind: "safe" }));
  assert.deepEqual(classes("<<EOF\na\nEOF"), [{ kind: "safe" }]);
});

test("classifyRedirect gives the path of a read", () => {
  assert.deepEqual(classes("<a <'b c' <$f <$g"), [{ kind: "read", path: "a" }, { kind: "read", path: "b c" }, { kind: "read", path: "/k" }, { kind: "read" }]);
});

test("classifyRedirect gives the path and mode of a write with a static target", () => {
  assert.deepEqual(classes("> a >> b >| c &> d &>> e <> g >& h 2>$f &>| i >>| j &>>| k"), [
    { kind: "write", path: "a", mode: "truncate" },
    { kind: "write", path: "b", mode: "append" },
    { kind: "write", path: "c", mode: "truncate" },
    { kind: "write", path: "d", mode: "truncate" },
    { kind: "write", path: "e", mode: "append" },
    { kind: "write", path: "g", mode: "modify" },
    { kind: "write", path: "h", mode: "truncate" },
    { kind: "write", path: "/k", mode: "truncate" },
    { kind: "write", path: "i", mode: "truncate" },
    { kind: "write", path: "j", mode: "append" },
    { kind: "write", path: "k", mode: "append" },
  ]);
});

test("classifyRedirect leaves other redirects unmodelled", () => {
  const unmodelled = classes(">! a >>! b &>! c <& w > $g > *.txt > $(echo f) {fd}>f 2>/dev/null b");
  assert.deepEqual(
    unmodelled.map((r) => r.kind),
    Array(9).fill("unmodelled"),
  );
});
