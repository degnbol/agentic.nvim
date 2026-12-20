import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
process.env.XDG_STATE_HOME = join(root, "state");
const errorLog = join(root, "state", "pi", "triggers.log");
const proj = join(root, "proj");
const docs = join(proj, ".agents", "docs");
mkdirSync(join(docs, "t"), { recursive: true });
after(() => rmSync(root, { recursive: true }));

const EDITS = "required: [edit, create, rewrite]";
const inj = join(docs, "t", "inj.md");
const req = join(docs, "t", "req.md");
const ptr = join(docs, "t", "ptr.md");
writeFileSync(inj, "---\nprompt: [injword]\npath: ['*.inj']\ninject: [prompt, read]\n---\nInject body\n@part.md\n");
writeFileSync(join(docs, "t", "part.md"), "Part text\n");
writeFileSync(req, `---\npath: ['*.req', '*.both']\n${EDITS}\n---\nRequired guidance\n`);
writeFileSync(ptr, `---\npath: ['*.both']\n${EDITS}\n---\n${"Pointer doc ".repeat(500)}\n`);
const lib = join(docs, "t", "lib.md");
const guard = join(docs, "t", "guard.md");
writeFileSync(lib, "---\ncontent: [libword]\n---\nLib doc\n");
writeFileSync(guard, `---\ncontent: [guardword]\n${EDITS}\n---\nGuard doc\n`);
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

