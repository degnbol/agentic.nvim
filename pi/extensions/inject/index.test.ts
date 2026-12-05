import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { stubPi } from "../../test/stub-pi.ts";
import inject from "./index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "inject-")));
const repo = join(root, "repo");
mkdirSync(repo);
execFileSync("git", ["init", "-q", repo]);
after(() => rmSync(root, { recursive: true }));

writeFileSync(join(repo, "a.md"), "# A\n@b.md\n@c.md\n");
writeFileSync(join(repo, "b.md"), "B text\n");
writeFileSync(join(repo, "c.md"), "C text\n");
writeFileSync(join(repo, "big.md"), `${"x".repeat(99)}\n`.repeat(60));
writeFileSync(join(repo, "a.txt"), "@b.md\n");
writeFileSync(join(repo, "README.md"), "Root readme\n");
writeFileSync(join(repo, ".gitignore"), "secret.md\n");
writeFileSync(join(repo, "secret.md"), "secret\n");
mkdirSync(join(repo, "sub"));
writeFileSync(join(repo, "sub", "README.md"), "Sub readme\n");
writeFileSync(join(repo, "sub", "only.md"), "Only here\n");

/** A `tool_call` block or a `tool_result` patch, as the tests read it. */
type Result = { block: boolean; reason: string; content: { text: string }[]; structuredContent?: unknown };

/** Returns a stub pi with the inject extension loaded. */
function load(settings: object = {}) {
  const stub = stubPi(repo, settings);
  inject(stub.pi);
  return stub;
}

describe("read", () => {
  const content = [{ type: "text", text: "file text" }];
  const read = (input: object, extra: object = {}, settings: object = {}) =>
    load(settings).emit("tool_result", { toolName: "read", toolCallId: "r", input, content, isError: false, details: undefined, ...extra }) as Promise<Result>;
  test("appends the expansion", async () => {
    const result = await read({ path: "a.md" }, { structuredContent: { k: 1 } });
    assert.equal(result.content.length, 2);
    assert.deepEqual(result.content[0], content[0]);
    assert.match(result.content[1].text, /@b\.md \(.*\) <==\nB text\n\n.*@c\.md \(.*\) <==\nC text$/);
    assert.deepEqual(result.structuredContent, { k: 1 });
  });
  test("the read range", async () => {
    const text = (await read({ path: "a.md", offset: 3, limit: 1 })).content[1].text;
    assert.ok(!text.includes("@b.md") && text.includes("@c.md"));
  });
  test("the lines a truncated read shows", async () => {
    const details = { truncation: { truncated: true, outputLines: 2 } };
    const text = (await read({ path: "a.md" }, { details })).content[1].text;
    assert.ok(text.includes("@b.md") && !text.includes("@c.md"));
  });
  test("@ prefix and absolute path", async () => assert.ok(await read({ path: `@${join(repo, "a.md")}` })));
  test("not markdown", async () => assert.equal(await read({ path: "a.txt" }), undefined));
  test("failed read", async () => assert.equal(await read({ path: "a.md" }, { isError: true }), undefined));
  test("nothing to include", async () => assert.equal(await read({ path: "b.md" }), undefined));
  test("a trusted directory from the settings", async () => {
    const trusted = join(root, "trusted");
    mkdirSync(trusted, { recursive: true });
    writeFileSync(join(trusted, "t.md"), "Trusted text\n");
    writeFileSync(join(repo, "trust.md"), `@${join(trusted, "t.md")}\n`);
    assert.match((await read({ path: "trust.md" })).content[1].text, /outside the include scope/);
    const settings = { injection: { trustedDirs: [trusted] } };
    assert.match((await read({ path: "trust.md" }, {}, settings)).content[1].text, /Trusted text$/);
  });
});

describe("settings problem", () => {
  test("notified once", async () => {
    const stub = load({ injection: { fileLimit: -1 } });
    const event = { toolName: "read", toolCallId: "r", input: { path: "a.md" }, content: [], isError: false };
    await stub.emit("tool_result", event);
    await stub.emit("tool_result", event);
    assert.equal(stub.notes.length, 1);
    assert.match(stub.notes[0], /fileLimit/);
  });
});

describe("write guard", () => {
  const call = (toolName: string, input: object) => load().emit("tool_call", { toolName, toolCallId: "w", input }) as Promise<Result>;
  test("write of an oversized token", async () => {
    const result = await call("write", { path: "new.md", content: "see @big.md\n" });
    assert.equal(result.block, true);
    assert.match(result.reason, /@big\.md: 5999 chars/);
    assert.match(result.reason, /5000/);
  });
  test("write with a fragment", async () => assert.equal(await call("write", { path: "new.md", content: "@big.md#L1\n" }), undefined));
  test("edit that adds an oversized token", async () => {
    const result = await call("edit", { path: "a.md", edits: [{ oldText: "# A", newText: "# A\n@big.md" }] });
    assert.equal(result.block, true);
  });
  test("edit that keeps a token", async () =>
    assert.equal(await call("edit", { path: "a.md", edits: [{ oldText: "# A", newText: "# Alpha" }] }), undefined));
  test("edit whose old text does not match exactly", async () =>
    assert.equal((await call("edit", { path: "a.md", edits: [{ oldText: "#  A", newText: "# A\n@big.md" }] })).block, true));
  test("edit of a CRLF file", async () => {
    writeFileSync(join(repo, "crlf.md"), "# A\r\nline\r\n");
    assert.equal((await call("edit", { path: "crlf.md", edits: [{ oldText: "# A\nline", newText: "# A\n@big.md" }] })).block, true);
  });
  test("read of a path that does not resolve", async () =>
    assert.equal(await load().emit("tool_result", { toolName: "read", input: { path: "missing.md" }, content: [], isError: false }), undefined));
  test("not markdown", async () => assert.equal(await call("write", { path: "x.txt", content: "@big.md" }), undefined));
  test("missing target", async () => {
    const result = await call("write", { path: "new.md", content: "see @nothing.md\n" });
    assert.equal(result.block, true);
    assert.match(result.reason, /@nothing\.md names no file .*code span/);
  });
  test("a bare path that exists only beside the file", async () => {
    const result = await call("write", { path: "sub/new.md", content: "@only.md\n" });
    assert.match(result.reason, /@only\.md names no file .*For the file beside this one, write @\.\/only\.md\./);
  });
  test("a bare path that exists at the root and beside the file", async () => {
    const stub = load();
    assert.equal(await stub.emit("tool_call", { toolName: "write", toolCallId: "w", input: { path: "sub/new.md", content: "@README.md\n" } }), undefined);
    assert.match(stub.sent[0].content, /@README\.md includes .*repo\/README\.md\. For the file beside this one, write @\.\/README\.md\./);
  });
  test("./ path beside the file", async () => assert.equal(await call("write", { path: "sub/new.md", content: "@./only.md\n" }), undefined));
  test("outside the include scope", async () =>
    assert.match((await call("write", { path: "new.md", content: "@secret.md\n" })).reason, /@secret\.md is outside the include scope/));
  test("a part that does not exist", async () =>
    assert.match((await call("write", { path: "new.md", content: "@b.md#nothing\n" })).reason, /@b\.md#nothing includes nothing/));
});
