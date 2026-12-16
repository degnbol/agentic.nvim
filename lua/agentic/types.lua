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
--- @field code string `read-only`, `deny`, `prompt-allow`, …
--- @field text? string Text for the agent; nil in a chat saved before the extension wrote it
--- @field subject? string The command part, path or tool kind it judged
--- @field detail? string Why, where `code` alone does not say
--- @field range? integer[] `{ start, end }` in UTF-8 bytes of the command, end exclusive

--- A simple command that a shell call runs.
--- @class agentic.ShellLeaf
--- @field name string
--- @field argv string[] The words after the name
--- @field argvDynamic boolean[] Per word of `argv`: its value is not known before the command runs

--- A file a shell call writes or deletes.
--- @class agentic.FileEffect
--- @field kind "write"
--- @field mode "truncate"|"append"|"modify"|"delete"
--- @field path? string Absolute when the command's directory is known, else as written; absent when not known before the command runs

--- What the permission decision of a shell call found in it.
--- @class agentic.ShellFacts
--- @field read_only boolean Every command passes a read_only rule, nothing is refused, and it writes no file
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
