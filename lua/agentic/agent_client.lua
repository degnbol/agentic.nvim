--- The client of one provider: its processes, sessions and prompts. Methods
--- without a default raise until a subclass overrides them.
--- @class agentic.AgentClient
--- @field subscribers table<string, agentic.AgentClient.ClientHandlers> Handlers per root session id
--- @field provider_name agentic.UserConfig.ProviderName Config key of the provider this client runs
--- @field provider_config agentic.UserConfig.Pi
--- @field agent_info? agentic.AgentInfo
--- @field auth_status? agentic.AuthStatus Identity the agent process authenticates with; nil while none is reported, which is distinct from a reported `kind = "none"`
--- @field usage_limit agentic.UsageLimit The provider account's usage limit
local AgentClient = {}
AgentClient.__index = AgentClient

--- The state of a session's foreground work, as a client reports it to a
--- subscriber.
--- @class agentic.AgentClient.TurnState
--- @field state "running"|"requires_action"|"idle"
--- @field stop_reason? agentic.StopReason|"error" With `idle` at a turn's end; nil on a resume snapshot
--- @field usage? table
--- @field error? agentic.AgentClient.Error With `idle` when the work failed
--- @field more? boolean With `idle`: other prompts are still waiting, and the next turn starts at once
--- @field compaction? boolean With `running`: the work is a manual compaction

--- @class agentic.AgentClient.Error
--- @field code number
--- @field message string

--- A new subclass of `AgentClient`. It inherits every method it does not
--- override, `new` included.
--- @return table child_class
function AgentClient.extend()
    local Child = setmetatable({}, { __index = AgentClient })
    Child.__index = Child
    return Child
end

--- @param name string
local function not_implemented(name)
    error("AgentClient:" .. name .. " is not implemented by this client")
end

--- @param _config agentic.UserConfig.Pi
--- @param _on_ready fun(client: agentic.AgentClient)
--- @return agentic.AgentClient
function AgentClient:new(_config, _on_ready)
    not_implemented("new")
    return self
end

--- Run `on_ready` on a later event-loop iteration. The client has no
--- readiness state.
--- @param _on_ready fun(client: agentic.AgentClient)
function AgentClient:when_ready(_on_ready)
    not_implemented("when_ready")
end

--- Stop the provider processes.
function AgentClient:stop()
    not_implemented("stop")
end

--- How a new session starts. Unset fields take the provider's defaults.
--- @class agentic.AgentClient.CreateOpts
--- @field model? string The model, as the `model` config option's value
--- @field thinking? string The thinking level, as the `thought_level` config option's value
--- @field parent_session_id? string The session id of the parent agent
--- @field name? string The session's name

--- Start a session in `cwd` and subscribe `handlers` to it.
--- @param _cwd string Working directory of the session
--- @param _handlers agentic.AgentClient.ClientHandlers
--- @param _callback fun(result: agentic.SessionCreationResponse|nil, err: agentic.AgentClient.Error|nil)
--- @param _opts agentic.AgentClient.CreateOpts|nil
function AgentClient:create_session(_cwd, _handlers, _callback, _opts)
    not_implemented("create_session")
end

--- Resume the provider's session `session_id` with `handlers` subscribed to
--- it. A failure unsubscribes them.
--- @param _session_id string
--- @param _cwd string
--- @param _mcp_servers table[]|nil
--- @param _handlers agentic.AgentClient.ClientHandlers
--- @param _callback fun(result: table|nil, err: agentic.AgentClient.Error|nil)
function AgentClient:load_session(
    _session_id,
    _cwd,
    _mcp_servers,
    _handlers,
    _callback
)
    not_implemented("load_session")
end

--- When a prompt sent while the agent runs reaches it.
--- - `steer`: after the current assistant turn's tool calls
--- - `followUp`: after the run ends
--- @alias agentic.AgentClient.Delivery "steer"|"followUp"

