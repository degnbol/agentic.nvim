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
--- | "switch_mode"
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
--- @field replace_all? boolean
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

--- @class agentic.ConfigOption.Option
--- @field description string
--- @field name string
--- @field value string

--- @alias agentic.ConfigOption.Category
--- | "mode"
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

--- The work state of a subagent: `running` or `requires_action` while it
--- works, `idle` once its work ended (no `stopReason` when the reason is not
--- known), `unknown` when it can no longer be observed. A `_`-prefixed state
--- is a custom one.
--- @class agentic.SubagentWorkState
--- @field state "running"|"requires_action"|"idle"|"unknown"|string
--- @field stopReason? "end_turn"|"cancelled"|"error"|"max_tokens"|vim.NIL
--- @field error? { code: integer, message: string }|vim.NIL

--- A child session of the session it arrives on, announced or changed.
--- Patch semantics: an omitted field keeps its value, `vim.NIL` clears it.
--- @class agentic.SubagentUpdate
--- @field sessionId string The child session
--- @field title? string|vim.NIL
--- @field description? string|vim.NIL
--- @field capabilities? { cancel?: table }|vim.NIL
--- @field state? agentic.SubagentWorkState|vim.NIL

--- One view of a message between two sessions: the sender's on the sender's
--- session, the recipient's on the recipient's.
--- @class agentic.SessionMessage
--- @field messageId string
--- @field senderSessionId? string
--- @field recipientSessionId? string
--- @field content? agentic.Content[]|vim.NIL
--- @field recipientMessageId? string
--- @field senderMessageId? string

--- A compaction of the conversation started or ended.
--- @class agentic.Compaction
--- @field status "in_progress"|"completed"|"failed"|"cancelled"
--- @field summary? string The summary the conversation continues from. Set when `status` is `completed`
--- @field error? string Why a `failed` compaction failed

--- @class agentic.PermissionOption
--- @field optionId string
--- @field name string
--- @field kind "allow_once" | "allow_always" | "reject_once" | "reject_always"

--- Claude Code's auto mode verdict on a tool call.
--- @class agentic.Safeguard
--- @field outcome string `not_flagged`, `flagged`, or an outcome not yet seen
--- @field citedRule? string The rule a flag cites

--- @class agentic.RequestPermission
--- @field options agentic.PermissionOption[]
--- @field sessionId string
--- @field toolCall agentic.ToolCall
--- @field cwd string Absolute directory the tool call starts in: where pi's tools run it
--- @field safeguard? agentic.Safeguard
--- @field public _meta? table
