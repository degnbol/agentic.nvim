import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { BlockedError, blockReason, climb } from "./ladder.ts";
import { sessionDir, writeSession } from "./sessions.ts";

const URL_ = "https://journal.org/article/1";
const article = `<html><body><article>${"<p>Real content of the page.</p>".repeat(30)}</article></body></html>`;

/** Returns a response to a GET of URL_, not redirected unless `url` is given. */
const response = (status: number, contentType: string, body: string, headers: Record<string, string> = {}, url = URL_) => ({
  url,
  status,
  headers: new Headers({ "content-type": contentType, ...headers }),
  body: new TextEncoder().encode(body),
});

describe("blockReason", () => {
  test("status and body markers", () => {
    const cases: [number, string, string, string | undefined][] = [
      [200, "text/html", article, undefined],
      [404, "text/html", "<html>Not found</html>", undefined],
      [200, "application/pdf", "%PDF-1.7", undefined],
      [403, "text/html", article, "HTTP 403"],
      [429, "text/html", "", "HTTP 429"],
      [503, "text/html", "<title>Just a moment...</title>", "HTTP 503"],
      [200, "text/html", '<html><head><title>Just a moment...</title></head><body><div id="cf-chl-widget"></div></body></html>', "bot challenge"],
      [200, "text/html", "<html><body>Please verify you are a human (captcha)</body></html>", "bot challenge"],
      [200, "text/html", "<html><head><title>Preparing to download ...</title></head><body></body></html>", "bot challenge"],
      [200, "text/html", '<html><body><h2>Complete the check below</h2><div class="cf-turnstile" data-sitekey="0x4A"></div></body></html>', "bot challenge"],
      [200, "text/html", `${article}<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>`, "bot challenge (Cloudflare JS challenge)"],
      [200, "text/html", article.replace("<article>", "<article><p>Incapsula incident ID: 123</p>"), "bot challenge (Imperva/Incapsula incident)"],
      [200, "text/html", "<html><body><noscript>You need to enable JavaScript to run this app.</noscript><div id=root></div></body></html>", "page needs JavaScript"],
      [200, "text/html", '<html><body><div id="root"></div><script src="/app.js"></script></body></html>', "page needs JavaScript"],
      [200, "text/html", "<html><body><p>A short page.</p><script src=/s.js></script></body></html>", undefined],
      [200, "text/html", "", "empty body"],
      [200, "application/pdf", "", "empty body"],
      [200, "application/json", '{"text": "Please verify you are a human (captcha)"}', undefined],
    ];
    for (const [status, contentType, body, expected] of cases)
      assert.equal(blockReason(response(status, contentType, body), { url: URL_ }), expected, `${status} ${body.slice(0, 40)}`);
  });

  test("vendor challenge headers, whatever the body", () => {
    assert.equal(blockReason(response(403, "text/html", article, { "cf-mitigated": "challenge" }), { url: URL_ }), "Cloudflare challenge (cf-mitigated header)");
    assert.equal(blockReason(response(202, "text/html", "", { "x-amzn-waf-action": "challenge" }), { url: URL_ }), "AWS WAF challenge (x-amzn-waf-action header)");
    assert.equal(blockReason(response(405, "text/html", article, { "x-amzn-waf-action": "captcha" }), { url: URL_ }), "AWS WAF captcha (x-amzn-waf-action header)");
  });

  test("a redirect to a challenge path is blocked; a challenge path that was requested is not", () => {
    const challenge = "https://openreview.net/challenge?redirect=%2Fforum%3Fid%3Dx";
    assert.equal(blockReason(response(200, "text/html", article, {}, challenge), { url: "https://openreview.net/forum?id=x" }), "challenge redirect");
    assert.equal(blockReason(response(200, "text/html", article, {}, "https://x.org/captcha/verify"), { url: "https://x.org/a" }), "challenge redirect");
    assert.equal(blockReason(response(200, "text/html", article, {}, "https://x.org/challenge-results"), { url: "https://x.org/challenge-results" }), undefined);
    assert.equal(blockReason(response(200, "text/html", article, {}, "https://x.org/challenge.html"), { url: "https://x.org/a" }), "challenge redirect");
    assert.equal(blockReason(response(200, "text/html", article, {}, "https://x.org/articles/1-challenges-in-folding"), { url: "http://x.org/articles/1" }), undefined);
  });

  test("the expected title in the body", () => {
    const title = "Folding & dynamics of α-helices in water";
    const withTitle = `<html><head><title>Journal</title></head><body><h1>Folding &amp; Dynamics of &alpha;-Helices in water</h1>${article}</body></html>`;
    const inHeadOnly = `<html><head><title>${title}</title><meta name="citation_title" content="${title}"></head><body>${article}</body></html>`;
    const mostWords = `<html><body><h1>Folding and dynamics of α-helices in solution</h1></body></html>`;
    const fewWords = `<html><body><h1>Dynamics of water</h1>${article}</body></html>`;
    assert.equal(blockReason(response(200, "text/html", withTitle), { url: URL_, title }), undefined);
    assert.equal(blockReason(response(200, "text/html", mostWords), { url: URL_, title }), undefined);
    const noBodyTag = `<!doctype html><title>Journal</title><h1>${title.replace("&", "&amp;")}</h1>`;
    assert.equal(blockReason(response(200, "text/html", noBodyTag), { url: URL_, title }), undefined);
    assert.equal(blockReason(response(200, "text/html", fewWords), { url: URL_, title }), "expected title absent");
    assert.equal(blockReason(response(200, "text/html", inHeadOnly), { url: URL_, title }), "expected title absent");
    assert.equal(blockReason(response(200, "text/html", article, {}, "https://x.org/a.pdf"), { url: "https://x.org/a.pdf", title }), "expected title absent");
    assert.equal(blockReason(response(200, "application/pdf", "%PDF-1.7"), { url: URL_, title }), undefined);
    assert.equal(blockReason(response(200, "text/html", "<html><body><h1>Capture of CO<sub>2</sub></h1><p>Text</p></body></html>"), { url: URL_, title: "Capture of CO2" }), undefined);
    assert.equal(blockReason(response(404, "text/html", "<html>Not found</html>"), { url: URL_, title }), undefined);
  });
});

