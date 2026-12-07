import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { forHost, sessionDir, sessionFiles, writeSession } from "./sessions.ts";

const tmp = mkdtempSync(join(tmpdir(), "pi-web-sessions-"));
after(() => rmSync(tmp, { recursive: true }));
process.env.XDG_STATE_HOME = tmp;

const cookie = (domain: string) => ({ name: domain, value: "v", domain, path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const });

test("forHost keeps the cookies and origins of the host and its parent domains", () => {
  const state = {
    cookies: [cookie("openreview.net"), cookie(".openreview.net"), cookie("api2.openreview.net"), cookie(".other.net"), cookie("view.net")],
    origins: [
      { origin: "https://openreview.net", localStorage: [] },
      { origin: "https://api2.openreview.net", localStorage: [] },
      { origin: "https://example.org", localStorage: [] },
    ],
  };
  const kept = forHost(state, "www.openreview.net");
  assert.deepEqual(
    kept.cookies.map((c) => c.domain),
    ["openreview.net", ".openreview.net"],
  );
  assert.deepEqual(
    kept.origins.map((o) => o.origin),
    ["https://openreview.net"],
  );
});

describe("sessionFiles", () => {
  const dir = sessionDir();
  mkdirSync(dir, { recursive: true });
  for (const name of ["openreview.net.zen.json", "openreview.net.chrome.json", "api.openreview.net.zen.json"]) writeFileSync(join(dir, name), "{}");

  test("the files of the hostname, Chrome before Zen", () => {
    assert.deepEqual(sessionFiles("https://openreview.net/forum?id=x"), [
      { file: join(dir, "openreview.net.chrome.json"), host: "openreview.net", browser: "chrome" },
      { file: join(dir, "openreview.net.zen.json"), host: "openreview.net", browser: "zen" },
    ]);
  });

  test("else the files of the nearest parent domain that has files", () => {
    assert.deepEqual(
      sessionFiles("https://v2.api.openreview.net/notes").map((s) => s.file),
      [join(dir, "api.openreview.net.zen.json")],
    );
    assert.equal(sessionFiles("https://www.openreview.net/").length, 2);
  });

  test("no files for another site", () => {
    assert.deepEqual(sessionFiles("https://example.org/"), []);
  });
});

test("writeSession writes mode 0600", async () => {
  const file = join(tmp, "w", "x.org.chrome.json");
  const session = { cookies: [cookie("x.org")], origins: [] };
  await writeSession(file, session);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), session);
});
