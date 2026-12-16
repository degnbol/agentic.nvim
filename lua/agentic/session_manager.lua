-- The session manager class glues together the Chat widget, the agent instance, and the message writer.
-- It is responsible for managing the session state, routing messages between components, and handling user interactions.
-- When the user creates a new session, the SessionManager should be responsible for cleaning the existing session (if any) and initializing a new one.

local AgentClient = require("agentic.agent_client")
local Attachments = require("agentic.attachments")
local AttachmentRows = require("agentic.ui.attachment_rows")
local Payloads = require("agentic.payloads")
local ToolKind = require("agentic.utils.tool_kind")
local AgentConfigOptions = require("agentic.agent_config_options")
local AgentView = require("agentic.ui.agent_view")
local Bootstrap = require("agentic.bootstrap")
local BufHelpers = require("agentic.utils.buf_helpers")
local Budget = require("agentic.budget")
local CanonicalToolCall = require("agentic.canonical_tool_call")
local CodeSelection = require("agentic.ui.code_selection")
local Config = require("agentic.config")
local DiagnosticsList = require("agentic.ui.diagnostics_list")
local DiffJump = require("agentic.ui.diff_jump")
local FileSystem = require("agentic.utils.file_system")
local FileTail = require("agentic.utils.file_tail")
local Glyphs = require("agentic.glyphs")
local InfoPanel = require("agentic.ui.info_panel")
local Logger = require("agentic.utils.logger")
local MessageWriter = require("agentic.ui.message_writer")
local PermissionOptions = require("agentic.permission_options")
local PiAgents = require("agentic.pi.pi_agents")
local PiTranscript = require("agentic.pi.pi_transcript")
local ViewBuffer = require("agentic.ui.view_buffer")
local PromptBlocks = require("agentic.utils.prompt_blocks")
local Recovery = require("agentic.session_recovery")
local RunClocks = require("agentic.ui.run_clocks")
local SessionRegistry = require("agentic.session_registry")
local SessionResume = require("agentic.session_resume")
local SlashCommands = require("agentic.slash_commands")
local States = require("agentic.states")
local SessionId = require("agentic.utils.session_id")
local Trash = require("agentic.utils.trash")
local Worktree = require("agentic.utils.worktree")

--- @class agentic._SessionManagerPrivate
local P = {}

local FORK_NOTICE = MessageWriter.FORK_NOTICE

--- Tool call kinds that mutate files on disk.
--- When these complete, buffers must be reloaded via checktime.
local FILE_MUTATING_KINDS = {
    edit = true,
    create = true,
    write = true,
    delete = true,
    move = true,
}

--- Safely invoke a user-configured hook
--- @param hook_name "on_prompt_submit" | "on_response_complete" | "on_permission_request"
--- @param data table
function P.invoke_hook(hook_name, data)
    local hook = Config.hooks and Config.hooks[hook_name]

    if hook and type(hook) == "function" then
        vim.schedule(function()
            local ok, err = pcall(hook, data)
            if not ok then
                Logger.notify(
                    string.format("Hook '%s' error: %s", hook_name, err),
                    vim.log.levels.ERROR
                )
            end
        end)
    end
end

--- What a fork starts from, every value taken when the fork is asked for:
--- the source can be destroyed or move to another session before the fork
--- starts.
--- @class agentic.SessionManager.ForkStart
--- @field source_id string pi session id of the source
--- @field entry_id string The source's user entry the fork leaves out
--- @field source_name? string The source session's name, nil when it has none

--- How to create a session.
--- @class agentic.SessionManager.Opts
--- @field cwd? string Working directory; else the editor's
--- @field model? string Model of the first session, `<provider>/<id>`
--- @field thinking? string Thinking level of the first session
--- @field parent_id? integer `SessionManager.id` of the session whose agent spawned this one
--- @field parent_session_id? string The parent's pi session id, which the agent's pi gets
--- @field session_id? string The pi session the chat opens with, by load or fork; names its buffers. Else the chat's first session gets a new id
--- @field on_ready? fun(err: string|nil) Called once: when the first session is created, or with why it was not

--- A move of the session to another directory, which the agent asked for
--- with the worktree tool: it waits for the agent's run to end.
--- @class agentic.SessionManager.Move
--- @field cwd string The directory the session moves to
--- @field branch string The branch checked out there
--- @field remove_branch? string The branch whose worktree to remove from `cwd` once the session has left it
--- @field resend { prompt: agentic.Content[], sent: agentic.SessionManager.SentPrompt }[] Prompts that the move took out of the agent's queue, to send again after it, oldest first

--- @class agentic.SessionManager
--- @field id integer Monotonic identity, unique for the editor's lifetime. Names the session's buffers
--- @field parent_id? integer `SessionManager.id` of the session whose agent spawned this one. Set from creation until `/new`, `/clear` or a load in this session
--- @field _agent_opts? agentic.AgentClient.CreateOpts What a child agent was spawned with. Read only while `parent_id` is set
--- @field _on_ready? fun(err: string|nil) `Opts.on_ready` until the first `new_session` takes it
--- @field _held_notes? agentic.pi.PiAgents.Note[] Notes for the agent, held while the session has no pi session or loads
--- @field _move? agentic.SessionManager.Move The move to another directory that waits for the agent's run to end
--- @field _views table<string, agentic.ui.ViewBuffer> The open views, by view id
--- @field _model_note? string The note on the next turn footer after a model switch (`_model_note_of`)
--- @field _permission_owner agentic.ui.PermissionManager.Owner This session as the owner of its permission requests
--- @field session_id? string
--- @field is_generating boolean The running state the chat header shows
--- @field widget agentic.ui.ChatWidget
--- @field agent agentic.AgentClient
--- @field main_view agentic.ui.AgentView The chat's. Its response boundary is never reset: every session starts with the writer's prose run closed and the transcript ending on a user message, where a stale verdict writes no break
--- @field message_writer agentic.ui.MessageWriter `main_view.writer`
--- @field permission_manager agentic.ui.PermissionManager
--- @field tail_lines agentic.ui.TailLines `main_view.tail_lines`
--- @field _run_clocks? agentic.ui.RunClocks How long each live tool call runs. Nil when `tool_call_display.elapsed_threshold_ms` is false
--- @field _output_tails table<string, agentic.utils.FileTail> toolCallId -> tail of the output file of a command still running
--- @field _held_tool_call_updates table<string, agentic.ui.MessageWriter.ToolCallBase> toolCallId -> fields given to a call the chat does not show yet. Dropped at the turn's end
--- @field file_list agentic.ui.FileList
--- @field file_activity agentic.ui.FileActivity
--- @field code_selection agentic.ui.CodeSelection
--- @field diagnostics_list agentic.ui.DiagnosticsList
--- @field config_options agentic.AgentConfigOptions
--- @field todo_list agentic.ui.TodoList
--- @field agents_panel agentic.ui.AgentsPanel
--- @field _compacting? boolean True while the foreground work is a manual compaction
--- @field _session_epoch integer Monotonic counter incremented on each new_session/load/fork; guards stale callbacks
--- @field _loading boolean A load or fork waits for the agent to open its session and for its transcript to render
--- @field _new_session_id? string The id the first `new_session` gives pi; the buffers carry it from creation
--- @field _reload_due? boolean An `:e` of the chat during a turn waits for the turn's end
--- @field _cwd string Working directory of the agent session, canonical. After construction, only `_set_cwd` writes it
--- @field _usage? agentic.ui.InfoPanel.Usage
--- @field _name? string The provider's name for the session as last reported
--- @field _first_prompt? string Text of the first prompt the chat shows
--- @field _available_commands? agentic.AvailableCommand[] The provider's last advertised slash commands; nil before the first advertisement
--- @field _last_prompt? string
--- @field destroyed boolean Flag set on destroy() to guard async callbacks
--- @field _draining_queue? boolean A queued block is being taken; guards _drain_queue against re-entry
--- @field _commands_pending integer Immediate commands sent and not answered yet; the queue drains no block while one is pending
--- @field _foreground "running"|"requires_action"|"idle" The agent's foreground work, as the last turn state reported it
--- @field _untaken agentic.SessionManager.SentPrompt[] Prompts sent and not yet taken in, oldest first
--- @field _taken agentic.SessionManager.SentPrompt[] Prompts taken in whose turn has not ended, oldest first
--- @field _was_waiting boolean The header's waiting fact, as last set
--- @field _report_due boolean A report of a child agent of this session is on its way to the agent: sent, and its turn not started
--- @field _continue_mark? integer Queued-region tag of the automatic "continue"
--- @field _checktime_scheduled boolean Coalesces rapid checktime calls into one deferred check
local SessionManager = {}
SessionManager.__index = SessionManager

--- Ring terminal bell if notifications.bell is enabled.
--- Static method (stubbable in tests).
function SessionManager._ring_bell()
    if Config.notifications and Config.notifications.bell then
        io.stderr:write("\a")
    end
end

--- The permission manager that decides the session's requests: its root
--- session's while it is a child agent, else its own. Takes the session as
--- an argument, not as a method, so a partial session table works too.
--- @param session agentic.SessionManager
--- @return agentic.ui.PermissionManager manager
local function permissions(session)
    if session.parent_id then
        return SessionRegistry.root(session).permission_manager
    end
    return session.permission_manager
end

--- The live session whose agent spawned `session`, nil for none.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager|nil parent
local function parent_of(session)
    return session.parent_id and SessionRegistry.by_id[session.parent_id] or nil
end

--- Whether an agent `session` spawned, at any depth, works.
--- @param session agentic.SessionManager
--- @return boolean works
local function agents_work(session)
    return vim.iter(SessionRegistry.descendants(session)):any(function(agent)
        return agent:_in_flight()
    end)
end

--- Tell the parent of `session` that it changed, when it has one.
--- @param session agentic.SessionManager
local function notify_parent(session)
    local parent = parent_of(session)
    if parent then
        parent:on_child_changed()
    end
end

--- Make `session` an ordinary chat: cancel its permission requests and
--- those of its child agents on its root's manager, forget its parent,
--- and tell the parent. No-op for a session with no parent.
--- @param session agentic.SessionManager
local function cut_parent_link(session)
    if not session.parent_id then
        return
    end
    session:cancel_permission_requests()
    for _, agent in ipairs(SessionRegistry.descendants(session)) do
        agent:cancel_permission_requests()
    end
    local parent = parent_of(session)
    session.parent_id = nil
    if parent then
        parent:on_child_changed()
    end
end

--- `value`, nil when it is empty.
--- @param value string|nil
--- @return string|nil value
local function nonempty(value)
    return value ~= "" and value or nil
end

--- What a pi session of a child agent starts with: its parent's pi id
--- and its current model and thinking level, else the ones it was spawned
--- with.
--- @param spawned agentic.AgentClient.CreateOpts What the agent was spawned with
--- @param options agentic.AgentConfigOptions The agent's
--- @return agentic.AgentClient.CreateOpts opts
local function agent_create_opts(spawned, options)
    --- @type agentic.AgentClient.CreateOpts
    local opts = {
        model = nonempty(options:current_model_id()) or spawned.model,
        thinking = nonempty(options:current_thought_level())
            or spawned.thinking,
        parent_session_id = spawned.parent_session_id,
    }
    return opts
end

--- Notify the user that the agent needs attention: bell when the chat window
--- is unfocused, and with `mark_idle`, the idle state in the chat header when
--- no chat window follows. A child agent rings no bell on idle, as its
--- parent gets its reply; for its permission request it rings unless the
--- current window hosts the permission float. With `mark_idle` while own
--- work is pending or a report is due, nothing: the agent waits, and the
--- turn a report starts gives the signal at its end.
--- @param mark_idle boolean
function SessionManager:_notify_attention(mark_idle)
    if mark_idle and (self._report_due or self:_own_work_pending()) then
        return
    end
    local quiet
    if self.parent_id then
        local manager = permissions(self)
        local shown = manager.current_request
        quiet = mark_idle
            or (
                shown ~= nil
                and shown.owner == self._permission_owner
                and vim.api.nvim_get_current_win()
                    == manager.permission_float:host_win()
            )
    else
        quiet = vim.api.nvim_get_current_buf() == self.widget.buf_nrs.agent
    end
    if not quiet then
        SessionManager._ring_bell()
    end
    if mark_idle and not self.message_writer:any_following() then
        self.widget:set_idle(true)
    end
end

--- The session's name, else the first line of the chat's first prompt.
--- @return string|nil title Nil for an unnamed chat with no prompt
function SessionManager:_own_title()
    return self._name
        or self._first_prompt and self._first_prompt:match("^[^\n]*")
end

--- The session title (`_own_title`). A child agent's chat with none is
--- titled `agent <short pi id>`, or `agent` before it has a pi session.
--- @return string|nil title Nil for an untitled chat with no parent
function SessionManager:_chat_title()
    local title = self:_own_title()
    if not title and self.parent_id then
        title = "agent"
            .. (
                self.session_id
                    and " " .. PiAgents.short_id(self.session_id)
                or ""
            )
    end
    return title or nil
end

--- Generate the welcome header for a new session
--- @param session_id string|nil
--- @return string header
function SessionManager._generate_welcome_header(_, session_id)
    local ts = os.date("%Y-%m-%d %H:%M")
    local short_id = session_id and session_id:sub(1, 8) or "unknown"
    return string.format("# %s · %s", ts, short_id)
end

--- Set the chat's `modified` flag. This function is its only owner. It is
--- true while a turn or a child agent (at any depth) works: quitting would
--- cut the work off, so `:qa`, `:wqa` and `:bd` refuse until it ends. pi
--- writes the session itself, so nothing else is unsaved.
function SessionManager:_sync_modified()
    -- Nil once the widget is destroyed.
    local chat = self.widget.buf_nrs.agent
    if chat and vim.api.nvim_buf_is_valid(chat) then
        vim.bo[chat].modified = self:_in_flight() or agents_work(self)
    end
end

--- Whether the chat holds a conversation: it loads or forks one, a turn
--- runs, or it shows a prompt. A load and a running `:e` show no prompt
--- until pi's entries render.
--- @return boolean
function SessionManager:_holds_conversation()
    return self._loading
        or self:_in_flight()
        or self.message_writer:first_prompt_payload() ~= nil
end

--- Whether the agent works in the foreground or holds a prompt sent and not
--- yet taken in.
--- @return boolean
function SessionManager:_in_flight()
    return self._foreground ~= "idle" or #self._untaken > 0
end

--- Whether a turn is in progress. Its end finalizes the message writer.
--- @return boolean
function SessionManager:_turn_open()
    return self._foreground ~= "idle"
end

--- Whether work this session started outside its turns is pending: an agent
--- it spawned, at any depth, works or has a report on its way to it. The
--- next term is the background shell commands of the session.
--- @return boolean
function SessionManager:_own_work_pending()
    return vim.iter(SessionRegistry.descendants(self)):any(function(agent)
        return agent:_in_flight() or agent._report_due
    end)
end

--- Whether the session waits: not in flight, with own work pending.
--- @return boolean
function SessionManager:_waiting()
    return not self:_in_flight() and self:_own_work_pending()
end

--- Show `_waiting()` in the chat header. When waiting ends with no turn
--- next (not in flight, no report due), as when the last agent is
--- interrupted, mark the chat idle if no chat window follows. Give no bell:
--- no turn ended. A parent that
--- `SessionRegistry` destroys after its agents can get the idle fact as its
--- widget closes.
function SessionManager:_sync_waiting()
    if self.destroyed then
        return
    end
    local waiting = self:_waiting()
    if waiting == self._was_waiting then
        return
    end
    self._was_waiting = waiting
    self.widget:set_waiting(waiting)
    if
        not waiting
        and not self:_in_flight()
        and not self._report_due
        and not self.message_writer:any_following()
    then
        self.widget:set_idle(true)
    end
end

--- Set `is_generating` and show it in the chat header.
--- @param generating boolean
function SessionManager:_set_generating(generating)
    self.is_generating = generating
    self.widget:set_running(generating)
end

--- Last `SessionManager.id` handed out.
local last_id = 0

