import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, test } from "node:test";
import { BlockedError, blockReason, climb } from "./ladder.ts";
import type { Login } from "./logins.ts";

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
      // The page of PubMed in December 2026: a hidden cookie message and a proof-of-work script.
      [
        200,
        "text/html",
        '<html><head><title>pubmed.ncbi.nlm.nih.gov</title></head><body><div id="cookie-required" hidden><h1>Cookies must be enabled</h1></div><script>const challengeId = "x"; const bits = 12; const name = `__identity_pow_cookie_check_${suffix}`;</script></body></html>',
        "bot challenge (proof-of-work challenge)",
      ],
      [200, "text/html", article.replace("<article>", "<article><p>PubMed sets the cookie __identity_pow_cookie_check_.</p>"), undefined],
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
  // A site that answers 403 unless the request has the cookie token=good.
  const cookies: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    if (request.url !== "/") return void response.writeHead(404).end();
    cookies.push(request.headers.cookie);
    const good = /(^|; )token=good(;|$)/.test(request.headers.cookie ?? "");
    response.writeHead(good ? 200 : 403, { "content-type": "text/html" });
    response.end(article);
  });
  const listening = new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => server.close());
  const url = async () => {
    await listening;
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  };
  const token = (value: string, domain = "127.0.0.1") => ({ name: "token", value, domain, path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const });
  const reads: string[] = [];
  /** Returns a cookie source that gives `list` and adds its name to `reads` on each read. */
  const source = (name: string, ...list: ReturnType<typeof token>[]) => ({
    name,
    read: async () => {
      reads.push(name);
      return { cookies: list, origins: [] };
    },
  });
  const blocked = async (target: string, login: Login) => {
    const error = await climb(target, { login }).then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(error instanceof BlockedError);
    return error.message;
  };

  test("a URL that no login site covers gets no logged-in attempt", async () => {
    cookies.length = 0;
    reads.length = 0;
    assert.doesNotMatch(await blocked(await url(), { sites: ["example.org"], sources: [source("zen", token("good"))] }), /logged-in/);
    assert.deepEqual(reads, []);
    assert.ok(cookies.length >= 3 && cookies.every((cookie) => cookie === undefined));
  });

  test("blocked logged-in attempts say to log in; a source without cookies of the host gets no request", async () => {
    cookies.length = 0;
    const message = await blocked(await url(), { sites: ["127.0.0.1"], sources: [source("zen", token("stale")), source("chrome", token("good", "other.org"))] });
    assert.match(message, /logged-in browser \(127\.0\.0\.1, zen\): HTTP 403; log in to 127\.0\.0\.1 in zen/);
    assert.match(message, /logged-in browser \(127\.0\.0\.1, chrome\): no cookies; log in to 127\.0\.0\.1 in chrome/);
    assert.ok(!cookies.some((cookie) => cookie?.includes("good")));
  });

  test("a limit on the steps stops the ladder there, without logged-in attempts", async () => {
    cookies.length = 0;
    reads.length = 0;
    const target = await url();
    const error = await climb(target, { steps: 1, login: { sites: ["127.0.0.1"], sources: [source("zen", token("good"))] } }).catch((e: unknown) => e);
    assert.ok(error instanceof BlockedError);
    assert.equal(error.message, `The ladder steps up to plain fetch were blocked for ${target} (plain fetch: HTTP 403).`);
    assert.equal(cookies.length, 1);
    assert.deepEqual(reads, []);
  });

  test("the cookies are used after every anonymous step, source by source", async () => {
    cookies.length = 0;
    reads.length = 0;
    const page = await climb(await url(), { login: { sites: ["127.0.0.1"], sources: [source("zen", token("stale")), source("chrome", token("good"))] } });
    assert.equal(page.step, "logged-in browser (127.0.0.1, chrome)");
    assert.deepEqual(reads, ["zen", "chrome"]);
    const first = cookies.findIndex((cookie) => cookie !== undefined);
    assert.ok(first >= 3 && cookies.slice(0, first).every((cookie) => cookie === undefined));
  });
});