--- Send `prompt` to the session `session_id`. The subscriber's
--- `on_prompt_taken` and `on_turn_state` report what becomes of it.
--- @param _session_id string A root session
--- @param _prompt agentic.Content[]
--- @param _delivery agentic.AgentClient.Delivery Ignored while the agent is idle
--- @param _callback fun(result: table|nil, err: agentic.AgentClient.Error|nil) Gets the answer, or an error when the prompt is never taken in (`REQUEST_CANCELLED` when a stop ended it before)
function AgentClient:send_prompt(_session_id, _prompt, _delivery, _callback)
    not_implemented("send_prompt")
end

--- Deliver a note from another agent to the session. The note starts a run
--- when the agent is idle, and waits for the run to end when it is busy.
--- @param _session_id string
--- @param _note agentic.pi.PiAgents.Note
--- @param _callback fun(err: agentic.AgentClient.Error|nil) Runs when the agent has taken the note, or with the error
function AgentClient:send_note(_session_id, _note, _callback)
    not_implemented("send_note")
end

--- Run `text`, an immediate command (`agentic.AvailableCommand.immediate`).
--- The subscriber's `on_prompt_taken` and `on_turn_state` do not report it.
--- @param _session_id string
--- @param _text string The command line, e.g. `/grant src`
--- @param _callback fun(err: agentic.AgentClient.Error|nil) Runs when the command has ended, or with the error
function AgentClient:send_command(_session_id, _text, _callback)
    not_implemented("send_command")
end

--- Open or close the session's view `id`. While the view is open, its
--- changes reach the subscriber's `on_view`. When it closes, `on_view` gets
--- one last call with nil `deltas`.
--- @param _session_id string
--- @param _action "open"|"close"
--- @param _id string The view id, e.g. `tool:bash`
--- @param _callback fun(err: agentic.AgentClient.Error|nil) Runs when the agent has accepted the command, or with the error
function AgentClient:send_view(_session_id, _action, _id, _callback)
    not_implemented("send_view")
end

--- Set a config option value of a session.
--- @param _session_id string
--- @param _config_id string
--- @param _config_value string
--- @param _callback fun(result: table|nil, err: agentic.AgentClient.Error|nil)
function AgentClient:set_config_option(
    _session_id,
    _config_id,
    _config_value,
    _callback
)
    not_implemented("set_config_option")
end

--- Compact the session's conversation: a summary takes the place of its
--- older part. The subscriber's `on_compaction` gets the start and the
--- end. Stops a running turn first. The compaction is a turn of its own:
--- `on_turn_state` gets `running` with `compaction` when it is sent, and
--- `idle` with its stop reason when it ends.
--- @param _session_id string A root session
--- @param _instructions string|nil What the summary must focus on
function AgentClient:compact(_session_id, _instructions)
    not_implemented("compact")
end

--- Stop the session's current work.
--- @param _session_id string
function AgentClient:stop_generation(_session_id)
    not_implemented("stop_generation")
end

--- Unsubscribe the session and stop its work. Updates the stop provokes are
--- not delivered.
--- @param _session_id string
function AgentClient:cancel_session(_session_id)
    not_implemented("cancel_session")
end

--- End a session: unsubscribe it and stop its work.
--- @param _session_id string
--- @param _on_closed fun() Runs once the provider has finished with the session
function AgentClient:close_session(_session_id, _on_closed)
    not_implemented("close_session")
end

--- Stop routing this session's updates, and drop the state kept for it.
--- @param _session_id string
function AgentClient:unsubscribe(_session_id)
    not_implemented("unsubscribe")
end

--- Directories a skill loaded in this session may live under, in precedence
--- order (see `SkillPath.roots`). The default knows none.
--- @param _session_id string|nil
--- @return string[] roots
function AgentClient:session_roots(_session_id)
    return {}
end