--- Create a session: its widget, agent client and managers. Its first pi
--- session starts once the client is ready.
--- @param create_opts agentic.SessionManager.Opts|nil
--- @return agentic.SessionManager session
function SessionManager:new(create_opts)
    create_opts = create_opts or {}
    Bootstrap.ensure()

    local AgentInstance = require("agentic.agent_instance")
    local ChatWidget = require("agentic.ui.chat_widget")
    local FileActivity = require("agentic.ui.file_activity")
    local FileList = require("agentic.ui.file_list")
    local PermissionManager = require("agentic.ui.permission_manager")
    local TodoList = require("agentic.ui.todo_list")
    local AgentsPanel = require("agentic.ui.agents_panel")

    last_id = last_id + 1
    self = setmetatable({
        id = last_id,
        session_id = nil,
        is_generating = false,
        parent_id = create_opts.parent_id,
        _agent_opts = create_opts.parent_id and {
            model = create_opts.model,
            thinking = create_opts.thinking,
            parent_session_id = create_opts.parent_session_id,
        },
        _on_ready = create_opts.on_ready,
        _session_epoch = 0,
        _loading = false,
        _cwd = FileSystem.canonical_path(create_opts.cwd or vim.fn.getcwd()),
        destroyed = false,
        _foreground = "idle",
        _untaken = {},
        _commands_pending = 0,
        _taken = {},
        _was_waiting = false,
        _report_due = false,
        _checktime_scheduled = false,
        _output_tails = {},
        _held_tool_call_updates = {},
        _views = {},
    }, self)
    if not create_opts.session_id then
        self._new_session_id = SessionId.new()
    end

    local agent = AgentInstance.get_instance(function(_client)
        vim.schedule(function()
            if self.destroyed then
                return
            end

            if not self._loading then
                self:new_session({ keep_cwd = true })
            end
        end)
    end)

    self.agent = agent

    self.widget = ChatWidget:new(
        self.id,
        create_opts.session_id or self._new_session_id,
        function(input_text, opts)
            self:on_user_submit()
            return self:_handle_input_submit(input_text, opts)
        end,
        function()
            return self._cwd
        end
    )

    self.widget.on_refresh = function()
        self:_refresh()
    end

    self.widget.on_goto_bottom = function(winid)
        local writer = self:_writer_of_buf(vim.api.nvim_win_get_buf(winid))
        if writer then
            writer:go_to_bottom(winid)
        end
    end

    local threshold_ms = Config.tool_call_display.elapsed_threshold_ms
    if threshold_ms then
        self._run_clocks = RunClocks:new(threshold_ms, function(ids)
            for _, id in ipairs(ids) do
                self.message_writer:refresh_status(id)
            end
        end)
    end
    self.main_view = AgentView:new(self.widget.buf_nrs.agent, self._run_clocks)
    self.tail_lines = self.main_view.tail_lines
    self.message_writer = self.main_view.writer
    self.message_writer.on_block_changed = function(tool_call_id)
        for _, view in pairs(self._views) do
            view:refresh(tool_call_id)
        end
    end

    self._permission_owner = {
        buf_nrs = self.widget.buf_nrs,
        writer_for = function()
            return self.message_writer
        end,
        show_chat = function(open)
            self.widget:show(open, SessionRegistry.target_win())
            return self.widget:chat_win_in_tab()
        end,
        title_for = function()
            return self:_chat_title()
        end,
    }
    self.permission_manager =
        PermissionManager:new(self.message_writer, self._permission_owner)

    self.config_options = AgentConfigOptions:new(function(model_id, opts)
        self:_handle_model_change(model_id, opts)
    end, function(value, opts)
        self:_handle_thought_level_change(value, opts)
    end)

    --- @param panel agentic.ui.ChatWidget.StackPanel
    --- @return fun(): integer|nil
    local function buf_of(panel)
        return function()
            return self.widget:panel_buf(panel)
        end
    end

    self.file_list =
        FileList:new(buf_of("files"), self:_context_panel_on_change("files"))

    -- Unlike the sibling list panels, an empty tally must not close the window
    -- and a new row must not open it: the panel is a toggle. The callback only
    -- re-fits an already-open window.
    self.file_activity = FileActivity:new(buf_of("activity"), function()
        self.widget:resize_panel("activity")
    end)

    self.code_selection =
        CodeSelection:new(buf_of("code"), self:_context_panel_on_change("code"))

    self.diagnostics_list = DiagnosticsList:new(
        buf_of("diagnostics"),
        self:_context_panel_on_change("diagnostics")
    )

    self.agents_panel = AgentsPanel:new(buf_of("agents"), {
        buf_of = function(session_id)
            local spawned = SessionRegistry.by_id[session_id]
            return spawned and spawned.widget.buf_nrs.agent
        end,
        open = function(session_id, open)
            local spawned = SessionRegistry.by_id[session_id]
            if spawned then
                spawned.widget:show(open, self.widget:target_win())
            end
        end,
    })

    self.todo_list = TodoList:new(buf_of("todos"), function(todo_list)
        if not todo_list:is_empty() then
            self.widget:sync_panels()
        end
    end, function()
        self.widget:close_panel("todos")
    end)

    self:_setup_session_buf(self.widget.buf_nrs.agent, self.message_writer)
    --- @param panel agentic.ui.ChatWidget.StackPanel
    --- @param bufnr integer
    local function setup_panel(panel, bufnr)
        self:_watch_panel_buf(panel, bufnr)
        self:_setup_panel_buf(panel, bufnr)
    end
    for _, panel in ipairs(Config.windows.stack) do
        setup_panel(panel, self.widget.buf_nrs[panel])
    end
    self.widget.on_panel_buf = setup_panel

    self:_setup_buffer_lifecycle()

    return self
end

--- A handler that, given a list, closes `panel` and focuses the input when
--- the list is empty, else shows the item count in the panel's header.
--- @param panel agentic.ui.ChatWidget.StackPanel
--- @return fun(list: agentic.ui.ContextList) handler
function SessionManager:_context_panel_on_change(panel)
    return function(list)
        if list:is_empty() then
            self.widget:close_panel(panel)
            self.widget:move_cursor_to("input")
        else
            self.widget:render_header(panel, tostring(list:count()))
            self.widget:sync_panels()
        end
    end
end

--- Bind the session's own buffer-local maps (the widget binds its own) to a
--- buffer of this session, and give a chat-style buffer the 'tagfunc' that
--- links the rows of a message (`TAGFUNC`). In the chat, the fork keys fork.
--- @param bufnr integer
--- @param writer agentic.ui.MessageWriter|nil The writer of a chat-style buffer, whose diffs `gf` jumps into
function SessionManager:_setup_session_buf(bufnr, writer)
    self.config_options:bind_keymaps(bufnr)
    self:_bind_owner_keymaps(bufnr)
    if not writer then
        return
    end
    vim.bo[bufnr].tagfunc = SessionManager.TAGFUNC
    DiffJump.set_goto_file_keymaps(bufnr, writer)
    if writer == self.message_writer then
        self:_bind_fork_keymaps(bufnr)
    end
end

--- Bind each key of `Config.keymaps.agent.fork` in `bufnr` to fork at the
--- cursor, in the current window, a split or a tab by its prefix
--- (`BufHelpers.OPEN_PREFIXES`).
--- @param bufnr integer
function SessionManager:_bind_fork_keymaps(bufnr)
    local keys = Config.keymaps.agent.fork
    for _, variant in ipairs(BufHelpers.OPEN_PREFIXES) do
        BufHelpers.multi_keymap_set(
            BufHelpers.prefix_keymaps(keys, variant.prefix),
            bufnr,
            function()
                self:fork_at_cursor(variant.open)
            end,
            { desc = "Agentic: Fork before this turn" }
        )
    end
end

--- Bind the session's maps and those of the panel's owner in a panel buffer.
--- For the input, also set the chat it completes words from and the
--- advertised slash commands. Renders nothing.
--- @param panel agentic.ui.ChatWidget.StackPanel
--- @param bufnr integer
function SessionManager:_setup_panel_buf(panel, bufnr)
    self:_setup_session_buf(bufnr, nil)
    --- @type table<agentic.ui.ChatWidget.StackPanel, { bind_keymaps: fun(self: any, bufnr: integer) }>
    local owners = {
        code = self.code_selection,
        files = self.file_list,
        diagnostics = self.diagnostics_list,
        activity = self.file_activity,
        agents = self.agents_panel,
    }
    local owner = owners[panel]
    if owner then
        owner:bind_keymaps(bufnr)
    end
    if panel == "input" then
        States.setChatBufnr(bufnr, self.widget.buf_nrs.agent)
        if self._available_commands then
            SlashCommands.setCommands(bufnr, self._available_commands)
        end
    end
end

--- Keep the provider's advertised slash commands, and offer them in the input.
--- @param commands agentic.AvailableCommand[]
function SessionManager:_set_available_commands(commands)
    self._available_commands = commands
    SlashCommands.setCommands(self.widget.buf_nrs.input, commands)
end

--- The command of `commands` named `name`.
--- @param commands agentic.AvailableCommand[]|nil The advertised commands; nil for none
--- @param name string Command name without the leading `/`
--- @return agentic.AvailableCommand|nil command
local function find_command(commands, name)
    return vim.iter(commands or {}):find(function(command)
        return command.name == name
    end)
end

--- Path of the file that defines the advertised command `name`.
--- @param name string Command name without the leading `/`
--- @return string|nil path nil when no advertised command has that name, or the provider gave it no path
function SessionManager:command_path(name)
    local command = find_command(self._available_commands, name)
    return command and command.path
end

--- Per panel, the call that renders its buffer again from the session's state.
--- @type table<agentic.ui.ChatWidget.StackPanel, fun(self: agentic.SessionManager)>
local PANEL_RELOADS = {
    agents = function(self)
        self:render_agents()
    end,
    todos = function(self)
        self.todo_list:redraw()
    end,
    code = function(self)
        self.code_selection:render()
    end,
    files = function(self)
        self.file_list:render()
    end,
    diagnostics = function(self)
        self.diagnostics_list:render()
    end,
    activity = function(self)
        self.file_activity:render()
    end,
    info = function(self)
        self:render_info()
    end,
}

--- Render a panel buffer again from the session's state on `:e`. Once per
--- buffer: the autocmd outlives an unload.
--- @param panel agentic.ui.ChatWidget.StackPanel
--- @param bufnr integer
function SessionManager:_watch_panel_buf(panel, bufnr)
    local reload = PANEL_RELOADS[panel]
    if not reload then
        return
    end
    vim.api.nvim_create_autocmd("BufReadCmd", {
        buffer = bufnr,
        callback = function()
            if not self.destroyed then
                reload(self)
            end
        end,
    })
end

--- 'tagfunc' value that calls `tagfunc`.
SessionManager.TAGFUNC = "v:lua.require'agentic.session_manager'.tagfunc"

--- 'tagfunc' (`:h tag-function`) that runs the `_tagfunc` of the session
--- owning the current buffer. Falls back to `vim.lsp.tagfunc` when no session
--- owns it.
--- @param pattern string
--- @param flags string
--- @return { name: string, filename: string, cmd: string }[]|vim.NIL
function SessionManager.tagfunc(pattern, flags)
    local owner = SessionRegistry.owner_of_buf(vim.api.nvim_get_current_buf())
    if not owner then
        return vim.lsp.tagfunc(pattern, flags)
    end
    return owner:_tagfunc(pattern, flags)
end

--- 'tagfunc' (`:h tag-function`) over this session's buffers: each message id
--- is a tag at the message's rows, rows in other buffers before the current
--- buffer's. With the `c` flag (`CTRL-]`) the tag is the message whose row
--- holds the cursor instead of `pattern`. Falls back to `vim.lsp.tagfunc`
--- when nothing matches.
--- @param pattern string
--- @param flags string
--- @return { name: string, filename: string, cmd: string }[]|vim.NIL
function SessionManager:_tagfunc(pattern, flags)
    local current = vim.api.nvim_get_current_buf()
    local at_cursor = flags:find("c", 1, true) ~= nil
    --- @type string|nil
    local name = pattern
    if at_cursor then
        local writer = self:_writer_of_buf(current)
        local row = vim.api.nvim_win_get_cursor(0)[1] - 1
        name = writer and writer:notice_at(row)
        -- A fork link is followed with `gf`, not as a tag.
        if name and vim.startswith(name, FORK_NOTICE) then
            name = nil
        end
    end
    if not name then
        return vim.lsp.tagfunc(pattern, flags)
    end
    local writer = self.message_writer
    local row = writer:notice_row(name)
    if not row then
        return vim.lsp.tagfunc(pattern, flags)
    end
    if at_cursor and writer.bufnr ~= current then
        -- The jump shows the buffer before it places the cursor, which
        -- following would move.
        writer:hand_next_window_to_user()
    end
    return {
        {
            name = name,
            filename = vim.api.nvim_buf_get_name(writer.bufnr),
            cmd = tostring(row + 1),
        },
    }
end

--- Bind the widget keymaps that act on a whole session to a buffer of this
--- one, as closures over it: they act on the buffer's owner wherever the
--- buffer is shown.
--- @param bufnr integer
function SessionManager:_bind_owner_keymaps(bufnr)
    local keymaps = Config.keymaps.widget
    BufHelpers.multi_keymap_set(keymaps.stop_generation, bufnr, function()
        self:stop_generation()
    end, { desc = "Agentic: Stop generation" })

    BufHelpers.multi_keymap_set(keymaps.toggle_activity, bufnr, function()
        self:toggle_file_activity()
    end, { desc = "Agentic: Toggle changed-files panel" })

    BufHelpers.multi_keymap_set(keymaps.toggle_info, bufnr, function()
        self:toggle_info()
    end, { desc = "Agentic: Toggle session info panel" })

    BufHelpers.multi_keymap_set(keymaps.toggle_agents, bufnr, function()
        self:toggle_agents()
    end, { desc = "Agentic: Toggle agents panel" })

    BufHelpers.multi_keymap_set(keymaps.restart_session, bufnr, function()
        self:restart_session()
    end, { desc = "Agentic: Restart the session's pi process" })

    BufHelpers.multi_keymap_set(keymaps.resume_session, bufnr, function()
        SessionResume.pick(nil, { marked_id = self.session_id })
    end, { desc = "Agentic: Pick a saved session" })
end

--- `:w` of the chat: pi writes the session itself, so there is nothing to
--- write. Warns while the chat stays modified, as Vim gives no reason when
--- `:wqa` stops on it.
function SessionManager:_write_session()
    if self:_in_flight() or agents_work(self) then
        Logger.notify(
            "The chat stays modified while a turn or a child agent runs",
            vim.log.levels.WARN
        )
    end
end

--- Tie the session to its chat buffer the way a file ties to its buffer:
--- `:w` writes nothing (pi saves the session), `:bd` ends the session, `:e`
--- renders the chat again from pi's session, and a session nobody used goes
--- when its chat is no longer shown, as a scratch buffer with
--- `bufhidden=wipe` would.
function SessionManager:_setup_buffer_lifecycle()
    local buf_nrs = self.widget.buf_nrs
    local chat = buf_nrs.agent

    vim.api.nvim_create_autocmd("BufWriteCmd", {
        buffer = chat,
        callback = function()
            self:_write_session()
        end,
    })

    vim.api.nvim_create_autocmd({ "BufDelete", "BufWipeout" }, {
        buffer = chat,
        callback = function()
            SessionRegistry.destroy(self)
        end,
    })

    vim.api.nvim_create_autocmd("BufWinLeave", {
        buffer = chat,
        callback = function()
            -- Deferred: the leaving window still shows the buffer here, and a
            -- re-layout reopens the chat straight after.
            vim.schedule(function()
                local input = buf_nrs.input
                if
                    not self.destroyed
                    -- A child agent lives until its chat is deleted.
                    and not self.parent_id
                    and not self:_holds_conversation()
                    -- A wiped input holds no draft.
                    and not (vim.api.nvim_buf_is_valid(input) and vim.bo[input].modified)
                    and #vim.fn.win_findbuf(chat) == 0
                then
                    SessionRegistry.destroy(self)
                end
            end)
        end,
    })

    vim.api.nvim_create_autocmd("BufReadCmd", {
        buffer = chat,
        callback = function()
            if not self.destroyed then
                self:_reload_chat()
            end
        end,
    })
end

--- `:e` of the chat: clear the chat at once, as `:edit` has emptied the
--- buffer, then render pi's session again. During a turn the render waits
--- for the turn's end, as pi's entries lack the streaming message. A chat
--- that loads, or has no pi session, stays empty until its load renders it.
function SessionManager:_reload_chat()
    self.main_view:restart()
    self.tail_lines:reposition()
    self:_render_session()
end

--- Render pi's session into the emptied chat, at once or, while a turn
--- runs, at its end. No-op while the chat loads or has no pi session.
function SessionManager:_render_session()
    if self._loading or not self.session_id then
        return
    end
    if self:_turn_open() then
        self._reload_due = true
        return
    end
    self._reload_due = nil
    local epoch = self._session_epoch
    self.agent:get_entries(
        self.session_id,
        nil,
        function(entries, leaf_id, line, err)
            if self.destroyed or epoch ~= self._session_epoch then
                return
            end
            -- A turn that started meanwhile writes into the chat.
            if self:_turn_open() then
                self._reload_due = true
                return
            end
            if not entries then
                Logger.notify(
                    "Could not read the session: "
                        .. (err and err.message or "unknown error"),
                    vim.log.levels.WARN
                )
                return
            end
            self.main_view:restart()
            self.file_activity:clear()
            self:_write_transcript(entries, leaf_id, line)
        end
    )
end

--- Write the active branch of pi session entries into the chat, record the
--- file changes of its tool calls, and take the first prompt it shows as
--- the chat's.
--- @param entries table[] pi's `get_entries` answer
--- @param leaf_id string|nil
--- @param line string|nil The answer's JSON text
function SessionManager:_write_transcript(entries, leaf_id, line)
    PiTranscript.replay(
        self.message_writer,
        PiTranscript.branch(entries, leaf_id),
        {
            cwd = self._cwd,
            section_keys = line and PiTranscript.section_keys(entries, line)
                or {},
            system_prompt_preset = function(model)
                return self.agent:system_prompt_preset(model)
            end,
            on_tool_call = function(block)
                self:_record_file_op(block.tool_call_id)
            end,
        }
    )
    self.tail_lines:reposition()
    local first = self.message_writer:first_prompt_payload() --[[@as agentic.PromptPayload|nil]]
    self._first_prompt = first and first.text
    self:_show_title()
end

