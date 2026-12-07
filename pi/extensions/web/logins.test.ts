import assert from "node:assert/strict";
import { test } from "node:test";
import { forHost, loginFromSettings, loginSite } from "./logins.ts";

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

test("loginSite: the listed site that is the hostname or a parent domain of it", () => {
  const sites = ["example.org", "openreview.net"];
  assert.equal(loginSite("https://openreview.net/forum?id=x", sites), "openreview.net");
  assert.equal(loginSite("https://api2.openreview.net/notes", sites), "openreview.net");
  assert.equal(loginSite("https://view.net/", sites), undefined);
  assert.equal(loginSite("https://net/", sites), undefined);
});

test("loginFromSettings: the sites and one cookie source per browser; zen by default", () => {
  assert.equal(loginFromSettings(undefined), undefined);
  assert.equal(loginFromSettings({ loginSites: [] }), undefined);
  const login = loginFromSettings({ loginSites: ["openreview.net"] });
  assert.deepEqual(login?.sites, ["openreview.net"]);
  assert.deepEqual(
    login?.sources.map((source) => source.name),
    ["zen"],
  );
  assert.deepEqual(
    loginFromSettings({ loginSites: ["a.org"], loginBrowsers: ["chrome", "zen"] })?.sources.map((source) => source.name),
    ["chrome", "zen"],
  );
  assert.throws(() => loginFromSettings({ loginSites: "openreview.net" }), /web.loginSites/);
  assert.throws(() => loginFromSettings({ loginSites: ["a.org"], loginBrowsers: ["safari"] }), /web.loginBrowsers/);
});