describe("climb: the logged-in step", { timeout: 300_000 }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "pi-web-ladder-"));
  process.env.XDG_STATE_HOME = tmp;
  // A site that answers 403 unless the request has the cookie token=good; a
  // page it serves sets the cookie fresh=1.
  const cookies: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    if (request.url !== "/") return void response.writeHead(404).end();
    cookies.push(request.headers.cookie);
    const good = /(^|; )token=good(;|$)/.test(request.headers.cookie ?? "");
    response.writeHead(good ? 200 : 403, { "content-type": "text/html", ...(good && { "set-cookie": "fresh=1; Max-Age=3600" }) });
    response.end(article);
  });
  const listening = new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => {
    server.close();
    rmSync(tmp, { recursive: true });
  });
  const url = async () => {
    await listening;
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  };
  const file = join(sessionDir(), "127.0.0.1.chrome.json");
  const token = (value: string) => ({ name: "token", value, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const });
  const blocked = async (target: string) => {
    const error = await climb(target, {}).then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(error instanceof BlockedError);
    return error.message;
  };

  test("a URL without a session file gets no logged-in attempt", async () => {
    cookies.length = 0;
    assert.doesNotMatch(await blocked(await url()), /logged-in/);
    assert.ok(cookies.length >= 3 && cookies.every((cookie) => cookie === undefined));
  });

  test("a blocked logged-in attempt says to re-import and leaves the file unchanged", async () => {
    await writeSession(file, { cookies: [token("stale")], origins: [] });
    const before = readFileSync(file, "utf8");
    assert.match(await blocked(await url()), /logged-in browser \(127\.0\.0\.1, chrome\): HTTP 403; .*\/web-session 127\.0\.0\.1 chrome/);
    assert.equal(readFileSync(file, "utf8"), before);
  });

  test("the session is used after every anonymous step, and its refreshed cookies are written back", async () => {
    await writeSession(file, { cookies: [token("good")], origins: [] });
    cookies.length = 0;
    const page = await climb(await url(), {});
    assert.equal(page.step, "logged-in browser (127.0.0.1, chrome)");
    const first = cookies.findIndex((cookie) => cookie !== undefined);
    assert.ok(first >= 3 && cookies.slice(0, first).every((cookie) => cookie === undefined));
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(saved.cookies.map((c: { name: string }) => c.name).sort(), ["fresh", "token"]);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  });
});