--- The writer rendering a buffer of this session, if it is the chat.
--- @param bufnr integer
--- @return agentic.ui.MessageWriter|nil
function SessionManager:_writer_of_buf(bufnr)
    if bufnr == self.widget.buf_nrs.agent then
        return self.message_writer
    end
    return nil
end

--- Write an agent's message or thought chunk to the chat. While a turn
--- runs, a message chunk shows the prose
--- cursor. A message chunk that opens a new response loses its leading
--- newlines, and is dropped if no text is left. A thought chunk is written
--- as sent.
--- @param chunk agentic.MessageChunk
--- @param role "agent"|"thought" A message chunk, or a thought chunk
function SessionManager:_on_agent_chunk(chunk, role)
    local is_message = role == "agent"
    local view = self.main_view
    local starts_response
    if is_message then
        local filtered
        filtered, starts_response = view.response_boundary:filter_chunk(chunk)
        if not filtered then
            return
        end
        chunk = filtered
    end
    if is_message then
        view.writer:write_message_chunk(
            chunk,
            starts_response,
            self:_turn_open()
        )
    else
        view.writer:write_thought_chunk(chunk)
    end
    view.tail_lines:reposition()
end

--- Keep the session's context use and cost, record the usage-limit windows
--- the client reads from it, and show it in the header and the info panel.
--- @param usage agentic.Usage
function SessionManager:_on_usage(usage)
    self._usage = {
        used = usage.used,
        size = usage.size,
        -- Rate-limit-triggered usage omits cost; keep the last known value.
        cost = usage.cost or (self._usage and self._usage.cost),
    }

    local windows = self.agent:budget_windows(usage)
    if windows then
        Budget.record(windows, os.time())
    end

    self:_update_chat_header()
    self:render_info()
end

--- Write a note from another agent in the chat.
--- @param note agentic.pi.PiAgents.Note
function SessionManager:_on_agent_note(note)
    self.message_writer:write_agent_note(note, self:_turn_open())
    self.tail_lines:reposition()
end

--- Write a system message in the chat.
--- @param message agentic.SystemMessage
function SessionManager:_on_system_message(message)
    self.message_writer:write_system_message(message)
    self.tail_lines:reposition()
end

--- The notice titles of a compaction's end, by status.
--- @type table<string, string>
local COMPACTION_ENDS = {
    completed = "Conversation compacted",
    failed = "Compaction failed",
    cancelled = "Compaction cancelled",
}

--- Write a notice at a compaction's start, and one at its end with the
--- summary in a fold. A failed manual compaction gets no end notice: it is
--- a turn, and the turn's error reports it.
--- @param compaction agentic.Compaction
function SessionManager:_on_compaction(compaction)
    if compaction.status == "failed" and compaction.reason == "manual" then
        return
    end
    local mid_turn = self:_turn_open()
    if compaction.status == "in_progress" then
        self.message_writer:write_notice({
            glyph = Glyphs.COMMAND.compact,
            title = "Compacting conversation",
            mid_turn = mid_turn,
        })
        return
    end
    self.message_writer:write_notice({
        glyph = Glyphs.COMMAND.compact,
        title = COMPACTION_ENDS[compaction.status],
        detail = compaction.error,
        fold_body = compaction.summary and vim.split(
            vim.trim(compaction.summary),
            "\n",
            { plain = true }
        ) or nil,
        mid_turn = mid_turn,
    })
end

--- Manual refresh: reset stale generating state.
--- Workaround for when the display gets out of sync (e.g. background task
--- completion, or the prompt response callback racing with a new turn).
function SessionManager:_refresh()
    if self.is_generating then
        -- If nothing is actually streaming, the state is stale — reset it.
        -- If a turn IS active, this is harmless: the next response callback
        -- will set is_generating = false anyway.
        self:_set_generating(false)
    end
    -- A lost new-session, load or fork callback leaves its step shown.
    self.tail_lines:clear_step()

    -- Release the gate states a lost update can wedge. A turn whose `idle`
    -- never arrives or a prompt never taken in would otherwise defer every
    -- later submit with no way back, and unwedging that is what this
    -- function is for. A load is left alone: its callback always runs.
    self._report_due = false
    self:_reset_turn_state()

    -- Clear per-turn MessageWriter flags that can desynchronise the display.
    -- Cosmetic-only effect mid-turn; essential for recovering from a stuck
    -- state between turns.
    self.message_writer:reset_turn_state()
end

--- Display context usage info locally (intercepted /context command)
function SessionManager:_display_context_usage()
    local usage = self._usage
    local body = {}
    -- The totals are the notice's title; the glyph says what they measure, so
    -- there is no label line. With no totals to show there is nothing to title
    -- the notice with either, hence the bare fallback.
    local totals = InfoPanel.context_totals(usage)
    local title = totals or "context"

    if totals then
        local cost = InfoPanel.cost(usage)
        if cost then
            table.insert(body, "- Cost: " .. cost)
        end
    else
        -- Cost stays with the totals: a spend figure under "no usage data"
        -- would contradict the line above it.
        table.insert(body, "No usage data available yet.")
    end

    self.message_writer:write_notice({
        glyph = Glyphs.COMMAND.context,
        title = title,
        body = body,
        mid_turn = self:_turn_open(),
    })
end

--- Write the notice that the session got the name `name`.
--- @param name string
function SessionManager:_write_rename_notice(name)
    self.message_writer:write_notice({
        glyph = Glyphs.COMMAND.rename,
        title = name,
        mid_turn = self:_turn_open(),
    })
end

--- Ask the agent to give the current session the trimmed `new_name`, and
--- write the rename notice when it has. A blank name does nothing. Without a
--- session, write that there is no session to rename.
--- @param new_name string
function SessionManager:_rename_session(new_name)
    local trimmed = vim.trim(new_name)
    if trimmed == "" then
        return
    end
    if not self.session_id then
        self.message_writer:write_message(
            Payloads.text_chunk("No active session to rename.")
        )
        self:_finalize_turn()
        return
    end

    local epoch = self._session_epoch
    self.agent:set_session_name(self.session_id, trimmed, function(err)
        if self.destroyed or epoch ~= self._session_epoch then
            return
        end
        if err then
            Logger.notify(
                "Failed to rename the session: " .. (err.message or ""),
                vim.log.levels.WARN
            )
            return
        end
        self:_write_rename_notice(trimmed)
    end)
end

--- Delete the current session: stop its pi process, then move pi's session
--- file to the trash, and clear the UI. Does not ask to confirm.
function SessionManager:_delete_session()
    local session_id = self.session_id
    if not session_id then
        self.message_writer:write_message(
            Payloads.text_chunk("No active session to delete.")
        )
        self:_finalize_turn()
        return
    end
    local short_id = session_id:sub(1, 8)

    local path = self.agent:session_file(session_id)
    if not (path and vim.uv.fs_stat(path)) then
        self.message_writer:write_message(
            Payloads.text_chunk(
                "Failed to delete session: No saved file for this session"
            )
        )
        self:_finalize_turn()
        return
    end
    -- pi could write the file again until its process has exited.
    self.agent:close_session(session_id, function()
        local trashed, err = Trash.put(path, Config.sessions.trash_size)
        if trashed then
            Logger.notify(
                "Session "
                    .. short_id
                    .. " moved to the trash (:Agentic recover).",
                vim.log.levels.INFO
            )
        else
            Logger.notify(
                "Failed to delete session: " .. tostring(err),
                vim.log.levels.ERROR
            )
        end
    end)
    self:_reset_conversation()
    -- Deleting is the one transition with no new_session after it, so
    -- nothing else supersedes the callbacks left in flight.
    self:_advance_session_epoch()
    self:_truncate_queue()
end

--- Build the agent client handlers table.
--- @return agentic.AgentClient.ClientHandlers
function SessionManager:_build_handlers()
    --- @type agentic.AgentClient.ClientHandlers
    return {
        on_message_chunk = function(chunk)
            self:_on_agent_chunk(chunk, "agent")
        end,

        on_thought_chunk = function(chunk)
            self:_on_agent_chunk(chunk, "thought")
        end,

        on_commands = function(commands)
            self:_set_available_commands(commands)
        end,

        on_config_options = function(options)
            self:_handle_new_config_options(options)
        end,

        on_usage = function(usage)
            self:_on_usage(usage)
        end,

        on_compaction = function(compaction)
            self:_on_compaction(compaction)
        end,

        on_plan = function(entries)
            if Config.windows.todos.display then
                self.todo_list:render(entries)
            end
        end,

        on_tool_call = function(tool_call)
            self:_on_tool_call(tool_call)
        end,

        on_tool_call_update = function(tool_call_update)
            self:_on_tool_call_update(tool_call_update)
        end,

        on_request_permission = function(request, callback)
            self:_on_request_permission(request, callback)
        end,

        on_permission_decided = function(decision)
            self:_on_permission_decided(decision)
        end,

        on_disconnect = function()
            if not self.destroyed then
                -- No command end can arrive any more.
                self:_stop_output_tails(true)
            end
        end,

        on_usage_lifted = function()
            if not self.destroyed then
                self:_drain_queue()
            end
        end,

        on_turn_state = function(state)
            if not self.destroyed then
                self:_on_turn_state(state)
            end
        end,

        on_prompt_taken = function(entry_backed)
            if not self.destroyed then
                self:_on_prompt_taken(entry_backed)
            end
        end,

        on_agent_note = function(note)
            if not self.destroyed then
                self:_on_agent_note(note)
            end
        end,

        on_system_message = function(message)
            if not self.destroyed then
                self:_on_system_message(message)
            end
        end,

        on_agent_request = function(op, respond)
            if self.destroyed then
                respond(nil, "The session of the calling agent has ended.")
                return
            end
            self:_on_agent_request(op, respond)
        end,

        on_view = function(id, deltas)
            if not self.destroyed then
                self:_on_view(id, deltas)
            end
        end,

        on_session_name = function(name)
            self:_show_name(name)
        end,
    }
end

--- Whether a tool call status is one the provider reports as the call's end.
--- @param status string|nil
--- @return boolean
local function has_ended(status)
    return status == "completed" or status == "failed"
end

--- Handle initial tool_call: write it to the chat.
--- @param tool_call agentic.ui.MessageWriter.ToolCallBlock
function SessionManager:_on_tool_call(tool_call)
    local id = tool_call.tool_call_id
    local held = self._held_tool_call_updates[id]
    if held then
        self._held_tool_call_updates[id] = nil
        tool_call = vim.tbl_extend("force", tool_call, held) --[[@as agentic.ui.MessageWriter.ToolCallBlock]]
    end
    tool_call = self.main_view:write_tool_call(tool_call)
    if self._run_clocks and not has_ended(tool_call.status) then
        self._run_clocks:start(id)
    end

    self:_record_file_op(tool_call.tool_call_id)
end

--- Show what decided the permission of one of this session's tool calls,
--- and what it found in a shell call, on its block. No-op
--- once the session is destroyed.
--- @param decision agentic.PermissionDecision
function SessionManager:_on_permission_decided(decision)
    if self.destroyed then
        return
    end
    local fields = {
        tool_call_id = decision.tool_call_id,
        causes = decision.causes,
        shell_facts = decision.shell,
    }
    self:_apply_tool_call_fields(
        fields --[[@as agentic.ui.MessageWriter.ToolCallBase]]
    )
end

--- Append a completed file mutation to the session's activity tally.
---
--- Called from both tool-call handlers, and self-gating so neither site needs to know when a mutation is final. Reads
--- the accumulated `MessageWriter` tracker rather than the update that
--- triggered it: `argument` arrives on an early update and is absent from the
--- `completed` one.
---
--- An `execute` call is recorded by `_record_shell_ops`. Of the edit family,
--- only `completed` is recorded. `failed` covers a rejected permission prompt,
--- where nothing reached disk.
---
--- `file_created` comes from the provider's post-tool response and is the exact
--- answer, but it is a separate notification — when it has not arrived, fall
--- back to the shape of the diff. An empty `old` side means the tool had no
--- prior content to replace, which is true of every creation and of no edit.
--- The one case that misreports is a whole-file write over an existing file.
--- @param tool_call_id string
function SessionManager:_record_file_op(tool_call_id)
    if not tool_call_id or not Config.windows.activity.display then
        return
    end
    local tracker = self.message_writer.tool_call_blocks[tool_call_id]
    if not tracker then
        return
    end
    local kind = ToolKind.normalise(tracker.kind)
    if kind == "execute" then
        self:_record_shell_ops(tool_call_id, tracker)
        return
    end
    if tracker.status ~= "completed" or not FILE_MUTATING_KINDS[kind] then
        return
    end
    if not tracker.argument or tracker.argument == "" then
        return
    end

    local created = tracker.file_created
    if created == nil then
        created = vim.iter(tracker.diff and tracker.diff.hunks or {})
            :all(function(hunk)
                return #hunk.old_lines == 0
            end)
    end

    --- @type agentic.ui.FileActivity.OpClass
    local op = "edit"
    if kind == "delete" then
        op = "delete"
    elseif created then
        op = "create"
    end

    self.file_activity:record({
        tool_call_id = tool_call_id,
        path = tracker.argument,
        op = op,
        ranges = tracker.hunk_ranges,
    })
end

--- Append the files a shell command writes or deletes, as its permission
--- decision found them, to the activity tally, marked `parsed`.
---
--- Recorded once the command ran (`CanonicalToolCall.ran`). A path whose
--- directory the decision did not know is relative; it resolves against the
--- session's working directory. A write whose path the decision did not know
--- is left out.
--- @param tool_call_id string
--- @param tracker agentic.ui.MessageWriter.ToolCallBlock
function SessionManager:_record_shell_ops(tool_call_id, tracker)
    if
        not CanonicalToolCall.ran(tracker)
        or not tracker.argument
        or tracker.argument == ""
    then
        return
    end

    local effects = tracker.shell_facts and tracker.shell_facts.effects or {}
    for _, effect in ipairs(effects) do
        if effect.path then
            self.file_activity:record({
                tool_call_id = tool_call_id,
                path = vim.startswith(effect.path, "/") and effect.path
                    or vim.fs.joinpath(self._cwd, effect.path),
                op = effect.mode == "delete" and "delete" or "edit",
                source = "parsed",
            })
        end
    end
end

--- Show or hide the changed-files panel. Opening reconciles the rows against
--- disk first (rendering what is already known, then correcting when the git
--- probe returns); closing marks every row seen, clearing the unseen dots.
function SessionManager:toggle_file_activity()
    if not Config.windows.activity.display then
        Logger.notify(
            "File activity tracking is disabled (windows.activity.display).",
            vim.log.levels.WARN,
            { title = "Agentic" }
        )
        return
    end

    self.widget:toggle_panel("activity", function()
        self.file_activity:reconcile(function()
            self.widget:resize_panel("activity")
        end)
    end, function()
        self.file_activity:mark_viewed()
    end)
end

--- The session's current agent, account and context usage, with the account
--- budget from `vim.g.agentic_budget`.
--- @return agentic.ui.InfoPanel.Snapshot
function SessionManager:_info_snapshot()
    local options = self.config_options
    local model_id = options:current_model_id()
    --- @type agentic.ui.InfoPanel.Snapshot
    local snap = {
        provider = self.agent.provider_config.name,
        model = model_id and (options:model_display(model_id)),
        thought_level = options:current_thought_level_label(),
        name = self._name,
        auth = self.agent.auth_status,
        usage = self._usage,
        budget = vim.g.agentic_budget,
    }
    return snap
end

--- Render the info panel's buffer, and fit its window when it is open.
--- No-op once the widget is destroyed.
function SessionManager:render_info()
    local info = self.widget:panel_buf("info")
    if not info then
        return
    end
    InfoPanel.render(info, self:_info_snapshot(), os.time())
    self.widget:resize_panel("info")
end

--- Show the chat's own title (`_own_title`) in its header.
function SessionManager:_show_title()
    self.widget:set_chat_title(self:_own_title())
end

--- Take `name` as the session's name and show it: the header, the info
--- panel and the parent's agents panel. Does nothing after the session is
--- destroyed.
--- @param name string|nil Nil for no name
function SessionManager:_show_name(name)
    if self.destroyed then
        return
    end
    self._name = name
    self:_show_title()
    self:render_info()
    notify_parent(self)
end

--- Show or hide the info panel.
function SessionManager:toggle_info()
    self.widget:toggle_panel("info", function()
        self:render_info()
    end)
end

--- The agents `session` spawned, as rows of the agents panel.
--- @param session agentic.SessionManager
--- @return agentic.ui.AgentsPanel.Entry[] entries
local function agent_entries(session)
    return vim.tbl_map(function(agent)
        --- @type agentic.ui.AgentsPanel.Entry
        local entry = {
            session_id = agent.id,
            state = agent:_in_flight() and "working"
                or agent:_waiting() and "waiting"
                or "idle",
            name = agent.widget:buffer_name(),
            -- Not `_chat_title`: the name already shows the id.
            title = agent:_own_title() or "",
        }
        return entry
    end, SessionRegistry.children(session))
end

--- Render the agents panel from the child agents of this session, and fit it
--- when open.
function SessionManager:render_agents()
    self.agents_panel:render(agent_entries(self))
    self.widget:resize_panel("agents")
end

