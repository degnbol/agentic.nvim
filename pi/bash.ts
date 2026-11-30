// pi extension loaded by agentic.nvim (`pi --extension`): pi's bash tool with
// the optional `description` parameter of Claude Code's Bash tool, which
// agentic.nvim shows as the title of the call. The command runs as in pi's own bash tool, with the
// `shellPath` and `shellCommandPrefix` settings.
import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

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
