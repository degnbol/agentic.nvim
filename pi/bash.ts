// pi extension loaded by agentic.nvim (`pi --extension`): pi's bash tool with
// the optional `description` parameter of Claude Code's Bash tool, which
// agentic.nvim shows as the title of the call. The command runs as in pi's own bash tool, with the
// `shellPath` and `shellCommandPrefix` settings. A gate blocks a call that
// starts with a long sleep.
import { createBashToolDefinition, type ExtensionAPI, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { GATE_CHANNEL, type GateCheck } from "./permissions/gate.ts";

// Claude Code 2.1.332 blocks a foreground Bash call whose first statement
// sleeps this many seconds or more.
const SLEEP_LIMIT_S = 25;

/**
 * Finds a long sleep at the start of a shell command. The first statement
 * ends at the first `;`, `|`, `&` or newline.
 *
 * Ported from Claude Code 2.1.332. Its Bash check takes the first statement
 * from its parse tree; this split is from its PowerShell check, as no parser
 * is loaded here. So a comment, a redirect or a line continuation after the
 * sleep stops the block.
 * @param command The shell command.
 * @returns A description of the sleep (`standalone sleep N` or `sleep N
 *   followed by: <rest>`) when the first statement is exactly `sleep N`, with
 *   N a plain number of seconds of 25 or more. Otherwise undefined.
 */
export function sleepBlock(command: string): string | undefined {
  const first = command.trim().split(/[;|&\r\n]/)[0]?.trim() ?? "";
  const match = /^sleep\s+(\d+(?:\.\d*)?)\s*$/.exec(first);
  if (!match) return undefined;
  const seconds = Number.parseFloat(match[1]);
  if (seconds < SLEEP_LIMIT_S) return undefined;
  const rest = command.trim().slice(first.length).replace(/^[\s;|&]+/, "");
  return rest ? `sleep ${seconds} followed by: ${rest}` : `standalone sleep ${seconds}`;
}

// Verbatim from the Bash tool's input schema in Claude Code 2.1.332.
const DESCRIPTION = `Clear, concise description of what this command does in active voice. Never use words like "complex" or "risk" in the description - just describe what it does.

Say what the command does in plain words: do not echo the command's text, its flags, or file paths - the user reads this description, often without seeing the command.

For simple commands (git, npm, standard CLI tools), keep it brief (5-10 words):
- ls → "List files in current directory"
- git status → "Show working tree status"
- npm install → "Install package dependencies"

For commands that are harder to parse at a glance (piped commands, obscure flags, etc.), add enough context to clarify what it does:
- find . -name "*.tmp" -exec rm {} \\; → "Find and delete all .tmp files recursively"
- git reset --hard origin/main → "Discard all local changes and match remote main"
- curl -s url | jq '.data[]' → "Fetch JSON from URL and extract data array elements"`;

export default function (pi: ExtensionAPI) {
  // A gate, so that the block comes before a permission prompt for the rest
  // of the command. The reason is Claude Code's message without its Monitor
  // and `run_in_background` advice: pi has neither. The only wait in pi is for
  // agents. Claude Code blocks only when it can run commands in the
  // background; pi cannot, so the gate always applies.
  pi.events.on(GATE_CHANNEL, (data) => {
    const { event, gates } = data as GateCheck;
    if (!isToolCallEventType("bash", event)) return;
    gates.push(async () => {
      const block = sleepBlock(event.input.command);
      if (block === undefined) return undefined;
      return {
        block: true,
        reason:
          `Blocked: ${block}. To wait for a condition, use an until-loop (e.g. \`until <check>; do sleep 2; done\`). ` +
          "To wait for an agent you spawned, end your turn: you will be notified when it finishes. " +
          "Do not chain shorter sleeps to work around this block.",
      };
    });
  });
  const bash = createBashToolDefinition(process.cwd());
  pi.registerTool({
    ...bash,
    parameters: Type.Object({
      ...bash.parameters.properties,
      description: Type.Optional(Type.String({ description: DESCRIPTION })),
    }),
    // Cleared for the type checker only: the spread's `prepareArguments` type
    // returns bash's parameters without `description`. pi's bash defines none.
    prepareArguments: undefined,
    // pi.getSettings() is not available while the extension loads. Its
    // `shellPath` is the raw setting: pi's own bash tool also expands `~` and
    // `file://` in it (`normalizePath`, not exported).
    execute(toolCallId, params, signal, onUpdate, ctx) {
      const settings = pi.getSettings();
      return createBashToolDefinition(ctx.cwd, {
        shellPath: settings.shellPath,
        commandPrefix: settings.shellCommandPrefix,
      }).execute(toolCallId, params, signal, onUpdate, ctx);
    },
  });
}