--- Show the change of a child agent of this session, at any depth: its row
--- in the agents panel, and the `modified` flag and waiting state of this
--- chat and of each parent up the chain.
function SessionManager:on_child_changed()
    if self.destroyed then
        return
    end
    self:render_agents()
    self:_sync_modified()
    self:_sync_waiting()
    notify_parent(self)
    -- A `/new` held while the agents worked can run now.
    self:_drain_queue()
end

--- Show or hide the agents panel.
function SessionManager:toggle_agents()
    self.widget:toggle_panel("agents", function()
        self:render_agents()
    end)
end

--- Queue a permission request with the permission manager. When the request
--- waits for the user (not auto-approved), signal attention and fire the
--- `on_permission_request` hook.
--- @param request agentic.RequestPermission
--- @param callback fun(option_id: string|nil)
function SessionManager:_on_request_permission(request, callback)
    local tool_call_id = request.toolCall.toolCallId

    local function wrapped_callback(option_id)
        -- The tool runs from the answer on.
        local kind = PermissionOptions.option_kind(request.options, option_id)
        if
            self._run_clocks
            and (kind == "allow_once" or kind == "allow_always")
        then
            self._run_clocks:restart(tool_call_id)
        end
        callback(option_id)
    end

    -- add_request must run first and unconditionally: if it never runs, the
    -- ACP permission callback is lost and the provider waits forever, locking
    -- the session. It resolves auto-approvals synchronously and reports whether
    -- an interactive prompt was queued — only then do we ring the bell / fire
    -- the hook, so auto-approved requests stay silent.
    local prompted = permissions(self):add_request(
        request,
        wrapped_callback,
        self._permission_owner
    )

    if prompted then
        if self._run_clocks then
            self._run_clocks:wait(tool_call_id)
            self.message_writer:refresh_status(tool_call_id)
        end

        -- Notifications and hooks are non-essential UI; a throw here must not
        -- escape (add_request has already run, so the callback is safe).
        local ok, err = pcall(function()
            self:_notify_attention(false)

            P.invoke_hook("on_permission_request", {
                session_id = self.session_id,
                tool_call_id = tool_call_id,
            })
        end)

        if not ok then
            Logger.notify(
                "Error setting up permission UI: " .. tostring(err),
                vim.log.levels.WARN
            )
        end
    end
end

--- Add `update` to the block of its tool call. Before the call is reported,
--- hold `update` for the call's first report instead.
--- @param update agentic.ui.MessageWriter.ToolCallBase
function SessionManager:_apply_tool_call_fields(update)
    local id = update.tool_call_id
    local writer = self.message_writer
    if not writer.tool_call_blocks[id] then
        self._held_tool_call_updates[id] = vim.tbl_extend(
            "force",
            self._held_tool_call_updates[id] or {},
            update
        ) --[[@as agentic.ui.MessageWriter.ToolCallBase]]
        return
    end
    writer:update_tool_call_block(update)
end

--- End every tool call in the chat left open by a turn that ended unfinished
--- `failed`, with the turn's end word.
---
--- Whether the provider sends a late update for a call it abandoned is
--- provider-dependent, so without this sweep such a block keeps its pending
--- footer for the rest of the session, and after a resume too.
--- @param word string How the turn ended, a `CanonicalToolCall.stop_reason_word`
function SessionManager:_end_open_tool_calls(word)
    -- Not through `_on_tool_call_update`: that would also re-record edit
    -- ranges.
    self.message_writer:stamp_open_calls(word, "failed")
end

--- Close out a turn dispatched to the agent: end it in the chat buffer and
--- stamp its usage footer.
--- @param usage { inputTokens?: number, outputTokens?: number }|nil
function SessionManager:_finalize_turn(usage)
    self.message_writer:finalize_turn()
    self.message_writer:set_turn_usage(usage, self._model_note)
    self._model_note = nil
    -- A call not reported by the turn's end never will be.
    self._held_tool_call_updates = {}
end

--- Apply a tool call update to its chat block and the pending permission
--- requests. When a file-mutating call completes, reload
--- changed buffers (debounced).
--- @param tool_call_update agentic.ui.MessageWriter.ToolCallBase
function SessionManager:_on_tool_call_update(tool_call_update)
    local id = tool_call_update.tool_call_id
    local writer = self.message_writer
    tool_call_update = self.main_view:update_tool_call(tool_call_update)
    self:_record_file_op(id)

    -- Remove the permission request if the tool call failed before user granted it
    if tool_call_update.status == "failed" then
        permissions(self):remove_request_by_tool_call_id(id)
    end

    -- Debounce: rapid tool_call_update completions (e.g. hook retry cycles)
    -- coalesce into a single deferred checktime() to avoid cascading
    -- autocmds (FileChangedShell → BufReadPost → LSP → treesitter) that
    -- can overwhelm the event loop and crash neovim.
    if tool_call_update.status == "completed" then
        local tracker = writer.tool_call_blocks[id]
        local mutates_file = tracker ~= nil
            and FILE_MUTATING_KINDS[ToolKind.normalise(tracker.kind)]
                == true
        if mutates_file then
            if not self._checktime_scheduled then
                self._checktime_scheduled = true
                vim.schedule(function()
                    self._checktime_scheduled = false
                    if not self.destroyed then
                        vim.cmd.checktime()
                    end
                end)
            end
        end
    end

    self:_sync_output_tail(id)
end

--- Follow the output file of a tool call's block while its command runs, and
--- show its last rows once the command has ended. Does nothing for a block
--- without an output file.
--- @param tool_call_id string
function SessionManager:_sync_output_tail(tool_call_id)
    local writer = self.message_writer
    local block = writer.tool_call_blocks[tool_call_id]
    local path = block and block.output_file
    if not path then
        return
    end

    local tail = self._output_tails[tool_call_id]
    if block.output_ended then
        if tail then
            tail:stop()
            self._output_tails[tool_call_id] = nil
        end
        -- Once shown as final, later updates leave the rows alone.
        if block.output_live ~= false then
            self:_show_final_tail(tool_call_id)
        end
        return
    end
    if tail then
        return
    end

    local err
    tail, err = FileTail:new(
        path,
        Config.tool_call_display.background_tail_lines,
        function(rows)
            -- A wiped or unloaded chat keeps its writer's trackers.
            if
                not self.destroyed
                and vim.api.nvim_buf_is_loaded(writer.bufnr)
                and writer.tool_call_blocks[tool_call_id]
            then
                writer:set_output_tail(tool_call_id, rows, true)
            end
        end
    )
    if not tail then
        Logger.notify("Agentic: cannot follow " .. path .. ": " .. err)
        self:_show_final_tail(tool_call_id)
        return
    end
    self._output_tails[tool_call_id] = tail
end

--- Show the last rows of a tool call's output file as no longer followed. A
--- missing file gives no rows and no warning: the provider may have removed it.
--- @param tool_call_id string
function SessionManager:_show_final_tail(tool_call_id)
    local writer = self.message_writer
    local block = writer.tool_call_blocks[tool_call_id]
    if not (block and block.output_file) then
        return
    end
    local rows = FileSystem.read_last_lines(
        block.output_file,
        Config.tool_call_display.background_tail_lines
    )
    writer:set_output_tail(tool_call_id, rows or {}, false)
end

--- Stop following every output file.
--- @param final boolean Show each file's last rows as no longer followed
function SessionManager:_stop_output_tails(final)
    local tails = self._output_tails
    self._output_tails = {}
    for tool_call_id, tail in pairs(tails) do
        tail:stop()
        if final then
            self:_show_final_tail(tool_call_id)
        end
    end
end

--- Send the newly selected model to the agent
--- @param model_id string
--- @param opts agentic.AgentConfigOptions.ChangeOpts|nil `as_notice` renders the announce as
---   a command notice instead of prose. Set by the model picker; the render
---   style cannot be inferred from the call site, since the queued-initial-model
---   flush (resume, `/new`, `/clear`) arrives through this same callback and is
---   not a user switch.
function SessionManager:_handle_model_change(model_id, opts)
    self:_set_session_option("model", model_id, function()
        if opts and opts.as_notice then
            self:_notice_model_switched(model_id)
        else
            self:announce_model_loaded(model_id)
        end
    end)
end

--- Set the session's thought level on the agent.
--- @param value string
--- @param opts agentic.AgentConfigOptions.ChangeOpts|nil
function SessionManager:_handle_thought_level_change(value, opts)
    self:_set_session_option("thought_level", value, function()
        if opts and opts.as_notice then
            self:_notice_thought_level_switched(value)
        end
    end)
end

--- Set the session's model or thought level on the provider. On
--- success, apply the config options the provider returns, then call
--- `on_set`. On failure, notify. A no-op without a session.
--- @param category "model"|"thought_level"
--- @param value_id string
--- @param on_set fun()
function SessionManager:_set_session_option(category, value_id, on_set)
    if not self.session_id then
        return
    end

    --- @param reason string
    local function notify_failure(reason)
        Logger.notify(
            string.format(
                "Failed to change %s to '%s': %s",
                category,
                value_id,
                reason
            ),
            vim.log.levels.ERROR
        )
    end

    local function callback(result, err)
        -- Destroyed while the request was in flight: its buffers are gone.
        if self.destroyed then
            return
        end
        if err then
            notify_failure(err.message)
            return
        end
        if result and result.configOptions then
            Logger.debug("received result after setting " .. category)
            self:_handle_new_config_options(result.configOptions)
        end
        on_set()
        self:render_info()
    end

    -- A picker stays open across option updates, which can drop the option.
    local option = self.config_options[category]
    if not option then
        notify_failure("option no longer offered")
        return
    end
    self.agent:set_config_option(self.session_id, option.id, value_id, callback)
end

function SessionManager:_update_chat_header()
    -- Used-token count, not %: performance degrades near a fixed ~200k
    -- threshold regardless of the model's advertised window, so the absolute
    -- number is what matters. Full ratio + % stays in the /context panel.
    local context = nil
    if self._usage and self._usage.size > 0 then
        local used_k = math.floor(self._usage.used / 1000 + 0.5)
        context = string.format("%dk", used_k)
    end
    self.widget:render_header("agent", context)
end

--- Announce in the chat that `model_id` runs from here on
--- (`AgentView:announce_model`).
---
--- Prose rather than a notice because it marks the model a session starts or
--- resumes on, under the `#` welcome header or after a transcript. An
--- explicit switch renders as a notice instead (`_notice_model_switched`).
--- @param model_id string|nil
function SessionManager:announce_model_loaded(model_id)
    self.main_view:announce_model(self.config_options, model_id)
end

--- The note on the footer of the first turn after a switch to `model_id`:
--- the model, and the system prompt its requests start with. The switch
--- notice is a user action; this tells what the model got.
--- @param name string The model's display name
--- @param model_id string
--- @return string
function SessionManager:_model_note_of(name, model_id)
    local agent = self.agent.agent_info.name
    local preset = self.agent:system_prompt_preset(model_id)
    if preset then
        return string.format(
            "%s · %s's system prompt, then %s's",
            name,
            preset,
            agent
        )
    end
    return string.format("%s · %s's system prompt", name, agent)
end

--- Announce a model the user just switched to, as a command notice.
--- @param model_id string|nil
function SessionManager:_notice_model_switched(model_id)
    if not model_id then
        return
    end

    local options = self.config_options
    local name, description = options:model_display(model_id)
    self._model_note = self:_model_note_of(name, model_id)

    --- @type string[]|nil
    local body
    if description and description ~= "" then
        body = { description }
    end

    self.message_writer:write_notice({
        glyph = Glyphs.COMMAND.model,
        title = options:model_title(name, model_id),
        body = body,
        mid_turn = self:_turn_open(),
    })
end

--- Announce a thought level the user just switched to, as a command notice.
--- @param value string Level id, the title when the level has no label
function SessionManager:_notice_thought_level_switched(value)
    self.message_writer:write_notice({
        glyph = Glyphs.COMMAND.effort,
        title = self.config_options:current_thought_level_label() or value,
        mid_turn = self:_turn_open(),
    })
end

--- `/new` and `/clear`: start a fresh session, named `arg` unless empty.
--- @param arg string
function SessionManager:_command_new(arg)
    -- Resetting locally avoids a race: the agent might not send an
    -- identifiable response to act on. /clear through ACP doesn't
    -- actually reset provider context, so it is handled as /new.
    -- An argument names the fresh session, as /rename names the current one.
    -- pi exits on an empty `--name`.
    local name = vim.trim(arg)
    local on_created
    if name ~= "" then
        on_created = function()
            self:_write_rename_notice(name)
        end
    end
    cut_parent_link(self)
    -- The agents are idle: `_submit_defer_reason` holds `/new` while one
    -- works.
    for _, agent in ipairs(SessionRegistry.children(self)) do
        SessionRegistry.destroy(agent)
    end
    self:new_session({
        on_created = on_created,
        name = name ~= "" and name or nil,
    })
end

--- `/rename`: rename the session to `arg`, or show the usage when empty.
--- @param arg string
function SessionManager:_command_rename(arg)
    if arg == "" then
        self.message_writer:write_message(
            Payloads.text_chunk("Usage: `/rename <new name>`")
        )
        self:_finalize_turn()
        return
    end
    self:_rename_session(arg)
end

--- `/compact [instructions]`: compact the conversation. `arg` is what the
--- summary must focus on, "" for none. The compaction is a turn.
--- @param arg string
function SessionManager:_command_compact(arg)
    self.agent:compact(
        self.session_id --[[@as string]],
        arg ~= "" and arg or nil
    )
end

--- Commands the client runs itself, instead of sending them as a prompt.
---
--- Keyed by the exact command word, which carries the word boundary
--- structurally instead of each entry re-anchoring it: `/newsflash` and
--- `/new/data/f.csv` are prose because neither yields the word `new`.
---
--- `takes_arg = false` rejects any argument, so `/context foo` reaches the
--- provider as prose. For the rest, the command's method decides what an
--- empty argument means.
---
--- `takes_turn` marks a command that needs the session to itself, as a
--- prompt does: it waits for a running turn and for a session
--- (`_submit_defer_reason`). The other commands run at once, in any state.
---
--- `session_ending` marks the commands that end the current session, so
--- running one on text the user did not mean as a command destroys work.
--- Pasted notes, changelogs and transcripts quote them as examples — this
--- repo's own `TODO.md` and `doc/agentic.txt` do. See
--- `_confirm_queued_command`.
---
--- `method` names the `SessionManager` method that runs the command, called
--- with the argument ("" for none).
--- @type table<string, { takes_arg: boolean, session_ending: boolean, takes_turn: boolean, method: string }>
local LOCAL_COMMANDS = {
    new = {
        takes_arg = true,
        session_ending = true,
        takes_turn = false,
        method = "_command_new",
    },
    clear = {
        takes_arg = true,
        session_ending = true,
        takes_turn = false,
        method = "_command_new",
    },
    -- pi's compaction aborts a running turn, and pi rejects a prompt while
    -- one runs.
    compact = {
        takes_arg = true,
        session_ending = false,
        takes_turn = true,
        method = "_command_compact",
    },
    -- ACP providers don't emit context info over the protocol, so this
    -- shows the last known usage_update locally.
    context = {
        takes_arg = false,
        session_ending = false,
        takes_turn = false,
        method = "_display_context_usage",
    },
    rename = {
        takes_arg = true,
        session_ending = false,
        takes_turn = false,
        method = "_command_rename",
    },
    delete = {
        takes_arg = false,
        session_ending = true,
        takes_turn = false,
        method = "_delete_session",
    },
}

--- Read a block's text as a local command word and its argument, or nil when
--- it is not one of them.
---
--- The line shape (and with it the fact that an argument never spans lines) is
--- `PromptBlocks.command`'s, shared with the splitter and the chat highlight.
--- @param text string
--- @return string|nil word
--- @return string arg Empty when the command took none
local function parse_local_command(text)
    local word, arg = PromptBlocks.command(text)
    if not word then
        return nil, ""
    end
    local spec = LOCAL_COMMANDS[word]
    if not spec then
        return nil, ""
    end
    if arg ~= "" and not spec.takes_arg then
        return nil, ""
    end
    return word, arg
end

--- Whether `text` is an immediate command of `commands`: its
--- `PromptBlocks.command` word names an advertised command with `immediate`
--- and is not a key of `LOCAL_COMMANDS`.
--- @param commands agentic.AvailableCommand[]|nil The advertised commands; nil for none
--- @param text string
--- @return boolean
local function is_immediate_command(commands, text)
    local word = PromptBlocks.command(text)
    if not word or LOCAL_COMMANDS[word] then
        return false
    end
    local command = find_command(commands, word)
    return command ~= nil and command.immediate == true
end

--- Run a local command parsed out by `parse_local_command`.
--- @param word string A key of LOCAL_COMMANDS
--- @param arg string
function SessionManager:_run_local_command(word, arg)
    self[LOCAL_COMMANDS[word].method](self, arg)
end

--- @alias agentic.SubmitDeferReason "usage_limited"|"in_flight"|"compacting"|"loading"|"not_ready"|"agents_working"|"moving"

--- Called when a prompt returns to the user: the agent never took it in.
--- @alias agentic.OnReturned fun()

