import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { expandOptions, settingPaths } from "./settings.ts";

const DEFAULTS = { trustedDirs: [], fileLimit: 5000, totalLimit: 8000 };

describe("settingPaths", () => {
  test("undefined is empty", () => assert.deepEqual(settingPaths(undefined), []));
  test("symlinks resolved", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "settings-")));
    after(() => rmSync(dir, { recursive: true }));
    symlinkSync(dir, join(dir, "link"));
    assert.deepEqual(settingPaths([join(dir, "link", "x")]), [join(dir, "x")]);
  });
  test("~/ expanded", () => assert.ok(!settingPaths(["~/x"])![0].startsWith("~")));
  for (const value of ["/tmp", [1], {}, null, ["rel/dir"], ["~x"]]) test(`invalid: ${JSON.stringify(value)}`, () => assert.equal(settingPaths(value), undefined));
});

describe("expandOptions", () => {
  test("defaults", () => assert.deepEqual(expandOptions({}), DEFAULTS));
  test("override", () =>
    assert.deepEqual(expandOptions({ injection: { trustedDirs: ["/"], fileLimit: 100, totalLimit: 300 } }), {
      trustedDirs: ["/"],
      fileLimit: 100,
      totalLimit: 300,
    }));
  test("one override", () => assert.deepEqual(expandOptions({ injection: { totalLimit: 9000 } }), { ...DEFAULTS, totalLimit: 9000 }));
  for (const injection of [{ fileLimit: 0 }, { fileLimit: -5 }, { fileLimit: 1.5 }, { totalLimit: "8000" }, { fileLimit: 6000, totalLimit: 5999 }, 7, []]) {
    test(`invalid limits: ${JSON.stringify(injection)}`, () => {
      const { problem, ...rest } = expandOptions({ injection });
      assert.deepEqual(rest, DEFAULTS);
      assert.ok(problem);
    });
  }
  test("invalid trustedDirs keep valid limits", () => {
    const { problem, ...rest } = expandOptions({ injection: { trustedDirs: "/tmp", fileLimit: 100 } });
    assert.deepEqual(rest, { ...DEFAULTS, fileLimit: 100 });
    assert.match(problem!, /trustedDirs/);
  });
});
