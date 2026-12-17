-- LuaCATS types shared across the plugin; annotation only, never required.

--[[
CRITICAL: Type annotations in this file are essential for Lua Language Server support.
DO NOT REMOVE them. Only update them if the underlying types change.
--]]

--- @class agentic.AgentInfo
--- @field name string
--- @field title? string
--- @field version string

--- Which credential resolved, as the agent reports it. `kind` follows the
--- agent's own credential precedence, which need not match how the user
--- logged in — claude-agent-acp ranks an `apiKeyHelper` above a subscription.
--- `detail` and `vendor` populate only for the non-subscription kinds.
--- @class agentic.AuthStatus
--- @field kind "account"|"api_key"|"gateway"|"external"|"none"
--- @field label string UI-ready name, e.g. "Claude Team", "Anthropic API key"
--- @field detail? string Second line, e.g. key source or gateway host
--- @field account? agentic.AuthAccount
--- @field vendor? table<string, table> Namespaced extras, e.g. `claudeCode`

--- @class agentic.AuthAccount
--- @field email? string
--- @field organization? string
--- @field plan? string

--- @alias agentic.StopReason
--- | "end_turn"
--- | "max_tokens"
--- | "cancelled"

--- A tool kind of `ToolKind.PROTOCOL_KINDS`, or one minted on top of it.
--- @alias agentic.ToolKind
--- | "read"
--- | "edit"
--- | "delete"
--- | "move"
--- | "search"
--- | "execute"
--- | "think"
--- | "fetch"
--- | "other"
--- | "create"
--- | "write"
--- | string

--- @alias agentic.ToolCallStatus
--- | "pending"
--- | "in_progress"
--- | "completed"
--- | "failed"

--- @alias agentic.PlanEntryStatus
--- | "pending"
--- | "in_progress"
--- | "completed"

--- @alias agentic.PlanEntryPriority
--- | "high"
--- | "medium"
--- | "low"

--- @class agentic.RawInput
--- @field file_path? string
--- @field new_string? string
--- @field old_string? string
--- @field description? string
--- @field command? string
--- @field pattern? string Search pattern from Grep/search tools
--- @field url? string Usually from the fetch tool
--- @field prompt? string Usually accompanying the fetch tool, not the web_search
--- @field query? string Usually from the web_search tool
--- @field timeout? number

--- @class agentic.ToolCall
--- @field toolCallId string
--- @field kind? agentic.ToolKind
--- @field rawInput? agentic.RawInput

--- @class agentic.PlanEntry
--- @field content string
--- @field priority agentic.PlanEntryPriority
--- @field status agentic.PlanEntryStatus

--- @class agentic.AvailableCommand
--- @field name string
--- @field description string
--- @field input? table<string, any>
--- @field immediate? boolean The agent runs the command at once, also during a turn, and the command starts no turn
--- @field path? string Absolute path of the file that defines the command (a skill's SKILL.md)

--- @class agentic.ConfigOption.Option
--- @field description string
--- @field name string
--- @field value string

--- @alias agentic.ConfigOption.Category
--- | "model"
--- | "thought_level"

--- @class agentic.ConfigOption
--- @field id string
--- @field category agentic.ConfigOption.Category
--- @field currentValue string
--- @field description string
--- @field name string
--- @field options agentic.ConfigOption.Option[]

--- @class agentic.SessionCreationResponse
--- @field sessionId string
--- @field configOptions? agentic.ConfigOption[]

--- A session's context use and cost.
--- @class agentic.Usage
--- @field used number Tokens currently in context
--- @field size number Total context window size in tokens
--- @field cost? { amount: number, currency: string } Cumulative session cost

--- A compaction of the conversation started or ended.
--- @class agentic.Compaction
--- @field status "in_progress"|"completed"|"failed"|"cancelled"
--- @field summary? string The summary the conversation continues from. Set when `status` is `completed`
--- @field error? string Why a `failed` compaction failed
--- @field reason? "manual"|"threshold"|"overflow" What started the compaction. Set at its end

--- @class agentic.PermissionOption
--- @field optionId string
--- @field name string
--- @field kind "allow_once" | "allow_always" | "reject_once" | "reject_always"

--- One reason behind the permission decision of a tool call, as the
--- permission extension (`pi/permissions/cause.ts`) gives it.
--- @class agentic.PermissionCause
--- @field code string `policy`, `deny`, `prompt-allow`, …
--- @field text? string Text for the agent; nil in a chat saved before the extension wrote it
--- @field subject? string The command part or target it judged
--- @field detail? string Why, where `code` alone does not say
--- @field range? integer[] `{ start, end }` in UTF-8 bytes of the command, end exclusive

--- A simple command that a shell call runs.
--- @class agentic.ShellLeaf
--- @field name string
--- @field argv string[] The words after the name
--- @field argvDynamic boolean[] Per word of `argv`: its value is not known before the command runs

--- One effect of a shell call: a read, a write, a network access, code it runs, or a change of the system.
--- @class agentic.FileEffect
--- @field kind "read"|"write"|"net"|"run"|"sys"
--- @field mode? "truncate"|"append"|"modify"|"delete"|"format"|"get"|"send" Of a write or net effect
--- @field path? string A file: absolute when the command's directory is known, else as written
--- @field dir? string A directory whose files below it are not known
--- @field url? string The URL of a net effect
--- @field host? string The host of a net effect

--- What the permission decision of a shell call found in it.
--- @class agentic.ShellFacts
--- @field read_only boolean The command data know every command, nothing is refused, and every effect is a read
--- @field leaves agentic.ShellLeaf[]
--- @field effects agentic.FileEffect[]

--- The final permission outcome of a tool call.
--- @class agentic.PermissionDecision
--- @field tool_call_id string
--- @field allow boolean
--- @field causes agentic.PermissionCause[]
--- @field shell? agentic.ShellFacts Set for a shell call

--- @class agentic.RequestPermission
--- @field options agentic.PermissionOption[]
--- @field sessionId string
--- @field toolCall agentic.ToolCall
--- @field cwd string Absolute directory the tool call starts in: where pi's tools run it
--- @field causes agentic.PermissionCause[] Why no rule decided the call
--- @field public _meta? table