--- The defer reasons that hold a prompt the user sends, each as a phrase.
--- `in_flight` and `usage_limited` hold only the queue's automatic drain:
--- the provider runs a mid-turn prompt as its next turn, and the provider,
--- not the plugin's view of the limit, decides whether the limit still holds.
--- @type table<agentic.SubmitDeferReason, string>
local SUBMIT_HOLDS = {
    loading = "the session is still loading",
    not_ready = "no session yet",
    compacting = "the conversation is being compacted",
    agents_working = "its child agents are working",
    moving = "the session is moving to another directory",
}

--- Why `prompt` cannot go out as a turn of its own right now, or nil if it can.
---
--- `loading`, `not_ready`, `moving` and `compacting` mean the session cannot
--- take a prompt at all. They come first, so a caller that ignores the other reasons
--- still holds for them. `in_flight` sequences automatic sends one block per
--- turn. `usage_limited` holds them until the usage limit's timer fires.
---
--- A local command without `takes_turn` (`LOCAL_COMMANDS`) is never
--- deferred: it needs no provider round-trip, so it runs mid-turn and
--- before a session exists. `/new` and `/clear` end the session's work, so
--- they wait for a running turn, compaction or move (`in_flight`,
--- `compacting`, `moving`)
--- and for a child agent of this session, at any depth (`agents_working`).
--- They do not wait for `loading` or `not_ready`, which can hold forever:
--- they leave a session that never came up.
---
--- An immediate command (`agentic.AvailableCommand`) is never deferred
--- either: the agent runs it at once in any state, and it starts no turn.
--- @param prompt string
--- @return agentic.SubmitDeferReason|nil
function SessionManager:_submit_defer_reason(prompt)
    if is_immediate_command(self._available_commands, prompt) then
        return nil
    end
    local word = parse_local_command(prompt)
    if word and LOCAL_COMMANDS[word].method == "_command_new" then
        local busy = self:_busy_reason()
        if busy == "in_flight" or busy == "compacting" or busy == "moving" then
            return busy
        end
        if agents_work(self) then
            return "agents_working"
        end
        return nil
    end
    if word and not LOCAL_COMMANDS[word].takes_turn then
        return nil
    end
    local busy = self:_busy_reason()
    if busy then
        return busy
    end
    if self.agent.usage_limit:holds_drain() then
        return "usage_limited"
    end
    return nil
end

--- Why a prompt the user sends now must wait, as a phrase, or nil when it can
--- go out: the reasons of `SUBMIT_HOLDS`, and a running turn for a local
--- command with `takes_turn`.
--- @param prompt string
--- @return string|nil cause
function SessionManager:_submit_hold(prompt)
    local reason = self:_submit_defer_reason(prompt)
    if reason == "in_flight" and parse_local_command(prompt) then
        return "a turn is running"
    end
    return SUBMIT_HOLDS[reason]
end

--- Why the session cannot take a turn of its own right now, or nil if it
--- can: `loading` while a load waits for the agent, `not_ready` without a
--- session, `moving` while a move to another directory waits for the
--- agent's run to end, `compacting` while the turn is a manual compaction,
--- `in_flight` while the agent works or holds a prompt not yet taken in.
--- @return "loading"|"not_ready"|"moving"|"compacting"|"in_flight"|nil
function SessionManager:_busy_reason()
    -- session_id is assigned before the load starts the agent, so the
    -- session check below reads clear while the agent opens the session.
    if self._loading then
        return "loading"
    end
    -- A prompt sent now would run in the directory the session leaves.
    if self._move then
        return "moving"
    end
    if not self.session_id then
        return "not_ready"
    end
    if self._compacting then
        return "compacting"
    end
    -- Not is_generating: stop_generation clears that flag before the turn
    -- ends, so a drain gated on it would dispatch into a turn that is still
    -- resolving — and the drain is what keeps one queued block per turn.
    if self:_in_flight() then
        return "in_flight"
    end
    return nil
end

--- Answer a prompt the user submitted: their attention is back on the chat, so
--- the header's idle state clears, last turn's finished todo panel closes, and
--- every chat window in user control follows again. Call it from the user's
--- submit, never from the dispatch path: the automatic queue drains reach that
--- too, and one of them would clear the idle state in the tick it was set, or
--- jump a reader to the bottom.
function SessionManager:on_user_submit()
    self.widget:set_idle(false)
    self.todo_list:close_if_all_completed()
    self.message_writer:resume_follow()
end

--- @class agentic.SessionManager.SubmitOpts
--- @field from_buffer? boolean The caller owns a buffer range and tags it when the submit defers

--- Items of the context panels.
--- @class agentic.SessionManager.PanelContext
--- @field selections agentic.Selection[]
--- @field files string[]
--- @field diagnostics agentic.ui.DiagnosticsList.Diagnostic[]

--- Dispatch a submitted prompt, or report that the gate deferred it.
---
--- A running turn is not a reason to hold a submit. It goes out now as a
--- `steer`: the agent takes it in after the current assistant turn's tool
--- calls. Text that must wait for the next Stop goes in the input's queue,
--- whose drain sends it as a `followUp`, so a run that started first (an
--- agent report) ends before it.
---
--- A local command with `takes_turn` waits for the running turn, because
--- the provider does not queue it.
---
--- A deferred submit stays in the input as a queued region. With
--- `from_buffer` the caller tags its range, otherwise the text is added at the
--- end of the input.
--- @param input_text string
--- @param opts? agentic.SessionManager.SubmitOpts
--- @return boolean dispatched
function SessionManager:_handle_input_submit(input_text, opts)
    opts = opts or {}
    if self:_submit_hold(input_text) then
        if not opts.from_buffer then
            self:_queue_input(input_text)
        end
        return false
    end
    self:_handle_input_submit_inner(input_text, "steer")
    return true
end

--- Add text to the input as a queued paragraph (see
--- `InputDispatch:queue_paragraph`), making the input again when it was wiped.
--- @param text string
--- @param opts { first?: boolean }|nil
--- @return integer|nil mark_id
function SessionManager:_queue_input(text, opts)
    -- Making the input makes its dispatch.
    self.widget:panel_buf("input")
    return self.widget.input_dispatch:queue_paragraph(text, opts)
end

--- Send `text` as a prompt written by `author`, not the user. The prompt sign
--- carries `author`, and the `on_prompt_submit` hook does not run. It
--- carries none of the pending context or title of a user submit, and clears no idle state, todo panel or user control.
--- A prompt the submit gate or the usage limit holds is dropped, not
--- queued.
--- @param author string A key of `Glyphs.AUTHOR`
--- @param text string
--- @return string|nil held_cause Why the prompt was held, as a phrase; nil when sent
function SessionManager:send_from(author, text)
    if self:_submit_defer_reason(text) == "usage_limited" then
        return "the usage limit holds"
    end
    local held_cause = self:_submit_hold(text)
    if not held_cause then
        self:_send_user_prompt(text, "followUp", {}, {}, nil, author)
    end
    return held_cause
end

--- Working directory of the agent session.
--- @return string
function SessionManager:cwd()
    return self._cwd
end

--- Supersede the current session generation, so callbacks still in flight for
--- the outgoing one are refused.
---
--- Resetting the turn state belongs here rather than in `_cancel_session`:
--- every epoch bump strands the outgoing session's turn, whose `idle` no
--- longer arrives, and the prompts it had not taken in, which go back to the
--- input. A load or a fork leaves `_cancel_session` unrun.
--- The same holds for the loading flag of a load the refused callback would
--- have ended, and for `is_generating` and the step line, which the refused
--- callbacks would have cleared. The usage limit is the provider account's,
--- and stays.
function SessionManager:_advance_session_epoch()
    self._session_epoch = self._session_epoch + 1
    self.tail_lines:clear_step()
    -- Its turn would start in the outgoing session.
    self._report_due = false
    self:_reset_turn_state()
    self:_set_generating(false)
    self._loading = false
    local move = self._move
    self._move = nil
    if move then
        self:_abandon_move(move, "the session went on to another conversation.")
    end
end

--- Set the turn state to idle: forget the agent's foreground work, a
--- running `/compact` and the prompts it took in. Return the prompts it
--- has not taken in.
function SessionManager:_reset_turn_state()
    self._foreground = "idle"
    self._compacting = nil
    self._taken = {}
    local untaken = self._untaken
    self._untaken = {}
    self:_untaken_changed()
    -- Newest first: each goes on top of the input, so the oldest ends on top.
    for i = #untaken, 1, -1 do
        if untaken[i].on_returned then
            untaken[i].on_returned()
        end
    end
end

--- Stop the running turn without ending the session. Safe when nothing is
--- running. The open calls of the agent, which the turn's cancel also
--- stops, are marked `interrupted`, for when they fail.
---
--- Leaves the turn state alone: the cancelled turn still ends `idle`, and
--- each prompt not taken in still fails. Clearing it here would report the
--- session idle while the old turn is still resolving, so the queue would
--- drain into it.
function SessionManager:stop_generation()
    if not self.session_id then
        return
    end
    self.message_writer:stamp_open_calls("interrupted")
    self.agent:stop_generation(self.session_id)
    permissions(self):cancel_requests(self._permission_owner)
    self:_set_generating(false)
end

--- Resolve this session's open and queued permission requests unanswered.
--- The requests of other sessions that share its permission manager stay.
function SessionManager:cancel_permission_requests()
    permissions(self):cancel_requests(self._permission_owner)
end

--- Delete the automatic "continue" from the input while it is still queued
--- and unedited.
function SessionManager:_withdraw_auto_continue()
    if self._continue_mark then
        self.widget.input_dispatch:delete_queued_region(
            self._continue_mark,
            "continue"
        )
        self._continue_mark = nil
    end
end

--- Drop the rest of the queue once the session is deleted: a block queued
--- against a deleted session has no destination left. Warning about work left
--- undone beats inventing somewhere to send it.
function SessionManager:_truncate_queue()
    local count = self.widget.input_dispatch:queued_block_count()
    if count == 0 then
        return
    end
    self.widget.input_dispatch:cancel_queue()
    self._continue_mark = nil
    self.message_writer:write_error_action(
        string.format(
            "/delete: %d queued block(s) left as draft, unsent.",
            count
        )
    )
end

--- Confirm a session-ending command that reached the queue behind other
--- content, and report whether to run it.
---
--- A submit's own first block is unambiguous — there the user typed the
--- command *as* the message — so it runs without a confirm, also when the
--- session held it in the queue (`InputDispatch:head_is_submitted`).
--- Behind other content is the signature of pasted data instead: a note or
--- transcript that quotes `/new` runs it. Declining drops every tag, leaving
--- all remaining text as draft, because text that turned out to be data wants
--- editing rather than dispatching.
---
--- Blocking rather than scheduled: a caller acts on the returned verdict,
--- which an answer arriving a tick later cannot supply. The wait is not inert — vim
--- keeps running scheduled callbacks and timers while a dialog is open — so
--- the drain guards itself against being re-entered across this call.
--- @param text string
--- @return boolean run
function SessionManager:_confirm_queued_command(text)
    local word = parse_local_command(text)
    local spec = word and LOCAL_COMMANDS[word]
    if
        not (spec and spec.session_ending)
        or self.widget.input_dispatch:head_is_submitted()
    then
        return true
    end
    local count = self.widget.input_dispatch:queued_block_count()
    local choice = vim.fn.confirm( -- no nvim_* equivalent
        string.format(
            "Run /%s? It is the first of %d queued block(s).",
            word,
            count
        ),
        "&Yes\n&No",
        2
    )
    if choice == 1 then
        return true
    end
    self.widget.input_dispatch:cancel_queue()
    self._continue_mark = nil
    self.message_writer:write_error_action(
        string.format(
            "/%s declined — %d queued block(s) left as draft.",
            word,
            count
        )
    )
    return false
end

--- Dispatch the queue's next block as a new turn.
---
--- Re-checks the gate itself, so overlapping conditions (a usage-limit lift
--- during a turn) need no per-case guard at any
--- call site. Reads the block before consuming it, so a still-gated drain
--- leaves it tagged and visible rather than eating it, and dispatches what the
--- consume actually took — the block read first is only a candidate.
---
--- Non-reentrant. The confirm below waits for a keypress without stopping the
--- event loop, so a drain edge landing in that window would otherwise take the
--- same unconsumed block and dispatch it twice.
---
--- Waits for every immediate command sent to be answered: the next block
--- goes after the command, picker included.
--- @return boolean dispatched
function SessionManager:_drain_queue()
    if self._draining_queue or self._commands_pending > 0 then
        return false
    end
    local candidate = self.widget.input_dispatch:next_queued_block()
    if not candidate then
        return false
    end
    if self:_submit_defer_reason(candidate.text) then
        return false
    end
    -- Held only across the confirm and the consume: a dispatch can error, and
    -- a flag still set afterwards would wedge every later drain.
    self._draining_queue = true
    local run = self:_confirm_queued_command(candidate.text)
    --- @type agentic.utils.PromptBlocks.Block|nil
    local block
    -- A destroy can also have run while the dialog was open.
    if run and not self.destroyed then
        block = self.widget.input_dispatch:consume_queued_block()
    end
    self._draining_queue = false

    if not block then
        return false
    end
    self:_handle_input_submit_inner(block.text, "followUp")
    return true
end

--- Send `text`, an immediate command, to the agent outside the turns. When
--- the agent answers in the same conversation, a notice titled with the
--- command line goes in the chat, with a transport or RPC error as its detail. An error in the
--- command's handler is not the detail: the agent reports it itself.
--- @param text string
--- @param on_done fun() Called when the agent has answered, unless the session was destroyed first
function SessionManager:_send_immediate_command(text, on_done)
    local word = PromptBlocks.command(text) --[[@as string]]
    local epoch = self._session_epoch
    self._commands_pending = self._commands_pending + 1
    self.agent:send_command(
        self.session_id --[[@as string]],
        text,
        function(err)
            self._commands_pending = self._commands_pending - 1
            if self.destroyed then
                return
            end
            -- The notice belongs to the conversation the command ran in.
            if epoch ~= self._session_epoch then
                on_done()
                return
            end
            self.message_writer:write_notice({
                glyph = Glyphs.COMMAND[word] or Glyphs.COMMAND_DEFAULT,
                title = vim.trim(text),
                detail = err and err.message,
                mid_turn = self:_turn_open(),
            })
            on_done()
        end
    )
end

--- Dispatch one block: a local command, an immediate command, or one turn
--- to the provider.
---
--- Blocks arrive one at a time (the submit's first from
--- `_handle_input_submit`, the rest from `_drain_queue`), so what used to
--- happen once per submit happens on the first *prose* block instead: the
--- session title and the context panels. A command is
--- not a message about the work, and any text block ahead of one shadows it.
--- @param input_text string
--- @param delivery agentic.AgentClient.Delivery
function SessionManager:_handle_input_submit_inner(input_text, delivery)
    -- The gate cannot hold the next block behind an immediate command or a
    -- local command without `takes_turn`: both are exempt from it, and
    -- neither reaches a Stop for the drain to run at. So the sequence
    -- continues from here — after each local command, and from the agent's
    -- answer to an immediate one. A local command that starts a turn, such
    -- as `/compact`, makes the drain wait for that turn's end.
    --
    -- Scheduled rather than called outright: after a synchronous local
    -- command, the submit that dispatched it has not deleted its own lines
    -- yet, and consuming the next block edits the rows it is about to delete
    -- by number. For the agent's answer the schedule does no harm.
    local function dispatch_next()
        vim.schedule(function()
            if self.destroyed then
                return
            end
            self:_drain_queue()
        end)
    end

    if is_immediate_command(self._available_commands, input_text) then
        self:_send_immediate_command(input_text, dispatch_next)
        return
    end

    local word, arg = parse_local_command(input_text)
    if word then
        self:_run_local_command(word, arg)
        dispatch_next()
        return
    end

    --- @type agentic.Content[]
    local prompt = {}

    -- The splitter's line shape, so a block dispatches as what it was split
    -- as, and text that never went through the splitter (`Agentic.send_prompt`)
    -- classifies the same way.
    local is_command = PromptBlocks.command(input_text) ~= nil

    --- @type agentic.SessionManager.PanelContext
    local consumed = { selections = {}, files = {}, diagnostics = {} }

    if not is_command then
        if not self._first_prompt then
            self._first_prompt = input_text
            self:_show_title()
            notify_parent(self)
        end
    end

    -- The attachments (selected code, files, diagnostics) go BEFORE the user
    -- text for regular messages, as `Attachments` elements. For slash
    -- commands (/compact, /model, etc.) they are omitted entirely:
    -- `PiClient` joins all text blocks into one message, and pi expands a
    -- command only at the message's start, so any preceding text would
    -- shadow the command.
    --- @type string[]
    local attachments = {}

    if not is_command and not self.code_selection:is_empty() then
        consumed.selections = self.code_selection:take() --[[@as agentic.Selection[] ]]
        for _, selection in ipairs(consumed.selections) do
            if #selection.lines > 0 then
                table.insert(attachments, Attachments.selection(selection))
            end
        end
    end

    if not is_command and not self.file_list:is_empty() then
        consumed.files = self.file_list:take() --[[@as string[] ]]
        for _, file_path in ipairs(consumed.files) do
            local content = Payloads.create_file_content(file_path)
            if content.type == "text" then
                table.insert(attachments, content.text)
            else
                table.insert(attachments, Attachments.file(file_path))
                table.insert(prompt, content)
            end
        end
    end

    if not is_command and not self.diagnostics_list:is_empty() then
        consumed.diagnostics = self.diagnostics_list:take() --[[@as agentic.ui.DiagnosticsList.Diagnostic[] ]]
        for _, diagnostic in ipairs(consumed.diagnostics) do
            table.insert(attachments, Attachments.diagnostic(diagnostic))
        end
    end

    for _, text in ipairs(attachments) do
        table.insert(prompt, { type = "text", text = text })
    end

    -- The rows come from the parse of the sent elements, so the chat shows
    -- what the message holds.
    local extra_lines = AttachmentRows.rows(
        Attachments.parse(table.concat(attachments, "\n\n")).items,
        Config.windows.wrap_width,
        self._cwd
    )

    self:_send_user_prompt(input_text, delivery, prompt, extra_lines, function()
        Recovery.return_as_draft(self, input_text, consumed)
    end)
