import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { NEXT_STEP } from "../../lib/guidance.ts";
import { gateBlock } from "../../permissions/gate.ts";
import { stubPi } from "../../test/stub-pi.ts";
import triggers from "../triggers/index.ts";
import sidecars from "./index.ts";

// A work tree under /tmp: sidecars apply there too.
const root = realpathSync(mkdtempSync(join(tmpdir(), "sidecars-index-")));
const at = (...parts: string[]) => join(root, ...parts);
// No ~/.agents/docs.
process.env.HOME = root;
for (const dir of [".git", "docs/pi", "multi", "big", ".agents/docs"]) mkdirSync(at(dir), { recursive: true });
const docsSidecar = at("docs", "EDITING.md");
writeFileSync(docsSidecar, "---\nk: v\n---\nDir guidance\n");
writeFileSync(at("multi", "x.editing.md"), "File guidance\n");
writeFileSync(at("multi", ".x.editing.md"), "Hidden guidance\n");
writeFileSync(at("multi", "EDITING.md"), "Multi guidance\n");
writeFileSync(at("big", "EDITING.md"), `${"x".repeat(51)}\n`);
writeFileSync(at(".agents", "docs", "req.md"), "---\ntriggers:\n  paths: ['*.req']\nrequire: edit\ninject: true\n---\nDoc guidance\n");
after(() => rmSync(root, { recursive: true }));

/** A `tool_call` block. */
type Block = { block: boolean; reason: string };

/** Returns a stub pi with the sidecars extension loaded, and `injection.fileLimit` 50. */
function load() {
  const stub = stubPi(root, { injection: { fileLimit: 50, totalLimit: 100 } });
  sidecars(stub.pi);
  /** Returns the block of the gates on a call of `toolName` on `path`, before the not-run line of the `tool_call` handler. */
  const call = (toolName: string, id: string, path: string) =>
    gateBlock(stub.pi.events, { type: "tool_call", toolName, toolCallId: id, input: { path, edits: [], content: "" } } as ToolCallEvent, stub.ctx) as Promise<
      Block | undefined
    >;
  return { ...stub, call };
}

const pointer = (file: string) => `Sidecar: ${file}. Read it.\n\n${NEXT_STEP}`;

describe("sidecars", () => {
  test("the first edit is blocked with the sidecar text, the retry in a later message passes", async () => {
    const { call, assistantMessage } = load();
    assistantMessage("c1");
    assert.deepEqual(await call("edit", "c1", at("docs", "pi", "pi.md")), { block: true, reason: `Sidecar: ${docsSidecar}.\nDir guidance\n\n${NEXT_STEP}` });
    assistantMessage("c2");
    assert.equal(await call("edit", "c2", at("docs", "pi", "pi.md")), undefined);
  });

  test("a write of a new file gets the sidecars of its directories", async () => {
    const { call, assistantMessage } = load();
    assistantMessage("c1");
    assert.match((await call("write", "c1", "docs/pi/new/n.md"))?.reason ?? "", /^Sidecar: .*docs\/EDITING\.md\.\nDir guidance\n\nChange the edit [^\n]*$/);
  });

  test("a sibling edit gets the sibling-call pointer", async () => {
    const { call, assistantMessage } = load();
    assistantMessage("c1", "c2");
    await call("edit", "c1", at("docs", "pi", "pi.md"));
    assert.deepEqual(await call("edit", "c2", at("docs", "pi", "pi.md")), {
      block: true,
      reason: `The guidance of \`${docsSidecar}\` is in the block of a sibling call.\n\n${NEXT_STEP}`,
    });
  });

  test("an edit after a read of the sidecar passes", async () => {
    const { call, readCall } = load();
    readCall("r1", docsSidecar);
    assert.equal(await call("edit", "c1", at("docs", "pi", "pi.md")), undefined);
  });

  test("a read, grep or ls of a target, and an edit of a sidecar, get nothing", async () => {
    const { call, sent } = load();
    for (const tool of ["read", "grep", "ls"]) assert.equal(await call(tool, `${tool}1`, at("docs", "pi", "pi.md")), undefined);
    assert.equal(await call("edit", "e1", docsSidecar), undefined);
    assert.equal(sent.length, 0);
  });

  test("a sidecar over injection.fileLimit gives a pointer until it is read", async () => {
    const { call, assistantMessage, readCall } = load();
    const file = at("big", "EDITING.md");
    assistantMessage("c1");
    assert.deepEqual(await call("edit", "c1", at("big", "x.md")), { block: true, reason: pointer(file) });
    assistantMessage("c2");
    assert.deepEqual(await call("edit", "c2", at("big", "x.md")), { block: true, reason: pointer(file) });
    readCall("r1", file);
    assert.equal(await call("edit", "c3", at("big", "x.md")), undefined);
  });

  test("several sidecars in one block, file sidecars first", async () => {
    const { call, assistantMessage } = load();
    assistantMessage("c1");
    const { reason } = (await call("edit", "c1", at("multi", "x.md"))) as Block;
    assert.equal(
      reason,
      [
        `Sidecar: ${at("multi", "x.editing.md")}.\nFile guidance`,
        `Sidecar: ${at("multi", ".x.editing.md")}.\nHidden guidance`,
        `Sidecar: ${at("multi", "EDITING.md")}.\nMulti guidance`,
        NEXT_STEP,
      ].join("\n\n"),
    );
  });

  test("a compaction that drops the claim gives the text again", async () => {
    const { call, assistantMessage, entries } = load();
    assistantMessage("c1");
    await call("edit", "c1", at("docs", "pi", "pi.md"));
    entries.length = 0;
    assistantMessage("c2");
    assert.match((await call("edit", "c2", at("docs", "pi", "pi.md")))?.reason ?? "", /Dir guidance/);
  });

  test("a required doc and a sidecar give one block, and the retry in a later message passes", async () => {
    const stub = stubPi(root);
    triggers(stub.pi);
    sidecars(stub.pi);
    const edit = (id: string) => ({ type: "tool_call", toolName: "edit", toolCallId: id, input: { path: "docs/y.req", edits: [] } }) as ToolCallEvent;
    stub.assistantMessage("c1");
    const block = await gateBlock(stub.pi.events, edit("c1"), stub.ctx);
    assert.match(block?.reason ?? "", /^Doc: .*req\.md .*\nDoc guidance\n\nChange the edit .*\n\nSidecar: .*docs\/EDITING\.md\.\nDir guidance\n\nChange the edit [^\n]*$/);
    stub.assistantMessage("c2");
    assert.equal(await gateBlock(stub.pi.events, edit("c2"), stub.ctx), undefined);
  });
});
