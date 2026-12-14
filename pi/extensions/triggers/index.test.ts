import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { NEXT_STEP } from "../../lib/guidance.ts";
import { gateBlock } from "../../permissions/gate.ts";
import { stubPi } from "../../test/stub-pi.ts";
import triggers from "./index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "triggers-index-")));
// No ~/.agents/docs.
process.env.HOME = root;
const proj = join(root, "proj");
const docs = join(proj, ".agents", "docs");
mkdirSync(join(docs, "t"), { recursive: true });
after(() => rmSync(root, { recursive: true }));

const inj = join(docs, "t", "inj.md");
const req = join(docs, "t", "req.md");
const ptr = join(docs, "t", "ptr.md");
writeFileSync(inj, "---\ntriggers:\n  prompt: [injword]\n  paths: ['*.inj']\ninject: true\n---\nInject body\n@part.md\n");
writeFileSync(join(docs, "t", "part.md"), "Part text\n");
writeFileSync(req, "---\ntriggers:\n  paths: ['*.req', '*.both']\nrequire: edit\ninject: true\n---\nRequired guidance\n");
writeFileSync(ptr, "---\ntriggers:\n  paths: ['*.both']\nrequire: edit\n---\nPointer doc\n");
const lib = join(docs, "t", "lib.md");
const guard = join(docs, "t", "guard.md");
writeFileSync(lib, "---\ntriggers:\n  content: [libword]\n---\nLib doc\n");
writeFileSync(guard, "---\ntriggers:\n  content: [guardword]\nrequire: edit\n---\nGuard doc\n");
const topic = join(docs, "topic");
mkdirSync(topic);
writeFileSync(join(topic, "triggers.yaml"), "prompt: [topicword]\n");
writeFileSync(join(topic, "a.md"), "# A\n");

/** A `tool_call` block. */
type Block = { block: boolean; reason: string };

/** Returns a stub pi in `proj` with the triggers extension loaded. */
function load(settings: object = {}, skills: string[] = []) {
  const stub = stubPi(proj, settings, skills);
  triggers(stub.pi);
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
    assert.match(stub.sent[0].content, /^Doc: .*inj\.md \(matched prompt "injword"\)\.\nInject body\n@part\.md\n\n==> .*@part\.md \(.*\) <==\nPart text$/);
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

describe("topic", () => {
  test("the hint lists the topic, also after a read of a topic file", async () => {
    const stub = load();
    stub.readCall("r", join(topic, "a.md"));
    await stub.emit("input", { text: "use topicword", source: "interactive", streamingBehavior: "steer" });
    assert.equal(stub.sent.length, 1);
    assert.equal(stub.sent[0].content, `Docs: ${topic}/ (matched prompt "topicword").\n- a.md: A`);
  });
});

describe("content", () => {
  const write = (id: string, content: string) => ({ toolName: "write", toolCallId: id, input: { path: "a.py", content } });
  const editText = (id: string, oldText: string, newText: string) => ({
    toolName: "edit",
    toolCallId: id,
    input: { path: "a.py", edits: [{ oldText: "x", newText: "y" }, { oldText, newText }] },
  });
  test("a write's content hints once", async () => {
    const stub = load();
    await stub.emit("tool_call", write("w1", "import libword\n"));
    await stub.emit("tool_call", write("w2", "import libword\n"));
    assert.equal(stub.sent.length, 1);
    assert.equal(stub.sent[0].content, `Doc: ${lib} (matched content "libword").`);
  });
  test("an edit's new text hints", async () => {
    const stub = load();
    await stub.emit("tool_call", editText("e1", "a", "import libword"));
    assert.deepEqual(stub.sent[0]?.details, { files: [lib] });
  });
  test("an edit's old text does not", async () => {
    const stub = load();
    await stub.emit("tool_call", editText("e1", "import libword", "a"));
    assert.equal(stub.sent.length, 0);
  });
  test("require blocks a write whose content matches", async () => {
    const stub = load();
    stub.assistantMessage("w1");
    const { reason } = (await gate(stub, write("w1", "guardword"))) as Block;
    assert.equal(reason, `Doc: ${guard} (matched content "guardword"). Read it.\n\n${NEXT_STEP}`);
  });
  test("words is reported as an unknown kind", async () => {
    const old = join(root, "old");
    mkdirSync(join(old, ".agents", "docs"), { recursive: true });
    writeFileSync(join(old, ".agents", "docs", "x.md"), "---\ntriggers:\n  words: [x]\n---\n");
    const stub = stubPi(old, {});
    triggers(stub.pi);
    await stub.emit("input", { text: "x", source: "interactive", streamingBehavior: "steer" });
    assert.match(stub.notes[0], /^Triggers are off: .*x\.md: unknown trigger kind words$/);
  });
});

describe("skill directories", () => {
  const skills = join(root, "skills");
  for (const name of ["loaded", "unloaded"]) {
    mkdirSync(join(skills, name, "references"), { recursive: true });
    writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\ntriggers:\n  paths: ['*.${name}']\nrequire: edit\n---\n`);
    writeFileSync(join(skills, name, "references", "r.md"), `---\ntriggers:\n  prompt: [${name}word]\n---\nRef\n`);
  }
  const loaded = join(skills, "loaded", "SKILL.md");
  test("the references of a loaded skill only", async () => {
    const stub = load({}, [loaded]);
    await stub.emit("input", { text: "loadedword unloadedword", source: "interactive", streamingBehavior: "steer" });
    assert.equal(stub.sent.length, 1);
    assert.deepEqual(stub.sent[0].details, { files: [join(skills, "loaded", "references", "r.md")] });
  });
  test("a SKILL.md with require blocks an edit with its command and path", async () => {
    const stub = load({}, [loaded]);
    stub.assistantMessage("c1");
    const { reason } = (await gate(stub, edit("c1", "x.loaded"))) as Block;
    assert.equal(reason, `Skill /skill:loaded: ${loaded} (matched path "*.loaded"). Read it.\n\n${NEXT_STEP}`);
  });
  test("a skill block in a user message counts as a read of its SKILL.md", async () => {
    const stub = load({}, [loaded]);
    stub.entries.push({ type: "message", message: { role: "user", content: `<skill name="loaded" location="${loaded}">\nBody\n</skill>` } });
    stub.assistantMessage("c1");
    assert.equal(await gate(stub, edit("c1", "x.loaded")), undefined);
  });
});

describe("doc directories", () => {
  test("a doc in .agents/docs of an ancestor of the cwd", async () => {
    const stub = stubPi(join(proj, "deep", "er"), {});
    mkdirSync(join(proj, "deep", "er"), { recursive: true });
    triggers(stub.pi);
    await stub.emit("input", { text: "use injword", source: "interactive", streamingBehavior: "steer" });
    assert.deepEqual(stub.sent[0].details, { files: [inj] });
  });
  test("a bad frontmatter is reported once", async () => {
    const bad = join(root, "bad");
    mkdirSync(join(bad, ".agents", "docs"), { recursive: true });
    writeFileSync(join(bad, ".agents", "docs", "x.md"), "---\ntriggers: [\n---\n");
    const stub = stubPi(bad, {});
    triggers(stub.pi);
    const prompt = () => stub.emit("input", { text: "x", source: "interactive", streamingBehavior: "steer" });
    await prompt();
    await prompt();
    assert.equal(stub.sent.length, 0);
    assert.equal(stub.notes.length, 1);
    assert.match(stub.notes[0], /^Triggers are off: .*x\.md/);
  });
});