end

--- A prompt sent to the agent, from its send until its turn ends.
--- @class agentic.SessionManager.SentPrompt
--- @field input_text string
--- @field extra_lines string[] Display-only lines below the prompt in the chat
--- @field author? string Who wrote the prompt, a key of `Glyphs.AUTHOR`; nil for the user
--- @field payload agentic.PromptPayload Its payload in the chat
--- @field on_returned? agentic.OnReturned Called when the turn returns the prompt
--- @field delivery agentic.AgentClient.Delivery

--- Send the user's prompt as a turn: `input_text` after the `prompt` blocks
--- assembled so far. Once the agent takes it in, it shows in the chat with
--- `extra_lines` below it.
--- @param input_text string
--- @param delivery agentic.AgentClient.Delivery
--- @param prompt agentic.Content[] Blocks to send ahead of the text. The text block is appended to it
--- @param extra_lines string[] Display-only lines below the prompt in the chat
--- @param on_returned agentic.OnReturned|nil Called when the turn returns the prompt
--- @param author string|nil Who wrote the prompt, a key of `Glyphs.AUTHOR`; nil for the user, the only author the `on_prompt_submit` hook runs for
function SessionManager:_send_user_prompt(
    input_text,
    delivery,
    prompt,
    extra_lines,
    on_returned,
    author
)
    table.insert(prompt, {
        type = "text",
        text = input_text,
    })

    if not author then
        P.invoke_hook("on_prompt_submit", {
            prompt = input_text,
            session_id = self.session_id,
        })
    end

    self:_dispatch_turn(prompt, {
        input_text = input_text,
        extra_lines = extra_lines,
        author = author,
        on_returned = on_returned,
        delivery = delivery,
        payload = { text = input_text },
    })
end

--- Send an assembled prompt and hold it as not yet taken in until the agent
--- takes it in (`_on_prompt_taken`).
---
--- A prompt the agent fails before taking it in goes back through its
--- `on_returned` (`"untaken"`), with the error written to the chat unless a
--- cancel ended it. A prompt that a move cancelled waits for the move
--- instead (`Move.resend`).
--- @param prompt agentic.Content[]
--- @param sent agentic.SessionManager.SentPrompt
function SessionManager:_dispatch_turn(prompt, sent)
    table.insert(self._untaken, sent)
    self:_untaken_changed()

    self.agent:send_prompt(
        self.session_id,
        prompt,
        sent.delivery,
        function(_answer, err)
            -- Once taken in, the prompt's turn reports its own outcome. A prompt
            -- `_reset_turn_state` returned is no longer held.
            if self.destroyed or not err or not self:_drop_untaken(sent) then
                return
            end
            local cancelled = err.code
                == AgentClient.ERROR_CODES.REQUEST_CANCELLED
            if cancelled and self._move then
                table.insert(
                    self._move.resend,
                    { prompt = prompt, sent = sent }
                )
                self:_continue_move()
                return
            end
            if not cancelled then
                self.message_writer:write_error_message(err)
                if not self:_turn_open() then
                    self.message_writer:finalize_turn()
                end
            end
            if sent.on_returned then
                sent.on_returned()
            end
            -- The idle signals the turn's end held back for this prompt. A cancel
            -- fails the prompts not taken in around the turn's `idle`.
            if not self:_in_flight() then
                self:_set_generating(false)
                self:_notify_attention(true)
                if self.parent_id and not cancelled then
                    self:_report_to_parent(err.message or "The prompt failed.")
                end
            end
        end
    )
end

--- Remove `sent` from the prompts not yet taken in.
--- @param sent agentic.SessionManager.SentPrompt
--- @return boolean removed False when it was not held
function SessionManager:_drop_untaken(sent)
    for i, held in ipairs(self._untaken) do
        if held == sent then
            table.remove(self._untaken, i)
            self:_untaken_changed()
            return true
        end
    end
    return false
end

--- Show the prompts not yet taken in below the chat, and sync the chat's
--- `modified` flag and waiting state.
function SessionManager:_untaken_changed()
    --- @type agentic.ui.TailLines.Prompt[]
    local prompts = {}
    for _, sent in ipairs(self._untaken) do
        table.insert(prompts, {
            sign = MessageWriter.prompt_sign(sent.input_text, sent.author),
            text = sent.input_text,
        })
    end
    self.tail_lines:show_prompts(prompts)
    self:_sync_modified()
    self:_sync_waiting()
    notify_parent(self)
end

--- Take the oldest prompt not yet taken in as taken, and write it to the
--- chat. A no-op when none is held.
--- @param entry_backed boolean pi wrote a user entry for the prompt (`agentic.PromptPayload`)
function SessionManager:_on_prompt_taken(entry_backed)
    local sent = table.remove(self._untaken, 1)
    if not sent then
        return
    end
    table.insert(self._taken, sent)
    self:_untaken_changed()
    sent.payload.entry_backed = entry_backed
    self.message_writer:write_user_prompt(
        sent.input_text,
        sent.extra_lines,
        sent.author,
        sent.payload
    )
end

--- Apply a change of the agent's foreground work. An `idle` ends the turn
--- running, if one runs; an `idle` while idle is a snapshot and ends nothing.
--- A turn start clears a due report: the report starts that turn.
--- `notify_parent` runs after `_end_turn`, so a report is already due when
--- the parent reads `_own_work_pending`. A move that waits for the turn's
--- end goes on.
--- @param state agentic.AgentClient.TurnState
function SessionManager:_on_turn_state(state)
    local was = self._foreground
    local was_compacting = self._compacting == true
    self._foreground = state.state
    self._compacting = state.compaction or nil
    local changed = (was == "idle") ~= (state.state == "idle")
    if changed and was == "idle" then
        self._report_due = false
    end
    self:_sync_waiting()
    self:_sync_modified()
    if state.state ~= "idle" then
        self:_set_generating(true)
    elseif was ~= "idle" then
        self:_end_turn(state, was_compacting)
    end
    if changed then
        notify_parent(self)
    end
    self:_continue_move()
end

--- End the turn `state` reports `idle`: per-turn state reset, error
--- dispatch, finalization, attention notification, the report to the
--- parent of a child agent whose pi process exited, hooks, a chat reload
--- `:e` asked for during the turn, and queue drain. The turn's prompt is the
--- oldest taken in; work no prompt started has none.
--- @param state agentic.AgentClient.TurnState
--- @param compaction boolean The turn was a manual compaction
function SessionManager:_end_turn(state, compaction)
    table.remove(self._taken, 1)
    local err = state.error

    -- A turn that ends with another prompt still to run still owes the
    -- reader its own boundary: the usage footer, the separator and the
    -- per-turn writer flags, which corrupt the next turn if they carry into
    -- it. What it does not owe is the signals that say the session went idle,
    -- since the next turn is about to run.
    local busy = state.more or #self._untaken > 0

    self:_set_generating(busy)

    if not err then
        -- A turn that started before another session's hit says nothing
        -- about the limit.
        if not self.agent.usage_limit:is_held() then
            self.agent.usage_limit:clear_attempts()
        end
        Recovery.surface_unexpected_response(self, state)
    else
        local error_type, reset_epoch =
            self.message_writer:write_error_message(err)
        if error_type == "usage_limit" then
            local limit = self.agent.usage_limit
            if reset_epoch then
                limit:hold(reset_epoch)
            end
            -- A manual compaction leaves no reply to continue.
            if not compaction and reset_epoch then
                Recovery.offer_auto_continue(self, limit)
            end
        end
    end

    -- A turn without a stop reason ends as a normal Stop.
    local stop_reason = err and "error" or state.stop_reason or "end_turn"
    if stop_reason ~= "end_turn" then
        self:_end_open_tool_calls(
            CanonicalToolCall.stop_reason_word(stop_reason)
        )
    end

    self:_finalize_turn(state.usage)

    if not busy then
        self:_notify_attention(true)
        if
            self.parent_id
            and err
            and err.code == AgentClient.ERROR_CODES.TRANSPORT_ERROR
        then
            self:_report_to_parent(err.message)
        end
    end

    P.invoke_hook("on_response_complete", {
        session_id = self.session_id,
        success = err == nil,
        error = err,
    })

    if self._reload_due and not busy then
        self:_render_session()
    end

    if stop_reason == "end_turn" and not busy then
        -- Only a normal Stop. `cancelled` is <C-c>, where the user is
        -- asking a question rather than queueing the next task; `error` and
        -- `max_tokens` left the work unfinished, and launching a follow-up
        -- onto a truncated state is wrong.
        -- Deferred prompts stay visible in the input buffer meanwhile.
        self:_drain_queue()
    end
end

--- Make the just-created agent session `session_id` this session's: take its
--- id and name, announce the change, and apply and show the model and
--- thought level options of `response`.
--- @param session_id string
--- @param response table The `create_session` result
function SessionManager:_adopt_session(session_id, response)
    self.session_id = session_id
    -- Before `on_created`, which can read it.
    self:_show_name(self.agent:name(session_id))
    self:_session_changed(session_id)
    self:_apply_session_options(response)
    self:render_info()
end

--- Name the session's buffers after the pi session `session_id`, and fire
--- `AgenticSessionChanged` for it.
--- @param session_id string
function SessionManager:_session_changed(session_id)
    self.widget:rename_buffers(session_id)
    vim.api.nvim_exec_autocmds("User", {
        pattern = "AgenticSessionChanged",
        data = { session_id = session_id },
    })
end

--- Create a new agent session: first cancel the current session and keep
--- its selected model. A child agent keeps its cwd, and its model and
--- thinking level go on the pi command line. The first call reports its
--- result to `Opts.on_ready`.
--- @param opts {keep_cwd?: boolean, on_created?: fun(), name?: string}|nil `keep_cwd` keeps the session's working directory instead of taking the editor cwd. `name` names the new session
function SessionManager:new_session(opts)
    opts = opts or {}
    local on_created = opts.on_created

    -- Read before the cancel below clears the config options.
    local create_opts = self.parent_id
            and agent_create_opts(self._agent_opts, self.config_options)
        or {}
    create_opts.name = opts.name
    -- The buffers take the new session's name at once: a name lets `:w`
    -- reach the input's submit, and keeps `:edit` from reusing the chat.
    create_opts.session_id = self._new_session_id or SessionId.new()
    self._new_session_id = nil
    -- Preserve the user-selected model across /new and /clear. The provider's
    -- session/new response carries its default configOptions, which would
    -- otherwise revert the model to the provider default.
    local preserved_model
    -- A child agent's model goes on the pi command line.
    if not self.parent_id then
        preserved_model = self.config_options:current_model_id()
    end
    -- The "continue" refers to the conversation that hit the usage limit.
    -- Scheduled: a `/new` sent from the input runs before its submit
    -- deletes the sent rows, by number.
    vim.schedule(function()
        if not self.destroyed then
            self:_withdraw_auto_continue()
        end
    end)
    self:_cancel_session()

    local handlers = self:_build_handlers()

    -- Capture epoch so the callback can detect if a load (or another
    -- new_session) superseded this create while the RPC was in flight.
    self:_advance_session_epoch()
    local epoch = self._session_epoch
    self.tail_lines:show_step("starting session")

    if not (opts.keep_cwd or self.parent_id) then
        self:_set_cwd(vim.fn.getcwd())
    end
    self:_leave_deleted_cwd()
    self.widget:rename_buffers(create_opts.session_id)
    -- Answers the first create only, however it ends.
    local on_ready = self._on_ready or function() end
    self._on_ready = nil
    self.agent:create_session(self._cwd, handlers, function(response, err)
        -- This SessionManager may have been destroyed (for example the
        -- unused session a resume replaces) while session/new was in flight.
        -- Its agent and widget are gone but the callback closure still holds
        -- a reference to self.
        -- Continuing would fall through to _apply_session_options etc. on
        -- wiped buffers.
        if self.destroyed then
            if response and response.sessionId and self.agent then
                self.agent:unsubscribe(response.sessionId)
            end
            on_ready("The session was closed.")
            return
        end

        -- A superseded create leaves the step of what superseded it.
        if epoch == self._session_epoch then
            self.tail_lines:clear_step()
        end

        if err or not response then
            -- no log here, already logged in create_session
            self.session_id = nil
            on_ready(err and err.message or "The session was not created.")
            return
        end

        -- A load or another new_session superseded this create while it was
        -- in flight.
        if epoch ~= self._session_epoch then
            self.agent:unsubscribe(response.sessionId)
            on_ready("Another session replaced it.")
            return
        end

        self:_adopt_session(response.sessionId, response)

        if preserved_model then
            self.config_options:set_pending_initial_model(preserved_model)
        end

        -- Defer to avoid fast event context issues
        vim.schedule(function()
            local welcome_message = SessionManager._generate_welcome_header(
                self.agent.provider_config.name,
                self.session_id
            )
            self.message_writer:write_message(
                Payloads.text_chunk(welcome_message)
            )
            -- The switch to preserved_model announces itself.
            self:announce_model_loaded(self.config_options:current_model_id())

            if on_created then
                on_created()
            end
            -- After the model is in place.
            if not self.destroyed and epoch == self._session_epoch then
                self:_on_session_ready()
            end
            on_ready(self.destroyed and "The session was closed." or nil)

            self:_drain_queue()
        end)
    end, create_opts)
end

--- Load the pi session `session_id`: start pi on it, then render the active
--- branch of its entries. pi restores the session's model and thinking
--- level. When pi cannot open the session, an empty session starts in the
--- same working directory. When `cwd` no longer exists, the session continues
--- as a fork of `file` in the editor's cwd.
--- @param session_id string
--- @param cwd string|nil Working directory of the session; nil takes the editor's
--- @param file string|nil Path of the session's saved file, which pi then opens instead of looking up `session_id`
function SessionManager:load_acp_session(session_id, cwd, file)
    self:_do_load_acp_session(session_id, cwd, { file = file })
end

--- Take the editor's cwd as the session's working directory when the
--- session's own directory no longer exists: the agent process cannot start
--- in it. Notifies the change.
function SessionManager:_leave_deleted_cwd()
    if vim.fn.isdirectory(self._cwd) == 1 then
        return
    end
    local cwd = vim.fn.getcwd()
    Logger.notify(
        string.format(
            "The session's directory %s no longer exists. The session now runs in %s",
            self._cwd,
            cwd
        ),
        vim.log.levels.WARN
    )
    self:_set_cwd(cwd)
end

--- Set the session cwd to the canonical form of `cwd`. File search in the
--- session's buffers and views then starts at it, and the panels are
--- rendered again with paths relative to it. Text already in the chat does
--- not change.
--- @param cwd string absolute
function SessionManager:_set_cwd(cwd)
    self._cwd = FileSystem.canonical_path(cwd)
    self.widget:apply_cwd()
    for _, view in pairs(self._views) do
        if vim.api.nvim_buf_is_valid(view.bufnr) then
            BufHelpers.set_search_dir(view.bufnr, self._cwd)
        end
    end
    self.file_list:render()
    self.code_selection:render()
    self.diagnostics_list:render()
    self.file_activity:render()
end

--- The live buffer of this session for the part of its name: the chat or a
--- panel. Makes nothing.
--- @param part string|nil
--- @return integer|nil bufnr Nil while that buffer does not exist
function SessionManager:buf_of(part)
    local bufnr = self.widget.buf_nrs[part or "agent"]
    return bufnr and vim.api.nvim_buf_is_valid(bufnr) and bufnr or nil
end

--- Like `buf_of`, but makes the buffer when it does not exist: a wiped
--- panel.
--- @param part string|nil
--- @return integer|nil bufnr Nil once the widget is destroyed
function SessionManager:open_buf(part)
    if part then
        return self.widget:panel_buf(
            part --[[@as agentic.ui.ChatWidget.StackPanel]]
        )
    end
    return self:buf_of()
end

