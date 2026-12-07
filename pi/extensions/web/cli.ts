#!/usr/bin/env node
// cli.ts <URL> <DIR> — fetch a URL through the access ladder (ladder.ts) and
// save the response in DIR. The logged-in step uses the `web.loginSites` and
// `web.loginBrowsers` settings of pi's global settings.json. Prints one JSON
// object to stdout: {path, url, kind, step}; `url` is the final URL, `kind`
// the file kind (see `fileKind`). Exit 1 with the reason on stderr when every
// step is blocked or the response has an HTTP error status.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { fileKind, saveExtension } from "../documents/files.ts";
import { climb } from "./ladder.ts";
import { loginFromSettings } from "./logins.ts";

/** Returns the `web` object of pi's global settings; undefined when the file or the object is absent. */
async function webSettings(): Promise<{ loginSites?: unknown; loginBrowsers?: unknown } | undefined> {
  const text = await readFile(join(getAgentDir(), "settings.json"), "utf8").catch(() => undefined);
  return text === undefined ? undefined : JSON.parse(text).web;
}

const [url, dir] = process.argv.slice(2);
if (!url || !dir) {
  console.error("usage: cli.ts <URL> <DIR>");
  process.exit(64);
}
try {
  const page = await climb(url, { login: loginFromSettings(await webSettings()) });
  if (page.status >= 400) throw new Error(`HTTP ${page.status} for ${page.url}`);
  const file = { contentType: page.contentType, body: page.body, name: page.fileName };
  const kind = await fileKind(file);
  const stem = page.fileName?.replace(/\.[^.]*$/, "") ?? createHash("sha256").update(url).digest("hex").slice(0, 8);
  const path = join(dir, `${stem}${saveExtension(kind, file)}`);
  await mkdir(dir, { recursive: true });
  await writeFile(path, page.body);
  console.log(JSON.stringify({ path, url: page.url, kind, step: page.step }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
