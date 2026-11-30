// pi extension loaded by agentic.nvim (`pi --extension`): pi's bash tool with
// a required `description` of the command, which agentic.nvim shows as the
// title of the call. The command runs as in pi's own bash tool, with the
// `shellPath` and `shellCommandPrefix` settings.
import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  const bash = createBashToolDefinition(process.cwd());
  pi.registerTool({
    ...bash,
    parameters: Type.Object({
      ...bash.parameters.properties,
      description: Type.String({
        description:
          "Clear, concise description of what the command does, in active voice and 5-10 words, e.g. 'List files in the current directory'.",
      }),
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
