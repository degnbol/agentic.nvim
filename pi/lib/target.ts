// The permission target of an extension tool's calls: the extension that
// registers a tool declares what a call acts on, and the permission decision
// applies the user's policy to it. Only type imports from pi, so an extension
// can use it without the permission extension.
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * The `pi.events` channel of target declarations, emitted with a
 * `TargetQuery` after the gates of each tool call and before its decision.
 */
export const TARGET_CHANNEL = "permission:target";

/** The target of a call that reads public data over GET and writes only its tool's files. */
export type FetchTarget = { kind: "fetch"; paths: [] };

/** The one `FetchTarget`. */
export const FETCH_TARGET: Readonly<FetchTarget> = Object.freeze({ kind: "fetch", paths: Object.freeze([]) as [] });

/** A declared target, with the extension that declares it. */
export type Declaration = {
  /** The absolute path of the declaring extension's entry file. */
  source: string;
  target: unknown;
};

/**
 * The payload of a `permission:target` event. A listener pushes a
 * `Declaration` to `targets` synchronously: the emitter copies `targets`
 * when `emit` returns, as pi's event bus does not await listeners. A
 * declaration counts only when its `source` is the file that registered the
 * tool pi runs under `toolName` (its `sourceInfo.path`, symlinks resolved).
 * The counted targets apply only to a tool that pi does not provide, and only
 * when each is a `FetchTarget`. A listener that changes the call's input
 * voids all declarations.
 */
export type TargetQuery = {
  toolName: string;
  /** A deep-frozen copy of the call's input. */
  input: Readonly<Record<string, unknown>>;
  /** The absolute directory that the call runs in. */
  cwd: string;
  /** The declarations. */
  targets: Declaration[];
};

/**
 * Declares the target of the calls of a tool on `permission:target`.
 *
 * @param pi The extension API.
 * @param source The `import.meta.url` of the extension's entry file (pi's
 *               `sourceInfo.path` of its tools).
 * @param toolName The tool's name.
 * @param target Returns the target of a call from its input and cwd;
 *               undefined, or a throw, declares nothing.
 */
export function registerTarget(
  pi: ExtensionAPI,
  source: string,
  toolName: string,
  target: (input: Readonly<Record<string, unknown>>, cwd: string) => Readonly<FetchTarget> | undefined,
): void {
  const sourcePath = fileURLToPath(source);
  pi.events.on(TARGET_CHANNEL, (data) => {
    const query = data as TargetQuery;
    if (query.toolName !== toolName) return;
    let declared: Readonly<FetchTarget> | undefined;
    try {
      declared = target(query.input, query.cwd);
    } catch {
      return;
    }
    if (declared) query.targets.push({ source: sourcePath, target: declared });
  });
}
