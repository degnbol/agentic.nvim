// HTTP requests to APIs, with a time limit: JSON and raw bodies.
import { withTimeout } from "../../lib/signals.ts";
import { REQUEST_MS } from "./ladder.ts";

/** An HTTP error status. */
export class HttpError extends Error {
  /** Whether the status is a rate limit (see `isRateLimit`). */
  readonly rateLimited: boolean;

  constructor(rateLimited: boolean, message: string) {
    super(message);
    this.rateLimited = rateLimited;
  }
}

/**
 * Returns whether a response is a rate limit: HTTP 403 or 429 with a
 * `retry-after` header or a remaining count of 0 (`x-ratelimit-remaining`,
 * as GitHub sends it, or `ratelimit-remaining`, as GitLab sends it).
 */
function isRateLimit(response: Response): boolean {
  if (response.status !== 403 && response.status !== 429) return false;
  const { headers } = response;
  return headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0" || headers.get("ratelimit-remaining") === "0";
}

/**
 * Sends a request.
 *
 * @param url The URL.
 * @param init The request: method, headers, body and abort signal. The
 *             signal also aborts after REQUEST_MS.
 *
 * @returns The response, or undefined on HTTP 404.
 *
 * @throws {HttpError} Any other HTTP error status.
 */
export async function request(url: string, init: RequestInit = {}): Promise<Response | undefined> {
  const response = await fetch(url, { ...init, signal: withTimeout(init.signal ?? undefined, REQUEST_MS) });
  if (response.status === 404) return undefined;
  if (response.ok) return response;
  const rateLimited = isRateLimit(response);
  throw new HttpError(rateLimited, `${new URL(url).hostname}: HTTP ${response.status}${rateLimited ? " (rate limit)" : ""}`);
}

/**
 * Returns the JSON response of a URL: a GET, or a POST of `body` as JSON.
 *
 * @param url The URL.
 * @param options The abort signal, request headers and request body.
 * @param options.signal Aborts the request.
 * @param options.headers Headers to send, besides `accept` and `content-type`.
 * @param options.body The JSON value to POST. Undefined sends a GET.
 *
 * @returns The JSON, or undefined on HTTP 404.
 *
 * @throws {HttpError} Any other HTTP error status.
 */
export async function fetchJson(url: string, options: { signal?: AbortSignal; headers?: Record<string, string>; body?: unknown } = {}): Promise<unknown | undefined> {
  const { signal, body } = options;
  const post = body === undefined ? {} : { method: "POST", body: JSON.stringify(body) };
  const headers = { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...options.headers };
  const response = await request(url, { signal, headers, ...post });
  return response?.json();
}

/**
 * Returns the body of a URL as bytes, with its Content-Type.
 *
 * @param url The URL.
 * @param options The abort signal and request headers.
 * @param options.signal Aborts the request.
 * @param options.headers Headers to send.
 *
 * @returns The body and the Content-Type header (empty when there is none),
 *          or undefined on HTTP 404.
 *
 * @throws {HttpError} Any other HTTP error status.
 */
export async function fetchBytes(url: string, options: { signal?: AbortSignal; headers?: Record<string, string> }): Promise<{ body: Uint8Array; contentType: string } | undefined> {
  const response = await request(url, options);
  if (!response) return undefined;
  return { body: new Uint8Array(await response.arrayBuffer()), contentType: response.headers.get("content-type") ?? "" };
}