--- Handlers for a specific session, one per event. Each session subscribes
--- with its own handlers. A client skips an optional handler that is absent.
--- @class agentic.AgentClient.ClientHandlers
--- @field on_message_chunk fun(chunk: agentic.MessageChunk): nil A part of the agent's answer
--- @field on_thought_chunk fun(chunk: agentic.MessageChunk): nil A part of the agent's thinking
--- @field on_commands? fun(commands: agentic.AvailableCommand[]): nil The commands the session offers
--- @field on_config_options? fun(options: agentic.ConfigOption[]): nil The session's config options changed
--- @field on_usage? fun(usage: agentic.Usage): nil The session's context use and cost
--- @field on_compaction? fun(compaction: agentic.Compaction): nil A compaction started or ended
--- @field on_plan? fun(entries: agentic.PlanEntry[]): nil The agent's todo list changed
--- @field on_request_permission fun(request: agentic.RequestPermission, callback: fun(option_id: string|nil)): nil
--- @field on_permission_decided? fun(decision: agentic.PermissionDecision): nil A tool call's permission was decided, with or without a prompt
--- @field on_tool_call fun(tool_call: agentic.ui.MessageWriter.ToolCallBlock): nil
--- @field on_tool_call_update fun(tool_call: agentic.ui.MessageWriter.ToolCallBase): nil
--- @field on_disconnect? fun(): nil The provider process died or failed
--- @field on_usage_lifted? fun(): nil The provider account's usage limit lifted
--- @field on_turn_state? fun(state: agentic.AgentClient.TurnState): nil The root session's foreground work changed state
--- @field on_prompt_taken? fun(): nil The agent took in the oldest prompt sent to the root session and not yet taken
--- @field on_agent_note? fun(note: agentic.pi.PiAgents.Note): nil The agent took in a note from another agent
--- @field on_agent_request? fun(op: agentic.pi.PiAgents.Op, respond: fun(reply: table|nil, err: string|nil)): nil The agent asks to spawn, message or stop an agent; `respond` answers it once, with `{ id? }` or the error
--- @field on_system_message? fun(message: agentic.SystemMessage): nil The model got its system prompt, a change to it, or a change of tools
--- @field on_view? fun(id: string, deltas: agentic.pi.PiViews.Delta[]|nil): nil An open view changed; nil `deltas` when it closed
--- @field on_session_name? fun(name: string|nil): nil The session's name changed; nil when it was cleared

--- A system message the model got: its system prompt, a change to it, or a
--- change of its tools.
--- @class agentic.SystemMessage
--- @field text string The prompt, or the change, as the model gets it, with each copy of a file replaced by the file's path. Empty when only tools change
--- @field update boolean A change to the prompt, not the session's first prompt
--- @field preset? string Name of a preset prompt the provider puts before `text`, which the client cannot read. Set on the session's first prompt
--- @field tools_added string[] Names of the tools the model got
--- @field tools_removed string[] Names of the tools taken from the model

--- Error codes: JSON-RPC's, and the client's own
AgentClient.ERROR_CODES = {
    -- JSON-RPC codes
    METHOD_NOT_FOUND = -32601,
    INVALID_PARAMS = -32602,
    INTERNAL_ERROR = -32603,
    REQUEST_CANCELLED = -32800,
    -- Client-side only, never sent: outside the JSON-RPC reserved range
    TRANSPORT_ERROR = -1,
    PROTOCOL_ERROR = -2,
}

--- The provider's name for the session. Adapters for providers that name
--- sessions override this.
--- @param _session_id string
--- @return string|nil name Nil when the provider has none for the session
function AgentClient:name(_session_id)
    return nil
end

--- Name the session. The name reaches the subscriber by `on_session_name`.
--- @param _session_id string
--- @param _name string
--- @param _callback fun(err: agentic.AgentClient.Error|nil)
function AgentClient:set_session_name(_session_id, _name, _callback)
    not_implemented("set_session_name")
end

