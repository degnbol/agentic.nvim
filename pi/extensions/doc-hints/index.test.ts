import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { NEXT_STEP } from "../../lib/guidance.ts";
import { gateBlock } from "../../permissions/gate.ts";
import { stubPi } from "../../test/stub-pi.ts";
import docHints from "./index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "doc-hints-index-")));
const docs = join(root, "docs");
const proj = join(root, "proj");
mkdirSync(join(docs, "t"), { recursive: true });
mkdirSync(proj);
after(() => rmSync(root, { recursive: true }));

const inj = join(docs, "t", "inj.md");
const req = join(docs, "t", "req.md");
const ptr = join(docs, "t", "ptr.md");
writeFileSync(inj, "---\ntriggers:\n  words: [injword]\n  paths: ['*.inj']\ninject: true\n---\nInject body\n@part.md\n");
writeFileSync(join(docs, "t", "part.md"), "Part text\n");
writeFileSync(req, "---\ntriggers:\n  paths: ['*.req', '*.both']\nrequire: edit\ninject: true\n---\nRequired guidance\n");
writeFileSync(ptr, "---\ntriggers:\n  paths: ['*.both']\nrequire: edit\n---\nPointer doc\n");

/** A `tool_call` block. */
type Block = { block: boolean; reason: string };

/** Returns a stub pi with the doc-hints extension loaded and `docHints.roots` set to `docs` and a missing directory, unless `settings` sets `docHints`. */
function load(settings: object = {}) {
  const stub = stubPi(proj, { docHints: { roots: [docs, join(root, "none")] }, ...settings });
  docHints(stub.pi);
  return stub;
}

const edit = (id: string, path: string) => ({ toolName: "edit", toolCallId: id, input: { path, edits: [] } });
/** Returns the block of the gates on a tool call, before the not-run line of the `tool_call` handler. */
const gate = (stub: ReturnType<typeof load>, event: object) => gateBlock(stub.pi.events, event as ToolCallEvent, stub.ctx) as Promise<Block | undefined>;

describe("inject without require", () => {
  test("the hint holds the doc text and its inclusions", async () => {
    const stub = load();
    await stub.emit("input", { text: "use injword", source: "interactive", streamingBehavior: "steer" });
    assert.equal(stub.sent.length, 1);
    assert.match(stub.sent[0].content, /^Doc: .*inj\.md \(matched word "injword"\)\.\nInject body\n@part\.md\n\n==> .*@part\.md \(.*\) <==\nPart text$/);
    assert.deepEqual(stub.sent[0].details, { files: [inj] });
  });
  test("body and inclusions within totalLimit", async () => {
    const stub = load({ injection: { fileLimit: 25, totalLimit: 25 } });
    await stub.emit("tool_call", { toolName: "read", toolCallId: "r", input: { path: "x.inj" } });
    assert.match(stub.sent[0].content, /\nPart\n\[truncated:/);
  });
});

describe("inject with require", () => {
  test("the first edit is blocked with the doc text, the retry passes", async () => {
    const stub = load();
    stub.assistantMessage("c1", "c2");
    const first = (await gate(stub, edit("c1", "y.req"))) as Block;
    assert.equal(first.block, true);
    assert.match(first.reason, /^Doc: .*req\.md \(matched path "\*\.req"\)\.\nRequired guidance\n\nChange the edit [^\n]*$/);
    const sibling = (await gate(stub, edit("c2", "y.req"))) as Block;
    assert.equal(sibling.reason, `The guidance of \`${req}\` is in the block of a sibling call.\n\n${NEXT_STEP}`);
    stub.assistantMessage("c3");
    assert.equal(await gate(stub, edit("c3", "y.req")), undefined);
  });
  test("injected texts first, then pointers", async () => {
    const stub = load();
    stub.assistantMessage("c1");
    const { reason } = (await gate(stub, edit("c1", "z.both"))) as Block;
    assert.match(reason, /^Doc: .*req\.md .*\nRequired guidance\n\nDoc: .*ptr\.md \(matched path "\*\.both"\)\. Read it\.\n\nChange the edit [^\n]*$/);
  });
  test("a claimed doc counts as hinted", async () => {
    const stub = load();
    stub.assistantMessage("c1");
    await stub.emit("tool_call", edit("c1", "y.req"));
    await stub.emit("tool_call", { toolName: "read", toolCallId: "r", input: { path: "y.req" } });
    assert.equal(stub.sent.length, 0);
  });
  test("without a claim, a read gets the pointer", async () => {
    const stub = load();
    await stub.emit("tool_call", { toolName: "read", toolCallId: "r", input: { path: "y.req" } });
    assert.match(stub.sent[0].content, /^Doc: .*req\.md \(matched path "\*\.req"\)\.$/);
  });
});

describe("skill directories", () => {
  const skills = join(root, "skills");
  for (const name of ["loaded", "unloaded"]) {
    mkdirSync(join(skills, name, "references"), { recursive: true });
    writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\n`);
    writeFileSync(join(skills, name, "references", "r.md"), `---\ntriggers:\n  words: [${name}word]\n---\nRef\n`);
  }
  test("the references of a loaded skill only", async () => {
    const stub = stubPi(proj, {}, [join(skills, "loaded", "SKILL.md")]);
    docHints(stub.pi);
    await stub.emit("input", { text: "loadedword unloadedword", source: "interactive", streamingBehavior: "steer" });
    assert.equal(stub.sent.length, 1);
    assert.deepEqual(stub.sent[0].details, { files: [join(skills, "loaded", "references", "r.md")] });
  });
});

describe("roots setting", () => {
  const prompt = (stub: ReturnType<typeof load>) =>
    stub.emit("input", { text: "use injword", source: "interactive", streamingBehavior: "steer" });
  test("no roots, no hints", async () => {
    const stub = load({ docHints: {} });
    await prompt(stub);
    assert.equal(stub.sent.length, 0);
    assert.equal(stub.notes.length, 0);
  });
  test("not a list of paths is reported once", async () => {
    const stub = load({ docHints: { roots: docs } });
    await prompt(stub);
    await prompt(stub);
    assert.equal(stub.sent.length, 0);
    assert.equal(stub.notes.length, 1);
    assert.match(stub.notes[0], /docHints\.roots/);
  });
});