--- Internal: start pi on the session `session_id`, then render its
--- transcript.
--- @param session_id string
--- @param cwd string|nil See `load_acp_session`
--- @param opts {keep_parent?: boolean, file?: string}|nil `keep_parent` keeps a child agent its parent's, as a restart does; else the load makes it an ordinary chat. `file` as in `load_acp_session`
function SessionManager:_do_load_acp_session(session_id, cwd, opts)
    opts = opts or {}
    --- @type agentic.AgentClient.LoadOpts
    local load_opts = { file = opts.file }
    if opts.keep_parent and self.parent_id then
        load_opts.parent_session_id = self._agent_opts.parent_session_id
    else
        cut_parent_link(self)
    end
    -- The loading flag stops the constructor's deferred new_session, the
    -- epoch rejects an in-flight one.
    self:_advance_session_epoch()
    self._loading = true
    local epoch = self._session_epoch

    if self.session_id then
        self.agent:unsubscribe(self.session_id)
    end
    self:_reset_conversation()

    self.tail_lines:show_step("loading session")

    self.session_id = session_id
    local session_cwd = cwd or vim.fn.getcwd()
    if opts.file and vim.fn.isdirectory(session_cwd) == 0 then
        self:_set_cwd(vim.fn.getcwd())
        self:_session_changed(session_id)
        self:_continue_in(self._cwd, session_id, opts.file, epoch, {
            parent_session_id = load_opts.parent_session_id,
            reason = string.format(
                "Directory %s no longer exists",
                session_cwd
            ),
            after_render = function()
                self:_announce_resume()
            end,
            on_failed = function()
                self:_new_session_after_failed_load()
            end,
        })
        return
    end
    self:_set_cwd(session_cwd)
    self:_leave_deleted_cwd()
    self:_session_changed(session_id)

    self.agent:load_session(
        session_id,
        self._cwd,
        load_opts,
        self:_build_handlers(),
        function(result, err)
            -- `/new` (exempt from the load gate) or a destroy superseded this
            -- load: the session belongs to them now. An error has already
            -- unsubscribed the loaded id.
            if self.destroyed or epoch ~= self._session_epoch then
                if not err then
                    self.agent:unsubscribe(session_id)
                end
                return
            end
            if err then
                self._loading = false
                Logger.notify(
                    string.format(
                        "Could not open session %s: %s",
                        session_id:sub(1, 8),
                        err.message or "Unknown error"
                    ),
                    vim.log.levels.WARN
                )
                self:_new_session_after_failed_load()
                return
            end

            -- The options the agent returned with the load, so they hold the
            -- loaded session's model rather than stale state from a
            -- pre-switch session.
            if result then
                self:_apply_session_options(result)
                self:render_info()
            end
            self:_show_name(self.agent:name(session_id))

            self:_show_transcript(epoch, function()
                self:_announce_resume()
            end)
        end
    )
end

--- Write the resume notice of the session into the chat and announce its
--- model.
function SessionManager:_announce_resume()
    self.message_writer:write_notice({
        glyph = Glyphs.RESUME,
        title = self.session_id:sub(1, 8),
        body = {
            string.format(
                "Provider: **%s**",
                self.agent.provider_config.name or self.agent.provider_name
            ),
        },
    })
    self:announce_model_loaded(self.config_options:current_model_id())
end

--- How `_continue_in` goes on.
--- @class agentic.SessionManager.ContinueOpts
--- @field parent_session_id? string The parent agent's session id, for a child agent's session
--- @field reason? string Why the session continues elsewhere, as a clause; one message gives it with the fork's id. Nil gives no message
--- @field after_render fun() Called once the fork's transcript is rendered
--- @field on_failed fun() Called when pi cannot fork, after the load ends

--- Continue the saved session `session_id` in `cwd`, in a new pi process,
--- as a fork of its file, which holds the whole conversation: pi cannot
--- change the cwd of a running process. The fork becomes this chat's session.
--- The caller has started the load (`_loading`, `_session_epoch`).
--- @param cwd string
--- @param session_id string
--- @param file string Path of the session's saved file
--- @param epoch integer The `_session_epoch` of the load
--- @param opts agentic.SessionManager.ContinueOpts
function SessionManager:_continue_in(cwd, session_id, file, epoch, opts)
    self:_set_cwd(cwd)
    self.agent:create_session(
        self._cwd,
        self:_build_handlers(),
        function(response, err)
            if self.destroyed or epoch ~= self._session_epoch then
                if response then
                    self.agent:unsubscribe(response.sessionId)
                end
                return
            end
            -- `create_session` has notified the error.
            if err or not response then
                self._loading = false
                opts.on_failed()
                return
            end
            local fork_id = response.sessionId
            self:_adopt_session(fork_id, response)
            if opts.reason then
                Logger.notify(
                    string.format(
                        "%s; continued as fork %s in %s",
                        opts.reason,
                        fork_id:sub(1, 8),
                        self._cwd
                    ),
                    vim.log.levels.INFO
                )
            end
            self:_show_transcript(epoch, opts.after_render, session_id)
        end,
        { fork_from = file, parent_session_id = opts.parent_session_id }
    )
end

--- Render the transcript of the running pi session: a link to the session
--- it was forked from, then the active branch. Then call `after_render`, end
--- the load, make the session ready and drain the queue. When pi cannot give
--- its entries, the chat gets no transcript. Does nothing when the session
--- has moved on from `epoch`.
--- @param epoch integer The `_session_epoch` of the load or fork
--- @param after_render fun()
--- @param known_parent string|nil The session it was forked from, when known: pi may not have written a new fork's file yet
function SessionManager:_show_transcript(epoch, after_render, known_parent)
    local session_id = self.session_id --[[@as string]]
    local parent_id = known_parent
    --- @type { entries: table[], leaf_id: string|nil, line: string|nil }|nil
    local transcript
    local pending = known_parent and 1 or 2

    local function render()
        pending = pending - 1
        if pending > 0 or self.destroyed or epoch ~= self._session_epoch then
            return
        end
        self._loading = false
        self.tail_lines:clear_step()
        if parent_id then
            local parent = SessionRegistry.session_for_acp_id(parent_id)
            self.message_writer:write_fork_link({
                session_id = parent_id,
                title = parent and parent._name or PiAgents.short_id(parent_id),
            })
        end
        if transcript then
            self:_write_transcript(
                transcript.entries,
                transcript.leaf_id,
                transcript.line
            )
        end
        after_render()
        self:_on_session_ready()
        self:_drain_queue()
    end

    if not known_parent then
        self.agent:get_parent_session(session_id, self._cwd, function(id, err)
            if err then
                Logger.debug("No parent session of", session_id, err.message)
            end
            parent_id = id
            render()
        end)
    end
    self.agent:get_entries(
        session_id,
        nil,
        function(entries, leaf_id, line, err)
            if entries then
                transcript = {
                    entries = entries,
                    leaf_id = leaf_id,
                    line = line,
                }
            elseif not self.destroyed and epoch == self._session_epoch then
                Logger.notify(
                    "Could not read the session: "
                        .. (err and err.message or "unknown error"),
                    vim.log.levels.WARN
                )
            end
            render()
        end
    )
end

--- Fallback when pi cannot open a loaded session: leave the queue as draft
--- and start an empty session in the same working directory.
function SessionManager:_new_session_after_failed_load()
    -- Keeps `new_session` from sending `session/cancel` for the failed id.
    self.session_id = nil
    -- Queued for the conversation that failed to load, not for an empty
    -- agent.
    self.widget.input_dispatch:cancel_queue()
    self:new_session({ keep_cwd = true })
end

--- Wipe the conversation out of the chat panels: their text, the region signs
--- over it, and the tool call trackers whose extmarks address rows in it.
---
--- The one place those three come apart safely. Clearing the text alone leaves
--- every extmark collapsed on row 0, where a stale tracker resolves to the top
--- of the next conversation.
---
--- The run clocks of its calls go too: no update ends them now.
function SessionManager:clear_chat()
    self:_stop_output_tails(false)
    self.widget:clear()
    self.message_writer:reset()
    self._held_tool_call_updates = {}
    if self._run_clocks then
        self._run_clocks:clear()
    end
end

--- Return the session to an empty conversation with no agent session. Sends
--- nothing to the provider. With a session, also clears the chat, the
--- context panels, the config options and the file tally, and ends a
--- running turn. Without one, keeps the context the user
--- added before the first session. Leaves the load gate as it is.
--- @param keep_context boolean|nil Keep the context panels, which the user filled for the next prompt of the same conversation, as when it moves to another directory
function SessionManager:_reset_conversation(keep_context)
    if self.session_id then
        self:clear_chat()
        self.todo_list:clear()
        if not keep_context then
            self.file_list:clear()
            self.code_selection:clear()
            self.diagnostics_list:clear()
        end
        self.config_options:clear()
        -- The tally belongs to the conversation. A load records the
        -- incoming one as it renders the transcript.
        self.file_activity:clear()

        -- Tearing down a live session ends any in-flight turn. Reset the
        -- generating flag so a reset mid-turn doesn't leave is_generating
        -- stale-true. Only reachable with a session — is_generating is set
        -- true only after the session is ready.
        self:_set_generating(false)
    end

    self.session_id = nil
    permissions(self):cancel_requests(self._permission_owner)
    self:_set_available_commands({})
    self._held_tool_call_updates = {}
    self._reload_due = nil

    self:_sync_modified()
    self.widget:set_chat_title(nil)
    self.widget:set_idle(false)
    self._usage = nil
    self._name = nil
    self._first_prompt = nil
    self:_update_chat_header()
    self:render_info()
end

--- Cancel the agent session on the provider and reset the conversation like
--- `_reset_conversation`.
function SessionManager:_cancel_session()
    if self.session_id then
        self.agent:cancel_session(self.session_id)
    end
    self:_reset_conversation()
end

function SessionManager:add_selection_or_file_to_session()
    local added_selection = self:add_selection_to_session()

    if not added_selection then
        self:add_file_to_session()
    end
end

function SessionManager:add_selection_to_session()
    local selection = self.code_selection.get_selected_text()

    if selection then
        self.code_selection:add(selection)
        return true
    end

    return false
end

--- @param buf number|string|nil Buffer number or path, if nil the current buffer is used or `0`
function SessionManager:add_file_to_session(buf)
    local bufnr = buf and vim.fn.bufnr(buf) or 0
    local buf_path = vim.api.nvim_buf_get_name(bufnr)

    return self.file_list:add(buf_path)
end

--- Add diagnostics at the current cursor line to context
--- @param bufnr integer|nil Buffer number to get diagnostics from, defaults to current buffer
--- @return integer count Number of diagnostics added
function SessionManager:add_current_line_diagnostics_to_context(bufnr)
    bufnr = bufnr or vim.api.nvim_get_current_buf()
    local diagnostics = DiagnosticsList.get_diagnostics_at_cursor(bufnr)
    return self.diagnostics_list:add_many(diagnostics)
end

--- Add all diagnostics from the current buffer to context
--- @param bufnr integer|nil Buffer number, defaults to current buffer
--- @return integer count Number of diagnostics added
function SessionManager:add_buffer_diagnostics_to_context(bufnr)
    bufnr = bufnr or vim.api.nvim_get_current_buf()
    local diagnostics = DiagnosticsList.get_buffer_diagnostics(bufnr)
    return self.diagnostics_list:add_many(diagnostics)
end

--- Store the config options of a new-session or load result.
--- @param response table The RPC result
function SessionManager:_apply_session_options(response)
    if response.configOptions then
        self.config_options:set_options(response.configOptions)
    end
end

--- @param new_config_options agentic.ConfigOption[]
function SessionManager:_handle_new_config_options(new_config_options)
    self.config_options:set_options(new_config_options)
    self:render_info()
end

function SessionManager:destroy()
    self.destroyed = true
    -- A destroy before the first create runs leaves the parent waiting.
    if self._on_ready then
        self._on_ready("The session was closed.")
        self._on_ready = nil
    end

    self:_cancel_session()
    self.widget:destroy()
    for _, view in pairs(self._views) do
        view:destroy()
    end
    if self._run_clocks then
        self._run_clocks:destroy()
    end
end

--- Answer a request of this session's agent to operate on agents:
--- - `spawn`: create a chat session on its own pi process, with this
---   session's cwd, the op's model and thinking level or else this
---   session's, and send it the task as a prompt from `agent`. Replies with
---   its pi session id once sent.
--- - `stop`: stop the run of a child agent of this session. Replies
---   `{ id }`.
--- - `report`: send `text` to this session's parent as its report, see
---   `_report_to_parent`. Replies `{}`, also without a parent.
--- - `enter`, `exit`: move the session into a worktree and back, see
---   `_enter_worktree` and `_exit_worktree`.
--- @param op agentic.pi.PiAgents.Op
--- @param respond fun(reply: table|nil, err: string|nil)
function SessionManager:_on_agent_request(op, respond)
    if op.op == "enter" or op.op == "exit" then
        local refusal = self:_move_refusal()
        if refusal then
            respond(nil, refusal)
        elseif op.op == "enter" then
            self:_enter_worktree(op.branch --[[@as string]], respond)
        else
            self:_exit_worktree(
                op.base --[[@as string]],
                op.origin --[[@as string]],
                respond
            )
        end
        return
    end
    if op.op == "spawn" then
        self:_spawn_agent(
            op.prompt --[[@as string]],
            op.model,
            op.thinking,
            respond
        )
        return
    end
    if op.op == "report" then
        self:_report_to_parent(op.text)
        respond({}, nil)
        return
    end
    local target = SessionRegistry.session_for_acp_id(op.id --[[@as string]])
    if not target or target.parent_id ~= self.id then
        respond(nil, "Agent " .. op.id .. " is not one that you spawned.")
        return
    end
    target:stop_generation()
    respond({ id = op.id }, nil)
end

--- Why the session cannot move to another directory now, or nil when it
--- can. A child agent stays in its parent's checkout, and the agents of a
--- session would stay in the checkout it leaves.
--- @return string|nil refusal
function SessionManager:_move_refusal()
    if self.parent_id then
        return "A spawned agent works in its parent's checkout."
    end
    if self._move then
        return "The session is already moving."
    end
    if #SessionRegistry.descendants(self) > 0 then
        return "Your agents would stay in this checkout: wait for them to finish and close them first."
    end
    return nil
end

--- Move the session into the worktree of `branch`: wt makes it, and the
--- branch from the current branch when the branch does not exist. The
--- session continues in the subdirectory of the worktree that matches its
--- cwd, else in the worktree's root. Replies `{ cwd, base, origin }`: the
--- session's directory in the worktree, the current branch and the current
--- cwd. Refuses a detached HEAD.
--- @param branch string
--- @param respond fun(reply: table|nil, err: string|nil)
function SessionManager:_enter_worktree(branch, respond)
    local origin = self._cwd
    local epoch = self._session_epoch
    Worktree.branch(origin, function(base, branch_err)
        if not base then
            respond(
                nil,
                branch_err or "HEAD is detached: check out a branch first."
            )
            return
        end
        Worktree.prefix(origin, function(prefix, prefix_err)
            if not prefix then
                respond(nil, prefix_err)
                return
            end
            Worktree.create(origin, branch, base, function(path, err)
                if not path then
                    respond(nil, err)
                    return
                end
                local cwd = vim.fs.normalize(vim.fs.joinpath(path, prefix))
                if vim.fn.isdirectory(cwd) == 0 then
                    cwd = path
                end
                if self:_refuse_if_ended(epoch, respond) then
                    return
                end
                self:_begin_move({ cwd = cwd, branch = branch, resend = {} })
                respond({ cwd = cwd, base = base, origin = origin }, nil)
            end)
        end)
    end)
end

--- Merge the branch of the worktree the session works in into `base`, then
--- move the session to `origin` and remove the worktree (`Worktree.remove`).
--- Replies `{ cwd }`: `origin`. Refuses a worktree with uncommitted
--- changes, with their list, and a checkout of `base` itself, and gives
--- wt's error when the merge fails.
--- @param base string The branch the worktree was made from
--- @param origin string The directory the session entered the worktree from
--- @param respond fun(reply: table|nil, err: string|nil)
function SessionManager:_exit_worktree(base, origin, respond)
    local cwd = self._cwd
    local epoch = self._session_epoch
    Worktree.changes(cwd, function(changes, changes_err)
        if not changes then
            respond(nil, changes_err)
            return
        end
        if #changes > 0 then
            respond(
                nil,
                "The worktree has uncommitted changes. Commit or remove them first:\n"
                    .. table.concat(changes, "\n")
            )
            return
        end
        Worktree.branch(cwd, function(branch, branch_err)
            if not branch then
                respond(
                    nil,
                    branch_err
                        or "HEAD is detached: check out the worktree's branch."
                )
                return
            end
            if branch == base then
                respond(
                    nil,
                    "This checkout is on "
                        .. base
                        .. ", the branch to merge into: the session is not in its worktree."
                )
                return
            end
            Worktree.merge(cwd, base, function(err)
                if err then
                    respond(nil, err)
                    return
                end
                if self:_refuse_if_ended(epoch, respond) then
                    return
                end
                self:_begin_move({
                    cwd = origin,
                    branch = base,
                    remove_branch = branch,
                    resend = {},
                })
                respond({ cwd = origin }, nil)
            end)
        end)
    end)
end

--- Refuse the move when the run of the worktree tool's call ended while wt
--- ran: the session was closed, went on to another conversation, or the
--- run stopped. No turn end would then start the move.
--- @param epoch integer The `_session_epoch` when the request came
--- @param respond fun(reply: table|nil, err: string|nil)
--- @return boolean refused
function SessionManager:_refuse_if_ended(epoch, respond)
    if
        self.destroyed
        or epoch ~= self._session_epoch
        or not self:_turn_open()
    then
        respond(nil, "The run ended while wt ran: the session stays here.")
        return true
    end
    return false
end