--- @alias agentic.HookRecordGroup
--- | "context" context a hook delivered to the model
--- | "passed" ran to completion with nothing to report; the body is empty
--- | "stray" stdout the model did not see
--- | "message" text the hook addressed to the user, which the model did not receive
--- | "failure" timed out, exited non-zero with an error, or its output was rejected
--- | "verbatim" the provider's own record of it did not parse; the body is that record

--- Where a record the provider wrote outside the event feed belongs: right
--- after what it happened with. None set: nowhere in particular.
--- @class agentic.Anchor
--- @field tool_call_id? string After this tool call; may name a call the client never saw
--- @field after_prompt? boolean After the last prompt
--- @field after_compaction? boolean After the last compaction

--- Hook activity a provider recorded outside the event feed.
--- @class agentic.HookRecord : agentic.Anchor
--- @field group agentic.HookRecordGroup
--- @field body string[]
--- @field hook_name? string The hook's configured name, e.g. `PreToolUse:Bash`
--- @field command? string The hook's invocation, when the record is of one run
--- @field duration_ms? number How long that run took
--- @field outcome? agentic.HookOutcome What the hook did, when it did more than report

--- @alias agentic.HookOutcome
--- | "blocked" the hook returned a blocking error; the model received its reason
--- | "stopped" the hook ended the turn
--- | "allowed" the hook approved the tool call
--- | "denied" the hook refused the tool call
--- | "asked" the hook sent the tool call to a permission prompt
--- | "deferred" the hook deferred the tool call to the host

--- A file the provider added to the model's context without a tool call.
--- @class agentic.LoadedFile : agentic.Anchor
--- @field path string Absolute

--- Skills the provider made available to the model during the session.
--- @class agentic.DiscoveredSkills : agentic.Anchor
--- @field title string The row announcing the skills
--- @field body string[] One row per skill

--- `tool_call` carries fields of a tool call that the event feed left out.
---
--- Stored in the chat history as drained, so renaming a field needs a
--- migration in `ChatHistory.from_data`.
--- @alias agentic.SideRecord
--- | { kind: "hook", hook: agentic.HookRecord }
--- | { kind: "loaded_file", loaded_file: agentic.LoadedFile }
--- | { kind: "discovered_skills", discovered_skills: agentic.DiscoveredSkills }
--- | { kind: "tool_call", tool_call: agentic.ui.MessageWriter.ToolCallBase }

--- Records the provider wrote outside the event feed for the session since
--- the last call. Adapters for providers that keep such records override
--- this.
--- @param _session_id string
--- @return agentic.SideRecord[]
function AgentClient:drain_side_records(_session_id)
    return {}
end

--- The name of a preset system prompt that the provider of `model_id` puts
--- before the agent's own, which the client cannot read. Clients whose
--- providers add one override this.
--- @param _model_id string|nil
--- @return string|nil
function AgentClient:system_prompt_preset(_model_id)
    return nil
end

--- The shell the provider's execute tool runs commands in, when the client
--- can prove it. Reaches only blocks built by the base `__build_tool_call_message`.
--- @return "bash"|"zsh"|nil
function AgentClient:exec_shell()
    return nil
end

--- One usage-limit window the provider reported.
--- @class agentic.BudgetWindow
--- @field label string Short name of the window, e.g. "5h", "7d"
--- @field utilization number Fraction 0-1 of the window used
--- @field resets_at number Epoch seconds when the window refills
--- @field window_s number Length of the window in seconds
--- @field state "ok"|"warning"|"exhausted"

--- The usage-limit windows a usage update reports, shortest window first.
--- @param _update agentic.Usage
--- @return agentic.BudgetWindow[]|nil windows Nil when the update reports none
function AgentClient:budget_windows(_update)
    return nil
end

--- Whether to send "continue" once a usage limit resets.
--- @return boolean
function AgentClient:auto_continue_on_usage_limit()
    return false
end

--- The plan file a permission request asks approval for.
--- @param _request agentic.RequestPermission
--- @return string|nil path Absolute path; nil when the request names none
function AgentClient:plan_file(_request)
    return nil
end

return AgentClient
