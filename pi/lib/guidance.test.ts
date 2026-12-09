import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { stubPi } from "../test/stub-pi.ts";
import { type Guidance, guidanceClaimed, NEXT_STEP, requireGuidance } from "./guidance.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "guidance-")));
after(() => rmSync(dir, { recursive: true }));
const a = join(dir, "a.md");
const b = join(dir, "b.md");
writeFileSync(a, "---\nk: v\n---\nA body\n");
writeFileSync(b, "B body\n");

const OPTS = { trustedDirs: [], fileLimit: 5000, totalLimit: 8000, claimType: "t-claim" };
const item = (file: string, inject: boolean): Guidance => ({ file, header: `G: ${file}.`, inject });

/** Returns a stub pi and a function that runs `requireGuidance` on a call id and items. */
function load() {
  const stub = stubPi(dir);
  const run = (id: string, items: Guidance[]) => requireGuidance(stub.pi, stub.ctx, id, items, OPTS);
  return { ...stub, run };
}

describe("requireGuidance", () => {
  test("a file without inject gets a pointer and no claim", async () => {
    const { ctx, run } = load();
    assert.deepEqual(await run("c1", [item(a, false)]), { reason: `G: ${a}. Read it.\n\n${NEXT_STEP}`, blocked: [a] });
    assert.equal(guidanceClaimed(ctx, OPTS.claimType, a), false);
  });

  test("the first call gets the text without frontmatter and claims the file", async () => {
    const { ctx, run, assistantMessage } = load();
    assistantMessage("c1");
    assert.deepEqual(await run("c1", [item(a, true)]), { reason: `G: ${a}.\nA body\n\n${NEXT_STEP}`, blocked: [a] });
    assert.equal(guidanceClaimed(ctx, OPTS.claimType, a), true);
  });

  test("a sibling call gets a pointer to the block of the claiming call", async () => {
    const { run, assistantMessage } = load();
    assistantMessage("c1", "c2");
    await run("c1", [item(a, true)]);
    assert.deepEqual(await run("c2", [item(a, true)]), {
      reason: `The guidance of \`${a}\` is in the block of a sibling call.\n\n${NEXT_STEP}`,
      blocked: [a],
    });
  });

  test("a call of a later message passes", async () => {
    const { run, assistantMessage } = load();
    assistantMessage("c1");
    await run("c1", [item(a, true)]);
    assistantMessage("c2");
    assert.deepEqual(await run("c2", [item(a, true)]), { blocked: [] });
  });

  test("a read file passes", async () => {
    const { run, readCall } = load();
    readCall("r1", "a.md");
    assert.deepEqual(await run("c1", [item(a, false), item(a, true)]), { blocked: [] });
  });

  test("a text that fails to build leaves no claim", async () => {
    const { ctx, run } = load();
    const missing = join(dir, "missing.md");
    await assert.rejects(run("c1", [item(missing, true)]));
    assert.equal(guidanceClaimed(ctx, OPTS.claimType, missing), false);
  });

  test("texts in item order, then pointers", async () => {
    const { run, assistantMessage } = load();
    assistantMessage("c1");
    const pointer = join(dir, "p.md");
    const { reason } = await run("c1", [item(pointer, false), item(b, true), item(a, true)]);
    assert.equal(reason, `G: ${b}.\nB body\n\nG: ${a}.\nA body\n\nG: ${pointer}. Read it.\n\n${NEXT_STEP}`);
  });
});
