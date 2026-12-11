// A request and acknowledgement over a Unix socket: the client writes one
// JSON line, the server answers one JSON line, `{}` or `{"error": text}`,
// and closes. A connection that ends without a line is a probe.
import { rmSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { createInterface } from "node:readline";

/** How long a server keeps a connection that sends no line. */
const IDLE_MS = 1000;

/** The error a server replied with, as opposed to a failed connection. */
export class ReplyError extends Error {}

/**
 * Listens on the Unix socket `path`. A file left at `path` is removed first.
 * A connection that sends no line within a second is dropped, so a stalled
 * client cannot hold up `close`.
 *
 * @param path The socket path.
 * @param onMessage Takes each message, the parsed JSON line. When it throws,
 *                  the sender gets its error text.
 * @returns The listening server.
 * @throws {Error} The socket cannot be bound.
 */
export async function serve(path: string, onMessage: (message: unknown) => void): Promise<Server> {
  rmSync(path, { force: true });
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.setTimeout(IDLE_MS, () => socket.destroy());
    const lines = createInterface({ input: socket });
    lines.once("line", (line) => {
      lines.close();
      let reply: object = {};
      try {
        onMessage(JSON.parse(line));
      } catch (error) {
        reply = { error: error instanceof Error ? error.message : String(error) };
      }
      socket.end(`${JSON.stringify(reply)}\n`);
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(path, () => {
      server.off("error", fail);
      done();
    });
  });
  return server;
}

/**
 * Sends `message` to the server at `path` and waits for its acknowledgement.
 *
 * @param path The socket path.
 * @param message The message; JSON-serialisable.
 * @param timeoutMs How long to wait for the acknowledgement.
 * @throws {ReplyError} The server replies with an error.
 * @throws {Error} The connection is refused, the time runs out, or the
 *         connection closes without a reply.
 */
export function send(path: string, message: unknown, timeoutMs: number): Promise<void> {
  return new Promise((done, fail) => {
    const socket = connect(path);
    let buffer = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) fail(error);
      else done();
    };
    const timer = setTimeout(() => finish(new Error(`No answer from ${path} in ${timeoutMs} ms`)), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(message)}\n`));
    socket.on("error", (error) => finish(error));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      try {
        const reply = JSON.parse(buffer.slice(0, end)) as { error?: string };
        finish(reply.error === undefined ? undefined : new ReplyError(reply.error));
      } catch (error) {
        finish(error as Error);
      }
    });
    socket.on("close", () => finish(new Error(`${path} closed without an answer`)));
  });
}

/**
 * Whether a server listens at `path`. Sends nothing.
 *
 * @param path The socket path.
 * @returns False when the connection is refused or the socket is missing.
 */
export function probe(path: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(path);
    socket.on("connect", () => {
      socket.end();
      done(true);
    });
    socket.on("error", () => done(false));
  });
}
