// The permission target of an extension tool's calls: the extension that
// registers a tool declares what a call does, as effects, and the permission
// decision applies the user's policy to them. Only type imports from pi, so
// an extension can use it without the permission extension.
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

/**
 * The `pi.events` channel of target declarations, emitted with a
 * `TargetQuery` after the gates of each tool call and before its decision.
 */
export const TARGET_CHANNEL = "permission:target";

const AbsolutePath = Type.String({ pattern: "^/" });

/**
 * One effect of a call, as an extension declares it:
 * - `{ kind: "net", mode, host? }`: talks to a host; `get` only fetches.
 *   Without `host`, the host is not known to the declaration.
 * - `{ kind: "read", path }`: reads a file.
 * - `{ kind: "write", mode, paths?, dirs?, store? }`: changes the files
 *   `paths`, or files below the directories `dirs`; with neither, files
 *   that are not known. `store: true` marks the plugin's own stores, and
 *   counts only from an extension under the plugin's `pi/`.
 */
export const DeclaredEffect = Type.Union([
  Type.Object(
    { kind: Type.Literal("net"), mode: Type.Enum(["get", "send"]), host: Type.Optional(Type.String({ minLength: 1 })) },
    { additionalProperties: false },
  ),
  Type.Object({ kind: Type.Literal("read"), path: AbsolutePath }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("write"),
      mode: Type.Enum(["truncate", "append", "modify", "delete", "format"]),
      paths: Type.Optional(Type.Array(AbsolutePath, { minItems: 1 })),
      dirs: Type.Optional(Type.Array(AbsolutePath, { minItems: 1 })),
      store: Type.Optional(Type.Literal(true)),
    },
    { additionalProperties: false },
  ),
]);

/** One effect of a call, as an extension declares it (`DeclaredEffect`). */
export type DeclaredEffect = Static<typeof DeclaredEffect>;

/** A declared effect, with the extension that declares it. */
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
 * tool pi runs under `toolName` (its `sourceInfo.path`, symlinks resolved),
 * and only for a tool that pi does not provide. The counted declarations
 * are all the call does: one that is not a `DeclaredEffect` makes the call
 * unknown. A listener that changes the call's input voids all declarations.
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
 * Declares the effects of the calls of a tool on `permission:target`.
 *
 * @param pi The extension API.
 * @param source The `import.meta.url` of the extension's entry file (pi's
 *               `sourceInfo.path` of its tools).
 * @param toolName The tool's name.
 * @param effects Returns the effects of a call from its input and cwd;
 *                undefined, an empty list, or a throw declares nothing.
 */
export function registerTarget(
  pi: ExtensionAPI,
  source: string,
  toolName: string,
  effects: (input: Readonly<Record<string, unknown>>, cwd: string) => readonly DeclaredEffect[] | undefined,
): void {
  const sourcePath = fileURLToPath(source);
  pi.events.on(TARGET_CHANNEL, (data) => {
    const query = data as TargetQuery;
    if (query.toolName !== toolName) return;
    let declared: readonly DeclaredEffect[] | undefined;
    try {
      declared = effects(query.input, query.cwd);
    } catch {
      return;
    }
    for (const target of declared ?? []) query.targets.push({ source: sourcePath, target });
  });
}