--- End `move` without moving: the prompts it held go back to the input,
--- newest first, and a warning says why.
--- @param move agentic.SessionManager.Move
--- @param why string
function SessionManager:_abandon_move(move, why)
    for i = #move.resend, 1, -1 do
        local on_returned = move.resend[i].sent.on_returned
        if on_returned then
            on_returned()
        end
    end
    Logger.notify(
        string.format("The session did not move to %s: %s", move.cwd, why),
        vim.log.levels.WARN
    )
end

--- Start `move`: hold the prompts the user sends meanwhile, and take the
--- prompts the agent has queued out of its queue, to send them again after
--- the move. The move goes on when the agent's run ends (`_continue_move`).
--- @param move agentic.SessionManager.Move
function SessionManager:_begin_move(move)
    self._move = move
    -- A queued prompt would make the run go on in this directory.
    self.agent:clear_queue(self.session_id --[[@as string]])
end

--- Go on with the move once the agent works no more and holds no prompt:
--- move the session (`_move_session`). No-op without a move.
function SessionManager:_continue_move()
    local move = self._move
    if move and not self:_in_flight() then
        self:_move_session(move)
    end
end

--- Move the session to `move.cwd`: stop its pi process, then continue the
--- session there as a fork (`_continue_in`). The new process's first turn
--- starts with a message that names the directory and branch
--- (`PiAgents.MOVED_COMMAND`), and takes the prompts the move held. Then
--- the worktree of `move.remove` goes. When pi cannot fork, the session
--- loads again where it was.
--- @param move agentic.SessionManager.Move
function SessionManager:_move_session(move)
    local session_id = self.session_id --[[@as string]]
    local from = self._cwd
    local file = self.agent:session_file(session_id)
    -- Taken first: an epoch advance returns a pending move's prompts.
    self._move = nil
    if not file then
        self:_abandon_move(move, "pi has not saved the session.")
        return
    end
    self:_advance_session_epoch()
    self._loading = true
    local epoch = self._session_epoch
    self:_reset_conversation(true)
    self.session_id = session_id
    self.tail_lines:show_step("moving session")
    -- pi writes the session file until its process exits.
    self.agent:close_session(session_id, function()
        if self.destroyed or epoch ~= self._session_epoch then
            return
        end
        self:_continue_in(move.cwd, session_id, file, epoch, {
            after_render = function()
                self:_announce_resume()
                self:_start_moved_turn(move)
                local remove_branch = move.remove_branch
                if remove_branch then
                    Worktree.remove(move.cwd, remove_branch, function(err)
                        if err then
                            Logger.notify(
                                string.format(
                                    "Could not remove the worktree of %s: %s",
                                    remove_branch,
                                    err
                                ),
                                vim.log.levels.WARN
                            )
                        end
                    end)
                end
            end,
            on_failed = function()
                self:_do_load_acp_session(session_id, from, { file = file })
                self:_abandon_move(move, "pi could not fork the session.")
            end,
        })
    end)
end

--- Start the first turn of the session after `move`: the moved command, then
--- the prompts the move held, oldest first.
--- @param move agentic.SessionManager.Move
function SessionManager:_start_moved_turn(move)
    local command = "/"
        .. PiAgents.MOVED_COMMAND
        .. " "
        .. vim.json.encode({ cwd = self._cwd, branch = move.branch })
    self.agent:send_command(
        self.session_id --[[@as string]],
        command,
        function(err)
            if err then
                Logger.notify(
                    "The moved session did not start: " .. err.message,
                    vim.log.levels.WARN
                )
            end
        end
    )
    for _, held in ipairs(move.resend) do
        self:_dispatch_turn(held.prompt, held.sent)
    end
end

--- Spawn an agent on `prompt`, see `_on_agent_request`. The child's pi gets
--- the author command first, so the task's user entry is marked as an
--- agent's (`PiAgents.AUTHOR_COMMAND`). A child agent whose task cannot be
--- sent is destroyed, as is one whose pi does not start, e.g. on a model
--- name pi cannot resolve.
--- @param prompt string
--- @param model string|nil pi's `--model` value, or nil for this session's model
--- @param thinking string|nil pi's `--thinking` value, or nil for this session's level
--- @param respond fun(reply: table|nil, err: string|nil)
function SessionManager:_spawn_agent(prompt, model, thinking, respond)
    --- @type agentic.SessionManager|nil
    local child
    child = SessionRegistry.create({
        cwd = self._cwd,
        model = model or nonempty(self.config_options:current_model_id()),
        thinking = thinking
            or nonempty(self.config_options:current_thought_level()),
        parent_id = self.id,
        parent_session_id = self.session_id,
        on_ready = function(err)
            local agent = child --[[@as agentic.SessionManager]]
            --- @param cause string
            local function give_up(cause)
                SessionRegistry.destroy(agent)
                respond(nil, "The agent did not start: " .. cause)
            end
            if err then
                give_up(err)
                return
            end
            agent.agent:send_command(
                agent.session_id --[[@as string]],
                "/" .. PiAgents.AUTHOR_COMMAND,
                function(command_err)
                    if agent.destroyed then
                        respond(
                            nil,
                            "The agent did not start: The session was closed."
                        )
                        return
                    end
                    local held = command_err and command_err.message
                        or agent:send_from("agent", prompt)
                    if held then
                        give_up(held)
                        return
                    end
                    respond({ id = agent.session_id }, nil)
                end
            )
        end,
    })
    if not child then
        respond(nil, "The agent's session could not be created.")
        return
    end
    if Config.windows.agents.auto_open then
        self.widget:open_panel("agents")
    end
    self:on_child_changed()
    if Config.agents.show_on_spawn then
        self:_show_agent(child)
    end
end

--- Show a child agent's chat in a new window right of this session's chat
--- in the current tabpage, else of the current window. Keeps the focus.
--- @param agent agentic.SessionManager
function SessionManager:_show_agent(agent)
    local winid = vim.api.nvim_open_win(agent.widget.buf_nrs.agent, false, {
        split = "right",
        win = self.widget:chat_win_in_tab() or 0,
    })
    agent.widget:show_in(winid)
end

--- Run when the pi session can take commands: send the held notes to the
--- agent, then reopen each open view. Views do not outlive a pi process.
function SessionManager:_on_session_ready()
    local held = self._held_notes
    self._held_notes = nil
    for _, note in ipairs(held or {}) do
        self:receive_note(note)
    end
    for id in pairs(self._views) do
        self:_send_view("open", id)
    end
end

--- Open this session's view `id` if it is not open, and return its buffer.
--- The buffer shows the chat's tool call blocks of the view's members.
--- Until the session has a pi session, the open request waits. Wiping the
--- buffer closes the view.
--- @param id string The view id, e.g. `tool:bash`
--- @return integer bufnr
function SessionManager:open_view(id)
    local view = self._views[id]
    if view then
        return view.bufnr
    end
    view = ViewBuffer:new(
        string.format("agentic-view://%d/%s", self.id, id),
        function(tool_call_id)
            return self.message_writer.tool_call_blocks[tool_call_id]
        end
    )
    vim.b[view.bufnr].agentic_session_id = self.id
    BufHelpers.set_search_dir(view.bufnr, self._cwd)
    self._views[id] = view
    -- A view buffer holds no file to reload it from, so unloading it, as
    -- `:bdelete` does, closes the view.
    vim.api.nvim_create_autocmd("BufUnload", {
        buffer = view.bufnr,
        once = true,
        callback = function()
            if self._views[id] ~= view then
                return
            end
            self._views[id] = nil
            if not self.destroyed and self.session_id and not self._loading then
                self:_send_view("close", id)
            end
        end,
    })
    if self.session_id and not self._loading then
        self:_send_view("open", id)
    end
    return view.bufnr
end

--- Apply `deltas` to the buffer of the view `id`. No-op for a view that is
--- not open, and for nil `deltas`: pi closes a view only when the session
--- asks, after it dropped the view, which may be open again by then.
--- @param id string
--- @param deltas agentic.pi.PiViews.Delta[]|nil
function SessionManager:_on_view(id, deltas)
    local view = self._views[id]
    if view and deltas then
        view:apply(deltas)
    end
end

--- Send `/view <action> <id>` to the pi session. Notifies the user when it
--- fails. Requires a pi session.
--- @param action "open"|"close"
--- @param id string
function SessionManager:_send_view(action, id)
    self.agent:send_view(
        self.session_id --[[@as string]],
        action,
        id,
        function(err)
            if err then
                Logger.notify(
                    string.format(
                        "Could not %s the view %s: %s",
                        action,
                        id,
                        err.message or "unknown error"
                    ),
                    vim.log.levels.WARN
                )
            end
        end
    )
end

--- Give `note` to this session's agent. While the session has no pi session
--- or loads, the note is held and sent once it has one. Without `on_sent`,
--- notifies when pi refuses the note.
--- @param note agentic.pi.PiAgents.Note
--- @param on_sent fun(err: string|nil)|nil Called when pi takes the note or refuses it; at once for a held note
function SessionManager:receive_note(note, on_sent)
    if not self.session_id or self._loading then
        self._held_notes = self._held_notes or {}
        table.insert(self._held_notes, note)
        if on_sent then
            on_sent(nil)
        end
        return
    end
    self.agent:send_note(self.session_id, note, function(err)
        local message = err and (err.message or "The note was not sent.")
        if on_sent then
            on_sent(message)
        elseif message then
            Logger.notify(
                "Agent note not delivered: " .. message,
                vim.log.levels.WARN
            )
        end
    end)
end

--- Give `note`, the report of a child agent of this session, to this
--- session's agent, as `receive_note` does. The report is due until the
--- next turn starts or pi refuses it.
--- @param note agentic.pi.PiAgents.Note
function SessionManager:receive_report(note)
    self._report_due = true
    self:receive_note(note, function(err)
        if not err then
            return
        end
        Logger.notify("Agent note not delivered: " .. err, vim.log.levels.WARN)
        self._report_due = false
        self:_sync_waiting()
        notify_parent(self)
    end)
end

--- Send `text` to the parent of this session's agent as its report. No-op
--- without a parent, a pi session or a text.
--- @param text string|nil
function SessionManager:_report_to_parent(text)
    local parent = parent_of(self)
    if parent and self.session_id and text then
        parent:receive_report({
            customType = "agent-report",
            text = text,
            from = self.session_id,
        })
    end
end

--- Restart the session's pi process: cancel it and load the same pi session
--- again. A chat with no conversation starts a new session. Use when a
--- session becomes stuck or unresponsive. A child agent stays its parent's.
function SessionManager:restart_session()
    local session_id = self.session_id
    if not (session_id and self:_holds_conversation()) then
        self:new_session({ keep_cwd = true, name = self._name })
        return
    end
    local cwd = self._cwd
    -- Get the path before the cancel ends the process that knows it. pi
    -- may not have written the file yet.
    local file = self.agent:session_file(session_id)
    if file and not vim.uv.fs_stat(file) then
        file = nil
    end
    self:_cancel_session()
    self:_do_load_acp_session(
        session_id,
        cwd,
        { keep_parent = true, file = file }
    )
end

--- Fork the conversation into a new chat that changes the turn the cursor
--- is in: the new chat holds the conversation before the prompt at or above
--- the cursor, with that prompt as its draft. Above the chat's first prompt
--- it is a new session. A prompt pi wrote no entry for gives way to the one
--- above it. Warns instead while the session loads or is not ready. Works
--- during a running turn; the source chat is not touched.
--- @param open agentic.OpenWin|nil Opens the new chat in a new window; nil shows it as `ChatWidget:reveal`
function SessionManager:fork_at_cursor(open)
    local hold = SUBMIT_HOLDS[self:_busy_reason()]
    if hold then
        Logger.notify("Cannot fork: " .. hold, vim.log.levels.WARN)
        return
    end

    local writer = self.message_writer
    local cursor_row = vim.api.nvim_win_get_cursor(0)[1] - 1
    --- @type agentic.PromptPayload[]
    local payloads = {}
    --- @type integer|nil
    local index
    for _, prompt in ipairs(writer:prompt_payloads()) do
        local payload = prompt.payload --[[@as agentic.PromptPayload]]
        if payload.entry_id or payload.entry_backed then
            table.insert(payloads, payload)
            if prompt.row <= cursor_row then
                index = #payloads
            end
        end
    end

    local source_id = self.session_id --[[@as string]]
    local cwd = self._cwd
    local source_name = self._name

    --- @param entry_id string|nil Nil for a new session
    local function start(entry_id)
        if entry_id then
            self:_start_fork({
                source_id = source_id,
                entry_id = entry_id,
                source_name = source_name,
            }, open)
            return
        end
        local new = SessionRegistry.create({ cwd = cwd })
        if new then
            new.widget:show(open, SessionRegistry.target_win())
        end
    end

    local target = index and payloads[index]
    if not target then
        start(nil)
        return
    end
    if target.entry_id then
        start(target.entry_id)
        return
    end
    self.agent:get_entries(source_id, nil, function(entries, leaf_id, _, err)
        if self.destroyed then
            return
        end
        -- The n-th prompt with a user entry is the branch's n-th user entry.
        local entry_id = entries
            and PiTranscript.user_entry_id(
                PiTranscript.branch(entries, leaf_id),
                index --[[@as integer]],
                payloads[
                    index --[[@as integer]]
                ].text
            )
        if not entry_id then
            Logger.notify(
                "Cannot fork: "
                    .. (
                        err and err.message
                        or "the session holds no entry for this prompt"
                    ),
                vim.log.levels.WARN
            )
            return
        end
        start(entry_id)
    end)
end

--- Fork this chat's session at `fork.entry_id` into a new chat. This chat
--- shows the step until pi gives the fork its id. Then the new chat opens,
--- with buffers named after that id, and renders the fork at pi's answer. A
--- fork pi refuses before it has an id opens no chat.
--- @param fork agentic.SessionManager.ForkStart
--- @param open agentic.OpenWin|nil Opens the fork's chat in a new window; nil shows it as `ChatWidget:reveal`
function SessionManager:_start_fork(fork, open)
    local cwd = self._cwd
    --- @type agentic.SessionManager|nil
    local new
    --- @type integer
    local epoch
    self.tail_lines:show_step("forking session")

    --- Clear the step, unless the chat moved on to another.
    local function clear_step()
        if not self.destroyed then
            self.tail_lines:clear_step("forking session")
        end
    end
    self.agent:fork(fork.source_id, cwd, fork.entry_id, function(fork_id)
        clear_step()
        new = SessionRegistry.create({ cwd = cwd, session_id = fork_id })
        if not new then
            -- `create` has warned; the fork's events go nowhere until the
            -- callback below closes it.
            --- @type table
            local none = {}
            return none --[[@as agentic.AgentClient.ClientHandlers]]
        end
        epoch = new:_begin_fork(fork_id)
        new.widget:show(open, SessionRegistry.target_win())
        return new:_build_handlers()
    end, function(fork_id, result, text, err)
        if new then
            --- @diagnostic disable-next-line: invisible
            new:_end_fork(fork, epoch, fork_id, result, text, err)
            return
        end
        if fork_id then
            self.agent:unsubscribe(fork_id)
        end
        clear_step()
        Logger.notify(
            "Could not fork the session: "
                .. (err and err.message or "unknown error"),
            vim.log.levels.WARN
        )
    end)
end

--- Make the fork `fork_id` this new chat's session and show the step until
--- pi's answer renders the fork.
--- @param fork_id string
--- @return integer epoch The `_session_epoch` of the fork
function SessionManager:_begin_fork(fork_id)
    self:_advance_session_epoch()
    -- Before the constructor's deferred on-ready, which then starts no new
    -- session.
    self._loading = true
    self.session_id = fork_id
    self:_session_changed(fork_id)
    self.tail_lines:show_step("loading session")
    return self._session_epoch
end

--- At pi's answer to the fork: the fork takes the source's name with
--- ` (fork)`, renders its transcript under a link to the source, and gets
--- the prompt it leaves out as draft. A fork that failed after it got its id
--- gives way to a new session.
--- @param fork agentic.SessionManager.ForkStart
--- @param epoch integer The `_session_epoch` of the fork
--- @param fork_id string|nil
--- @param result agentic.SessionCreationResponse|nil
--- @param text string|nil The text of the prompt the fork leaves out
--- @param err agentic.AgentClient.Error|nil
function SessionManager:_end_fork(fork, epoch, fork_id, result, text, err)
    if self.destroyed or epoch ~= self._session_epoch then
        if fork_id and not err then
            self.agent:unsubscribe(fork_id)
        end
        return
    end
    if err or not fork_id then
        self._loading = false
        self.tail_lines:clear_step()
        Logger.notify(
            "Could not fork the session: "
                .. (err and err.message or "unknown error"),
            vim.log.levels.WARN
        )
        self:new_session({ keep_cwd = true })
        return
    end

    if result then
        self:_apply_session_options(result)
        self:render_info()
    end
    self:_show_name(self.agent:name(fork_id))
    if fork.source_name then
        self.agent:set_session_name(
            fork_id,
            fork.source_name .. " (fork)",
            function(name_err)
                if name_err then
                    Logger.notify(
                        "Failed to name the fork: " .. name_err.message,
                        vim.log.levels.WARN
                    )
                end
            end
        )
    end

    self:_show_transcript(epoch, function()
        if text then
            self.widget:panel_buf("input")
            self.widget.input_dispatch:prepend_draft(
                Attachments.parse(text).input
            )
        end
        self:announce_model_loaded(self.config_options:current_model_id())
    end, fork.source_id)
end

return SessionManager