describe("inject", () => {
  test("the hint holds the doc text and its inclusions", async () => {
    const stub = load();
    await stub.emit("input", { text: "use injword", source: "interactive", streamingBehavior: "steer" });
    assert.equal(stub.sent.length, 1);
    assert.match(stub.sent[0].content, /^Doc: .*inj\.md \(matched prompt "injword"\)\.\nInject body\n@part\.md\n\n==> .*@part\.md \(.*\) <==\nPart text$/);
    assert.deepEqual(stub.sent[0].details, { files: [inj], injected: [inj] });
  });
  test("body and inclusions within totalLimit", async () => {
    const stub = load({ injection: { fileLimit: 25, totalLimit: 25 } });
    await stub.emit("tool_call", { toolName: "read", toolCallId: "r", input: { path: "x.inj" } });
    assert.match(stub.sent[0].content, /\nPart\n\[truncated:/);
  });
  test("a body over fileLimit gives the pointer", async () => {
    const stub = load({ injection: { fileLimit: 5 } });
    await stub.emit("tool_call", { toolName: "read", toolCallId: "r", input: { path: "x.inj" } });
    assert.equal(stub.sent[0].content, `Doc: ${inj} (matched path "*.inj").`);
  });
  test("an injected text counts as a read: a required edit after it passes", async () => {
    const dir = join(root, "both");
    mkdirSync(join(dir, ".agents", "docs"), { recursive: true });
    writeFileSync(join(dir, ".agents", "docs", "both.md"), `---\npath: ['*.both2']\ninject: [read]\n${EDITS}\n---\nBoth body\n`);
    const stub = stubPi(dir, {});
    triggers(stub.pi);
    await stub.emit("tool_call", { toolName: "read", toolCallId: "r", input: { path: "x.both2" } });
    assert.match(stub.sent[0].content, /\nBoth body$/);
    stub.assistantMessage("c1");
    assert.equal(await gate(stub, edit("c1", "x.both2")), undefined);
  });
  test("an event that the inject list does not name gives the pointer", async () => {
    const stub = load();
    await stub.emit("tool_call", edit("e", "x.inj"));
    assert.equal(stub.sent[0].content, `Doc: ${inj} (matched path "*.inj").`);
  });
});

describe("required", () => {
  test("the first edit is blocked with the doc text, the retry passes", async () => {
    const stub = load();
    stub.assistantMessage("c1", "c2");
    const first = (await gate(stub, edit("c1", "y.req"))) as Block;
    assert.equal(first.block, true);
    assert.match(first.reason, /^Doc: .*req\.md \(matched path "\*\.req"\)\.\nRequired guidance\n\nChange the call [^\n]*$/);
    const sibling = (await gate(stub, edit("c2", "y.req"))) as Block;
    assert.equal(sibling.reason, `The guidance of \`${req}\` is in the block of a sibling call.\n\n${NEXT_STEP}`);
    stub.assistantMessage("c3");
    assert.equal(await gate(stub, edit("c3", "y.req")), undefined);
  });
  test("texts first, then the pointers of bodies over fileLimit", async () => {
    const stub = load();
    stub.assistantMessage("c1");
    const { reason } = (await gate(stub, edit("c1", "z.both"))) as Block;
    assert.match(reason, /^Doc: .*req\.md .*\nRequired guidance\n\nDoc: .*ptr\.md \(matched path "\*\.both"\)\. Read it\.\n\nChange the call [^\n]*$/);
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
    assert.deepEqual(stub.sent[0]?.details, { files: [lib], injected: [] });
  });
  test("an edit's old text does not", async () => {
    const stub = load();
    await stub.emit("tool_call", editText("e1", "import libword", "a"));
    assert.equal(stub.sent.length, 0);
  });
  test("required blocks a write whose content matches", async () => {
    const stub = load();
    stub.assistantMessage("w1");
    const { reason } = (await gate(stub, write("w1", "guardword"))) as Block;
    assert.match(reason, /^Doc: .*guard\.md \(matched content "guardword"\)\.\nGuard doc\n\nChange the call [^\n]*$/);
  });
  test("a frontmatter of the old form is reported with the new form", async () => {
    const old = join(root, "old");
    mkdirSync(join(old, ".agents", "docs"), { recursive: true });
    writeFileSync(join(old, ".agents", "docs", "x.md"), "---\ntriggers:\n  prompt: [x]\n---\n");
    const stub = stubPi(old, {});
    triggers(stub.pi);
    await stub.emit("input", { text: "x", source: "interactive", streamingBehavior: "steer" });
    assert.match(stub.notes[0], /^Triggers skip .*x\.md: triggers is replaced by the top-level match lists/);
  });
});

describe("skill directories", () => {
  const skills = join(root, "skills");
  for (const name of ["loaded", "unloaded"]) {
    mkdirSync(join(skills, name, "references"), { recursive: true });
    writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\npath: ['*.${name}']\n${EDITS}\n---\n`);
    writeFileSync(join(skills, name, "references", "r.md"), `---\nprompt: [${name}word]\n---\nRef\n`);
  }
  const loaded = join(skills, "loaded", "SKILL.md");
  test("the references of a loaded skill only", async () => {
    const stub = load({}, [loaded]);
    await stub.emit("input", { text: "loadedword unloadedword", source: "interactive", streamingBehavior: "steer" });
    assert.equal(stub.sent.length, 1);
    assert.deepEqual(stub.sent[0].details, { files: [join(skills, "loaded", "references", "r.md")], injected: [] });
  });
  test("a required SKILL.md blocks an edit with its command and path", async () => {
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
    assert.deepEqual(stub.sent[0].details, { files: [inj], injected: [inj] });
  });
  test("a bad frontmatter is skipped and reported once; the other files act", async () => {
    const bad = join(root, "bad");
    const badDocs = join(bad, ".agents", "docs");
    mkdirSync(badDocs, { recursive: true });
    writeFileSync(join(badDocs, "x.md"), "---\nprompt: [\n---\n");
    writeFileSync(join(badDocs, "ok.md"), "---\nprompt: [okword]\n---\nOk\n");
    const stub = stubPi(bad, {});
    triggers(stub.pi);
    const prompt = () => stub.emit("input", { text: "okword", source: "interactive", streamingBehavior: "steer" });
    await prompt();
    await prompt();
    assert.deepEqual(stub.sent[0].details, { files: [join(badDocs, "ok.md")], injected: [] });
    assert.equal(stub.notes.length, 1);
    assert.match(stub.notes[0], /^Triggers skip .*x\.md/);
    assert.match(readFileSync(errorLog, "utf8"), /x\.md/);
  });
  test("more bad files give one warning with the count and the log", async () => {
    const many = join(root, "many-bad");
    const manyDocs = join(many, ".agents", "docs");
    mkdirSync(manyDocs, { recursive: true });
    for (const name of ["a.md", "b.md", "c.md"]) writeFileSync(join(manyDocs, name), "---\nprompt: [\n---\n");
    const stub = stubPi(many, {});
    triggers(stub.pi);
    await stub.emit("input", { text: "x", source: "interactive", streamingBehavior: "steer" });
    assert.equal(stub.notes.length, 1);
    assert.match(stub.notes[0], new RegExp(`^Triggers skip 3 files, first .*; see ${errorLog}$`));
    const log = readFileSync(errorLog, "utf8");
    for (const name of ["a.md", "b.md", "c.md"]) assert.ok(log.includes(join(manyDocs, name)));
  });
  test("a later bad file gives a warning that names only it", async () => {
    const later = join(root, "later-bad");
    const laterDocs = join(later, ".agents", "docs");
    mkdirSync(laterDocs, { recursive: true });
    writeFileSync(join(laterDocs, "a.md"), "---\nprompt: [\n---\n");
    const stub = stubPi(later, {});
    triggers(stub.pi);
    const prompt = () => stub.emit("input", { text: "x", source: "interactive", streamingBehavior: "steer" });
    await prompt();
    writeFileSync(join(laterDocs, "b.md"), "---\nprompt: [\n---\n");
    await prompt();
    assert.equal(stub.notes.length, 2);
    assert.match(stub.notes[1], new RegExp(`^Triggers skip ${join(laterDocs, "b.md")}:`));
  });
  test("a log that is not written: the warning lists the files", async () => {
    const noLog = join(root, "no-log");
    const noLogDocs = join(noLog, ".agents", "docs");
    mkdirSync(noLogDocs, { recursive: true });
    for (const name of ["a.md", "b.md"]) writeFileSync(join(noLogDocs, name), "---\nprompt: [\n---\n");
    const state = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = join(noLogDocs, "a.md");
    try {
      const stub = stubPi(noLog, {});
      triggers(stub.pi);
      await stub.emit("input", { text: "x", source: "interactive", streamingBehavior: "steer" });
      assert.equal(stub.notes.length, 1);
      assert.match(stub.notes[0], /^Triggers skip 2 files, first .*a\.md.*is not written/);
      assert.ok(stub.notes[0].includes(`\n${join(noLogDocs, "b.md")}:`));
    } finally {
      process.env.XDG_STATE_HOME = state;
    }
  });
});

describe("guidance files beside their targets", () => {
  const at = (...parts: string[]) => join(proj, ...parts);
  for (const dir of ["guided/pi", "multi", "big"]) mkdirSync(at(dir), { recursive: true });
  const dirFile = at("guided", ".agents.md");
  writeFileSync(dirFile, `---\n${EDITS}\n---\nDir guidance\n`);
  writeFileSync(at("multi", ".x.agents.md"), `---\n${EDITS}\n---\nFile guidance\n`);
  writeFileSync(at("multi", ".agents.md"), `---\n${EDITS}\n---\nMulti guidance\n`);
  writeFileSync(at("big", ".agents.md"), `---\n${EDITS}\n---\n${"x".repeat(51)}\n`);
  /** Returns a stub pi with `injection.fileLimit` 50, and the block of the gates on a call of `toolName` on `path`. */
  function loadSmall() {
    const stub = load({ injection: { fileLimit: 50, totalLimit: 100 } });
    const call = (toolName: string, id: string, path: string) => gate(stub, { type: "tool_call", toolName, toolCallId: id, input: { path, edits: [], content: "" } });
    return { ...stub, call };
  }
  const pointer = (file: string) => `Doc: ${file} (matched path "**"). Read it.\n\n${NEXT_STEP}`;

  test("a read of a target hints the guidance file; after its read, the edit passes", async () => {
    const { call, sent, readCall } = loadSmall();
    assert.equal(await call("read", "r1", at("guided", "pi", "pi.md")), undefined);
    assert.equal(sent[0].content, `Doc: ${dirFile} (matched path "**").`);
    readCall("r2", dirFile);
    assert.equal(await call("edit", "c1", at("guided", "pi", "pi.md")), undefined);
  });
  test("a search of a directory hints its own guidance file", async () => {
    const { call, sent } = loadSmall();
    await call("grep", "g1", at("guided"));
    assert.deepEqual(sent[0].details, { files: [dirFile], injected: [] });
  });
  test("the first edit is blocked with the text, the retry in a later message passes", async () => {
    const { call, assistantMessage } = loadSmall();
    assistantMessage("c1");
    assert.deepEqual(await call("edit", "c1", at("guided", "pi", "pi.md")), {
      block: true,
      reason: `Doc: ${dirFile} (matched path "**").\nDir guidance\n\n${NEXT_STEP}`,
    });
    assistantMessage("c2");
    assert.equal(await call("edit", "c2", at("guided", "pi", "pi.md")), undefined);
  });
  test("a write of a new file gets the guidance files of its directories", async () => {
    const { call, assistantMessage } = loadSmall();
    assistantMessage("c1");
    assert.match((await call("write", "c1", "guided/pi/new/n.md"))?.reason ?? "", /^Doc: .*guided\/\.agents\.md .*\nDir guidance\n\nChange the call [^\n]*$/);
  });
  test("an edit of a guidance file gets nothing from it", async () => {
    const { call, sent } = loadSmall();
    assert.equal(await call("edit", "e1", dirFile), undefined);
    assert.equal(sent.length, 0);
  });
  test("a body over injection.fileLimit gives a pointer until it is read", async () => {
    const { call, assistantMessage, readCall } = loadSmall();
    const file = at("big", ".agents.md");
    assistantMessage("c1");
    assert.deepEqual(await call("edit", "c1", at("big", "x.md")), { block: true, reason: pointer(file) });
    assistantMessage("c2");
    assert.deepEqual(await call("edit", "c2", at("big", "x.md")), { block: true, reason: pointer(file) });
    readCall("r1", file);
    assert.equal(await call("edit", "c3", at("big", "x.md")), undefined);
  });
  test("several guidance files in one block, the stem file first", async () => {
    const { call, assistantMessage } = loadSmall();
    assistantMessage("c1");
    const { reason } = (await call("edit", "c1", at("multi", "x.md"))) as Block;
    assert.equal(
      reason,
      [`Doc: ${at("multi", ".x.agents.md")} (matched path "x.*").\nFile guidance`, `Doc: ${at("multi", ".agents.md")} (matched path "**").\nMulti guidance`, NEXT_STEP].join(
        "\n\n",
      ),
    );
  });
  test("a compaction that drops the claim gives the text again", async () => {
    const { call, assistantMessage, entries } = loadSmall();
    assistantMessage("c1");
    await call("edit", "c1", at("guided", "pi", "pi.md"));
    entries.length = 0;
    assistantMessage("c2");
    assert.match((await call("edit", "c2", at("guided", "pi", "pi.md")))?.reason ?? "", /Dir guidance/);
  });
  test("a required doc and a guidance file give one block", async () => {
    const { call, assistantMessage } = loadSmall();
    assistantMessage("c1");
    assert.match((await call("edit", "c1", at("guided", "y.req")))?.reason ?? "", /^Doc: .*req\.md .*\nRequired guidance\n\nDoc: .*guided\/\.agents\.md .*\nDir guidance\n\nChange the call [^\n]*$/);
  });
});

describe("bash", () => {
  const at = (...parts: string[]) => join(proj, ...parts);
  mkdirSync(at("deletes"), { recursive: true });
  writeFileSync(at("deletes", ".agents.md"), "---\nrequired: [delete]\n---\nDelete guidance\n");
  writeFileSync(at("deletes", "f"), "");
  writeFileSync(at("guided", "g.md"), "");
  /** Returns a stub pi under zsh, and the block of the gates on a bash call of `command`. */
  function loadZsh() {
    const stub = load({ shellPath: "/bin/zsh" });
    const bash = (id: string, command: string) => gate(stub, { type: "tool_call", toolName: "bash", toolCallId: id, input: { command } });
    return { ...stub, bash };
  }

  test("cat of a file injects its inject-on-read doc", async () => {
    const { bash, sent } = loadZsh();
    assert.equal(await bash("b1", "cat x.inj"), undefined);
    assert.deepEqual(sent[0].details, { files: [inj], injected: [inj] });
  });
  test("sed -i of a guided file is blocked, and the reason names the target", async () => {
    const { bash, assistantMessage } = loadZsh();
    assistantMessage("b1");
    const { reason } = (await bash("b1", "sed -i s/a/b/ guided/g.md")) as Block;
    assert.match(reason, new RegExp(`^Doc: ${at("guided", ".agents.md")} .* Applies to ${at("guided", "g.md")}\\.\\nDir guidance\\n`));
  });
  test("two required targets give one block that names both", async () => {
    const { bash, assistantMessage } = loadZsh();
    assistantMessage("b1");
    const { reason } = (await bash("b1", "tee guided/g.md multi/x.md")) as Block;
    assert.match(reason, new RegExp(`Applies to ${at("guided", "g.md")}\\.`));
    assert.match(reason, new RegExp(`Applies to ${at("multi", "x.md")}\\.`));
  });
  test("rm is blocked by required: [delete], not by required: [rewrite]", async () => {
    const { bash, assistantMessage } = loadZsh();
    assistantMessage("b1", "b2");
    assert.match(((await bash("b1", "rm deletes/f")) as Block).reason, /Delete guidance/);
    assert.equal(await bash("b2", "rm guided/g.md"), undefined);
  });
  test("a target that is not known gives no file event", async () => {
    const { bash, sent } = loadZsh();
    assert.equal(await bash("b1", "cat $X"), undefined);
    assert.equal(await bash("b2", "cd $D; cat x.inj"), undefined);
    assert.equal(sent.length, 0);
  });
  test("a target that cannot be stat'ed does not block", async () => {
    const locked = at("locked");
    mkdirSync(locked);
    chmodSync(locked, 0);
    after(() => chmodSync(locked, 0o755));
    const { bash } = loadZsh();
    assert.equal(await bash("b1", `cat ${join(locked, "f")}`), undefined);
  });
  test("a write in code that another command reads only hints", async () => {
    writeFileSync(at("edit.sh"), "sed -i s/a/b/ guided/g.md\n");
    const { bash, assistantMessage, sent } = loadZsh();
    assistantMessage("b1");
    assert.equal(await bash("b1", "source ./edit.sh"), undefined);
    assert.deepEqual(sent[0]?.details, { files: [at("guided", ".agents.md")], injected: [] });
  });
  test("after a cd to one of two directories, an absolute target still blocks", async () => {
    const { bash, assistantMessage } = loadZsh();
    assistantMessage("b1");
    const reason = ((await bash("b1", `cd ${at("multi")} || cd ${at("big")}; sed -i s/a/b/ ${at("guided", "g.md")}`)) as Block | undefined)?.reason;
    assert.match(reason ?? "", /Dir guidance/);
  });
  test("a relative target of one of several directories only hints", async () => {
    const { bash, assistantMessage, sent } = loadZsh();
    assistantMessage("b1");
    assert.equal(await bash("b1", `cd ${at("guided")} || cd ${at("multi")}; echo x > g.md`), undefined);
    assert.ok((sent[0]?.details as { files: string[] } | undefined)?.files.includes(at("guided", ".agents.md")));
  });
  test("under /tmp, a doc's required only hints", async () => {
    const { bash, assistantMessage } = loadZsh();
    assistantMessage("b1");
    assert.equal(await bash("b1", "sed -i s/a/b/ /private/tmp/y.req"), undefined);
  });
});
