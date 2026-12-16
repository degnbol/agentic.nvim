// The bundle in pi/dist/, which pi loads without pi/node_modules: it reads
// the grammars from pi/dist/grammars/ and the local queries from pi/plans/queries/.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { makeRepo } from "../test/git-fixture.ts";
import { stubPi } from "../test/stub-pi.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "plans-bundle-")));
after(() => rmSync(tmp, { recursive: true }));
process.env.HOME = join(tmp, "home");
process.env.XDG_STATE_HOME = join(tmp, "state");
process.env.XDG_DATA_HOME = join(tmp, "data");
mkdirSync(join(tmp, "home"));

const app = join(tmp, "app");
makeRepo(app, { "src/a.ts": "export function parse(): void {}\n", "lua/m.lua": "local M = {}\nfunction M.setup() end\nreturn M\n" });
const stub = stubPi(app);
const { default: plans } = (await import(new URL("../dist/plans.js", import.meta.url).href)) as { default: (pi: ExtensionAPI) => void };
plans(stub.pi);

/** Runs plan_edit with `params` and returns the text of its result. */
async function edit(params: object): Promise<string> {
  const result = await stub.tools.get("plan_edit")!.execute("id", params, undefined, undefined, stub.ctx as never);
  return (result.content[0] as { text: string }).text;
}

test("plan_edit adds changes that name symbols of a .ts and a .lua file", async () => {
  const changes = [
    ["src/a.ts", "parse"],
    ["lua/m.lua", "M.setup"],
  ].map(([path, symbol]) => ({ op: "add", id: "fix", list: "changes", parent: "d1", item: { kind: "modify", path, symbol, what: "Change it" } }));
  const text = await edit({
    ops: [
      { op: "create", id: "fix", fields: { title: "Fix", summary: "fix a", kind: "bug", priority: 1 } },
      { op: "add", id: "fix", list: "decisions", item_id: "d1", item: { what: "Do it", reason: "Needed", provenance: "agent" } },
      ...changes,
    ],
  });
  assert.doesNotMatch(text, /error/i, text);
});
