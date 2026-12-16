local AgentClient = require("agentic.agent_client")
local Json = require("agentic.utils.json")
local Logger = require("agentic.utils.logger")
local PiAgents = require("agentic.pi.pi_agents")
local PiViews = require("agentic.pi.pi_views")
local PiDialogs = require("agentic.pi.pi_dialogs")
local PiPermission = require("agentic.pi.pi_permission")
local PiProcess = require("agentic.pi.pi_process")
local PiSessions = require("agentic.pi.pi_sessions")
local PiSystemPrompt = require("agentic.pi.pi_system_prompt")
local PiToolCalls = require("agentic.pi.pi_tool_calls")
local PiTranscript = require("agentic.pi.pi_transcript")
local PiTurns = require("agentic.pi.pi_turns")
local UsageLimit = require("agentic.usage_limit")

local PI_DIR = vim.fs.joinpath(
    assert(vim.fs.root(debug.getinfo(1, "S").source:sub(2), "lua")),
    "pi"
)

--- The pi extensions that every pi process loads. The permission and ledger
--- extensions are bundles (`make pi-build`), so they need no `npm install`.
local EXTENSIONS = {
    vim.fs.joinpath(PI_DIR, "dist", "permissions.js"),
    vim.fs.joinpath(PI_DIR, "dist", "ledger.js"),
    -- Before agents.ts and worktree.ts, which read the `agents:self` event it
    -- emits at session start.
    vim.fs.joinpath(PI_DIR, "extensions", "agents", "index.ts"),
    vim.fs.joinpath(PI_DIR, "agents.ts"),
    vim.fs.joinpath(PI_DIR, "bash.ts"),
    vim.fs.joinpath(PI_DIR, "compaction.ts"),
    vim.fs.joinpath(PI_DIR, "environment.ts"),
    vim.fs.joinpath(PI_DIR, "prompt.ts"),
    vim.fs.joinpath(PI_DIR, "tool-timings.ts"),
    vim.fs.joinpath(PI_DIR, "views.ts"),
    -- Here, not in pi/package.json, so a pi TUI has no worktree tool: only
    -- agentic.nvim can move a session.
    vim.fs.joinpath(PI_DIR, "worktree.ts"),
}

--- The optional bundled pi extensions, by the name that
--- `agentic.UserConfig.Pi.extensions` gives.
local OPTIONAL_EXTENSIONS = {
    plans = vim.fs.joinpath(PI_DIR, "dist", "plans.js"),
}

--- How long `load_session` and `fork` wait for the process on an existing
--- session to answer.
local LOAD_TIMEOUT_MS = 10000

--- Forks started, for the temporary key of each fork's process.
local fork_count = 0

--- The pi provider of pi-claude-bridge, which puts Claude Code's system
--- prompt before pi's.
local CLAUDE_BRIDGE = "claude-bridge"

--- The name of the part of the system prompt that pi-claude-bridge adds.
local CLAUDE_CODE = "Claude Code"

--- A transport error for a session with no pi process.
--- @return agentic.AgentClient.Error
local function no_process()
    return {
        code = AgentClient.ERROR_CODES.TRANSPORT_ERROR,
        message = "No pi process for this session",
    }
end

--- Whether the model `<provider>/<id>` runs through pi-claude-bridge.
--- @param model string|nil
--- @return boolean
local function on_bridge(model)
    return model ~= nil and vim.startswith(model, CLAUDE_BRIDGE .. "/")
end

--- A prompt sent and not yet taken in.
--- @class agentic.pi.PiClient.Prompt
--- @field callback fun(result: table|nil, err: agentic.AgentClient.Error|nil)
--- @field data? table pi's answer to the `prompt` command
--- @field done? boolean `callback` has run

--- The model and thinking level choices of a session.
--- @class agentic.pi.PiClient.Options
--- @field models table[] pi `Model` objects
--- @field model? string `<provider>/<id>` of the current model
--- @field levels string[]
--- @field level? string

--- One pi session and its process.
--- @class agentic.pi.PiClient.Session
--- @field process agentic.pi.PiProcess
--- @field key { id: string } The key the process's events, dialogs and exit are routed by: the session id, or a temporary key until a fork's answer
--- @field cwd string
--- @field turns agentic.pi.PiTurns
--- @field message_count integer Assistant messages started
--- @field options agentic.pi.PiClient.Options
--- @field file_copies agentic.pi.PiSystemPrompt.FileCopy[] The file copies in the system prompt, as `prompt.ts` last listed them
--- @field leading_prompt_due? boolean The session's first system message is still to come: the session is new
--- @field name? string The session's name
--- @field file? string Path of pi's session file, which pi may not have written yet
--- @field permission_request? agentic.pi.PiPermission.Request The last request record, until its prompt comes

--- The client of pi in RPC mode (`pi --mode rpc`). Every session runs its own
--- pi process, so `unsubscribe` stops that process.
--- See https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md
--- @class agentic.pi.PiClient : agentic.AgentClient
--- @field _sessions table<string, agentic.pi.PiClient.Session> By session id
--- @field _stopping table<string, agentic.pi.PiProcess> Processes of given-up sessions until they exit, by session id
--- @field _opening table<string, fun()[]> Loads of a session id that wait for an earlier load of it to answer, by session id
--- @field OPTIONAL_EXTENSIONS table<string, string> The optional bundled extensions: path by name
local PiClient = AgentClient.extend()
PiClient.OPTIONAL_EXTENSIONS = OPTIONAL_EXTENSIONS

--- @param config agentic.UserConfig.Pi
--- @param on_ready fun(client: agentic.AgentClient)
--- @return agentic.pi.PiClient
function PiClient:new(config, on_ready)
    local client = setmetatable({
        subscribers = {},
        provider_config = config,
        agent_info = { name = "pi", version = "" },
        _sessions = {},
        _stopping = {},
        _opening = {},
    }, self) --[[@as agentic.pi.PiClient]]
    client.usage_limit = UsageLimit:new(function()
        for _, subscriber in pairs(client.subscribers) do
            if subscriber.on_usage_lifted then
                vim.schedule(subscriber.on_usage_lifted)
            end
        end
    end)

    -- An optional probe: a missing pi fails visibly at the first spawn.
    pcall(
        vim.system,
        { config.command or "pi", "--version" },
        { text = true },
        function(result)
            if result.code == 0 then
                client.agent_info.version = vim.trim(result.stdout or "")
            end
        end
    )
    client:when_ready(on_ready)
    return client
end

--- @param on_ready fun(client: agentic.AgentClient)
function PiClient:when_ready(on_ready)
    vim.schedule(function()
        on_ready(self)
    end)
end

function PiClient:stop()
    for session_id in pairs(self._sessions) do
        self:unsubscribe(session_id)
    end
end

--- `ConfigOption`s for a session's model and thinking level.
--- @param options agentic.pi.PiClient.Options
--- @return agentic.ConfigOption[]
local function config_options(options)
    --- @type agentic.ConfigOption.Option[]
    local models = {}
    for _, model in ipairs(options.models) do
        table.insert(models, {
            value = model.provider .. "/" .. model.id,
            name = model.name or model.id,
            description = model.provider,
        })
    end
    --- @type agentic.ConfigOption.Option[]
    local levels = {}
    for _, level in ipairs(options.levels) do
        table.insert(levels, { value = level, name = level, description = "" })
    end
    --- @type agentic.ConfigOption[]
    local result = {
        {
            id = "model",
            category = "model",
            name = "Model",
            description = "",
            currentValue = options.model or "",
            options = models,
        },
        {
            id = "thought_level",
            category = "thought_level",
            name = "Thinking level",
            description = "",
            currentValue = options.level or "",
            options = levels,
        },
    }
    return result
end

--- `<provider>/<id>` of a pi `Model`.
--- @param model table|nil
--- @return string|nil
local function model_value(model)
    return model and model.provider .. "/" .. model.id or nil
end

--- Read a session's state, models, thinking levels and commands, one
--- request after another.
--- @param process agentic.pi.PiProcess
--- @param callback fun(setup: { state: table, options: agentic.pi.PiClient.Options, commands: table[] }|nil, err: agentic.AgentClient.Error|nil)
local function read_setup(process, callback)
    process:request({ type = "get_state" }, function(state, err)
        if not state then
            return callback(nil, err)
        end
        process:request(
            { type = "get_available_models" },
            function(models, err2)
                if not models then
                    return callback(nil, err2)
                end
                process:request(
                    { type = "get_available_thinking_levels" },
                    function(levels, err3)
                        if not levels then
                            return callback(nil, err3)
                        end
                        process:request(
                            { type = "get_commands" },
                            function(commands, err4)
                                if not commands then
                                    return callback(nil, err4)
                                end
                                callback({
                                    state = state,
                                    options = {
                                        models = models.models or {},
                                        model = model_value(state.model),
                                        levels = levels.levels or {},
                                        level = state.thinkingLevel,
                                    },
                                    commands = commands.commands or {},
                                }, nil)
                            end
                        )
                    end
                )
            end
        )
    end)
end

--- Start a pi process in `cwd`, read its session setup and record the
--- session under its id, or under `key` when given. A failure stops the
--- process, as does a key another process already has: two processes on one
--- session file would both write it.
--- @param cwd string
--- @param extra_args string[]
--- @param timeout_ms integer|nil Fail when the setup takes longer
--- @param callback fun(session_id: string|nil, setup: table|nil, err: agentic.AgentClient.Error|nil) `session_id` is the key the session is recorded under
--- @param key string|nil A temporary key for a process whose session is open in another process, which it must not write to (`fork`)
function PiClient:_open(cwd, extra_args, timeout_ms, callback, key)
    local config = self.provider_config
    local args = { "--mode", "rpc" }
    for _, extension in ipairs(EXTENSIONS) do
        vim.list_extend(args, { "--extension", extension })
    end
    local names = vim.list.unique(vim.deepcopy(config.extensions or {}))
    for _, name in ipairs(names) do
        local extension = OPTIONAL_EXTENSIONS[name]
        if not extension then
            local err = {
                code = AgentClient.ERROR_CODES.INVALID_PARAMS,
                message = ("Unknown pi extension %q in pi.extensions; known: %s"):format(
                    name,
                    table.concat(vim.tbl_keys(OPTIONAL_EXTENSIONS), ", ")
                ),
            }
            vim.schedule(function()
                callback(nil, nil, err)
            end)
            return
        end
        vim.list_extend(args, { "--extension", extension })
    end
    local inject = config.inject or {}
    vim.list_extend(args, {
        "--agentic-editor",
        "Neovim " .. tostring(vim.version()),
        "--agentic-inject",
        vim.json.encode(next(inject) and inject or vim.empty_dict()),
    })
    -- The agent directory names the hosting Neovim. `vim.uv.spawn`, unlike
    -- `jobstart`, does not set $NVIM.
    if vim.v.servername ~= "" then
        vim.list_extend(args, { "--agentic-nvim-server", vim.v.servername })
    end
    vim.list_extend(args, config.args or {})
    vim.list_extend(args, extra_args)

    -- A cell, not a local: a fork's process moves from its temporary key to
    -- the fork's id (`_rekey`).
    --- @type { id: string|nil }
    local routed = {}
    local finished = false
    --- @type table<string, true>
    local shown_notices = {}
    --- @type agentic.pi.PiProcess
    local process
    process = PiProcess:new({
        command = config.command or "pi",
        args = args,
        env = config.env or {},
        cwd = cwd,
        on_event = function(event, line)
            if routed.id then
                self:_on_event(routed.id, process, event, line)
            end
        end,
        on_ui_request = function(request)
            self:_on_ui_request(routed.id, process, request, shown_notices)
        end,
        on_exit = function()
            if routed.id then
                self:_on_process_exit(routed.id, process)
            end
        end,
    })

    --- @param err agentic.AgentClient.Error
    local function fail(err)
        if finished then
            return
        end
        finished = true
        process:stop()
        callback(nil, nil, err)
    end

    if timeout_ms then
        vim.defer_fn(function()
            fail({
                code = AgentClient.ERROR_CODES.TRANSPORT_ERROR,
                message = "pi did not answer within "
                    .. timeout_ms / 1000
                    .. " s",
            })
        end, timeout_ms)
    end

    read_setup(process, function(setup, err)
        if not setup then
            fail(err --[[@as agentic.AgentClient.Error]])
            return
        end
        local opened_id = setup.state.sessionId
        local has_permissions = vim.iter(setup.commands):any(function(c)
            return c.name == PiPermission.COMMAND
        end)
        if not has_permissions then
            fail({
                code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
                message = "the permission extension did not load in pi (no /"
                    .. PiPermission.COMMAND
                    .. " command): see pi's extension errors",
            })
            return
        end
        local session_id = key or opened_id
        if self._sessions[session_id] then
            fail({
                code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
                message = "pi session " .. session_id .. " is already open",
            })
            return
        end
        if finished then
            return
        end
        finished = true
        routed.id = session_id
        self._sessions[session_id] = {
            process = process,
            key = routed --[[@as { id: string }]],
            cwd = cwd,
            turns = PiTurns:new(),
            message_count = 0,
            options = setup.options,
            file_copies = {},
            name = setup.state.sessionName,
            file = setup.state.sessionFile,
        }
        callback(session_id, setup, nil)
    end)
end

--- Give `callback` the session's creation response, then send the session's
--- commands to its subscriber as an `available_commands_update`.
--- @param session_id string
--- @param setup table
--- @param callback fun(result: table|nil, err: agentic.AgentClient.Error|nil)
function PiClient:_finish_setup(session_id, setup, callback)
    --- @type agentic.SessionCreationResponse
    local result = {
        sessionId = session_id,
        configOptions = config_options(setup.options),
    }
    callback(result, nil)
    local subscriber = self.subscribers[session_id]
    if not subscriber then
        return
    end
    --- @type agentic.AvailableCommand[]
    local commands = {}
    for _, command in ipairs(setup.commands) do
        -- The host's own channels to the agent, not commands for the user.
        if not PiAgents.HOST_COMMANDS[command.name] then
            table.insert(commands, {
                name = command.name,
                description = command.description or "",
                immediate = command.source == "extension",
                path = command.sourceInfo.path,
            })
        end
    end
    if subscriber.on_commands then
        subscriber.on_commands(commands)
    end
end

--- @param cwd string
--- @param handlers agentic.AgentClient.ClientHandlers
--- @param callback fun(result: agentic.SessionCreationResponse|nil, err: agentic.AgentClient.Error|nil)
--- @param opts agentic.AgentClient.CreateOpts|nil
function PiClient:create_session(cwd, handlers, callback, opts)
    opts = opts or {}
    local extra_args = {}
    for _, pair in ipairs({
        { "--model", opts.model },
        { "--thinking", opts.thinking },
        { "--agent-parent", opts.parent_session_id },
        { "--name", opts.name },
        { "--session-id", opts.session_id },
        { "--fork", opts.fork_from },
    }) do
        if pair[2] then
            vim.list_extend(extra_args, pair)
        end
    end
    self:_open(cwd, extra_args, nil, function(session_id, setup, err)
        if not session_id then
            Logger.notify(
                "Failed to create session: " .. (err and err.message or ""),
                vim.log.levels.ERROR,
                { title = "🐞 Session creation error" }
            )
            callback(nil, err)
            return
        end
        self.subscribers[session_id] = handlers
        -- A fork holds the system messages of the session it forks.
        self._sessions[session_id].leading_prompt_due = not opts.fork_from
            or nil
        self:_finish_setup(session_id, setup --[[@as table]], callback)
    end)
end

--- Resume `session_id` in a new pi process. pi does not replay the session's
--- messages. A load of an id that another load still opens starts after
--- that load has answered. With `opts.file`, pi opens that file and runs the
--- session in the cwd its header records, whatever `cwd` is.
--- @param session_id string
--- @param cwd string
--- @param opts agentic.AgentClient.LoadOpts
--- @param handlers agentic.AgentClient.ClientHandlers
--- @param callback fun(result: table|nil, err: agentic.AgentClient.Error|nil)
function PiClient:load_session(session_id, cwd, opts, handlers, callback)
    local args = { "--session", opts.file or session_id }
    if opts.parent_session_id then
        vim.list_extend(args, { "--agent-parent", opts.parent_session_id })
    end

    --- @param result table|nil
    --- @param err agentic.AgentClient.Error|nil
    local function answer(result, err)
        callback(result, err)
        local waiting = self._opening[session_id] or {}
        self._opening[session_id] = nil
        for _, load in ipairs(waiting) do
            load()
        end
    end

    local function start()
        self._opening[session_id] = {}
        self.subscribers[session_id] = handlers
        -- pi waits on stdin when the id matches only another directory's
        -- session (`opts.file` avoids it), so a load that gets no answer
        -- fails.
        self:_open(cwd, args, LOAD_TIMEOUT_MS, function(opened_id, setup, err)
            if not opened_id then
                if
                    not self._sessions[session_id]
                    and self.subscribers[session_id] == handlers
                then
                    self.subscribers[session_id] = nil
                end
                answer(nil, err)
                return
            end
            self:_finish_setup(opened_id, setup --[[@as table]], answer)
        end)
    end

    -- Two processes on one session file would both write it: wait for the
    -- earlier load, which its caller may then give up, and for a given-up
    -- process to exit.
    local function begin()
        local stopping = self._stopping[session_id]
        if stopping then
            stopping:stop(start)
        else
            start()
        end
    end
    local opening = self._opening[session_id]
    if opening then
        table.insert(opening, begin)
    else
        begin()
    end
end

--- @param session_id string
--- @param since string|nil
--- @param callback fun(entries: table[]|nil, leaf_id: string|nil, line: string|nil, err: agentic.AgentClient.Error|nil)
function PiClient:get_entries(session_id, since, callback)
    local session = self._sessions[session_id]
    if not session then
        vim.schedule(function()
            callback(nil, nil, nil, no_process())
        end)
        return
    end
    session.process:request(
        { type = "get_entries", since = since },
        function(data, err, line)
            if not data then
                callback(nil, nil, nil, err)
                return
            end
            callback(data.entries or {}, Json.present(data.leafId), line, nil)
        end
    )
end

--- @param session_id string
--- @param cwd string
--- @param callback fun(parent_id: string|nil, err: agentic.AgentClient.Error|nil)
function PiClient:get_parent_session(session_id, cwd, callback)
    PiSessions.parent(cwd, session_id, function(parent_id, err)
        callback(parent_id, err and {
            code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
            message = err,
        })
    end)
end

--- Move the session recorded under `from` to `to`, with its subscriber and
--- the routing of its process.
--- @param from string
--- @param to string
function PiClient:_rekey(from, to)
    local session = self._sessions[from]
    self._sessions[from] = nil
    self._sessions[to] = session
    session.key.id = to
    self.subscribers[to] = self.subscribers[from]
    self.subscribers[from] = nil
end

--- @param source_id string
--- @param cwd string
--- @param entry_id string
--- @param adopt fun(fork_id: string): agentic.AgentClient.ClientHandlers
--- @param callback fun(fork_id: string|nil, result: agentic.SessionCreationResponse|nil, text: string|nil, err: agentic.AgentClient.Error|nil)
function PiClient:fork(source_id, cwd, entry_id, adopt, callback)
    -- A new pi process opens `source_id` (`--session`), which pi does not
    -- write at open, and pi's `fork` moves that process to a new session
    -- file. Until pi answers, the process runs under a temporary key. pi
    -- reloads its extensions at the fork, so the setup is read again. The
    -- fork's first system message is the whole prompt only when its branch
    -- holds none.
    fork_count = fork_count + 1
    local key = "fork-" .. fork_count
    -- The file once pi wrote it, so pi does not look the id up.
    local file = self:session_file(source_id)
    local source = file and vim.uv.fs_stat(file) and file or source_id
    local args = { "--session", source }

    self:_open(cwd, args, LOAD_TIMEOUT_MS, function(opened, _, open_err)
        if not opened then
            callback(nil, nil, nil, open_err)
            return
        end
        local session = self._sessions[key]
        local process = session.process
        --- Whether the session is still the fork's, under `id`.
        --- @param id string
        local function current(id)
            return self._sessions[id] == session
        end
        --- @param id string
        --- @param err agentic.AgentClient.Error|nil
        local function fail(id, err)
            self:unsubscribe(id)
            callback(id ~= key and id or nil, nil, nil, err)
        end

        process:request(
            { type = "fork", entryId = entry_id },
            function(forked, fork_err)
                if not current(key) then
                    return
                end
                if not forked or forked.cancelled then
                    fail(key, fork_err or {
                        code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
                        message = "an extension cancelled the fork",
                    })
                    return
                end
                read_setup(process, function(setup, setup_err)
                    if not current(key) then
                        return
                    end
                    if not setup then
                        fail(key, setup_err)
                        return
                    end
                    local fork_id = setup.state.sessionId
                    if self._sessions[fork_id] then
                        fail(key, {
                            code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
                            message = "pi session "
                                .. fork_id
                                .. " is already open",
                        })
                        return
                    end
                    self:_rekey(key, fork_id)
                    self.subscribers[fork_id] = adopt(fork_id)
                    session.options = setup.options
                    session.name = setup.state.sessionName
                    session.file = setup.state.sessionFile
                    self:get_entries(
                        fork_id,
                        nil,
                        function(entries, leaf_id, _, entries_err)
                            if not current(fork_id) then
                                return
                            end
                            if not entries then
                                fail(fork_id, entries_err)
                                return
                            end
                            local prompted = vim.iter(
                                PiTranscript.branch(entries, leaf_id)
                            ):any(function(entry)
                                return entry.type == "message"
                                    and entry.message.role == "system"
                            end)
                            session.leading_prompt_due = not prompted or nil
                            self:_finish_setup(
                                fork_id,
                                setup --[[@as table]],
                                function(result)
                                    callback(
                                        fork_id,
                                        result --[[@as agentic.SessionCreationResponse]],
                                        forked.text,
                                        nil
                                    )
                                end
                            )
                        end
                    )
                end)
            end
        )
    end, key)
end

--- The text of a prompt and its images, in pi's `prompt` shape.
--- @param prompt agentic.Content[]
--- @param delivery agentic.AgentClient.Delivery
--- @return table|nil command
--- @return string|nil err
local function prompt_command(prompt, delivery)
    local texts = {}
    local images = {}
    for _, block in ipairs(prompt) do
        if block.type == "text" then
            table.insert(texts, block.text)
        elseif block.type == "image" then
            table.insert(images, {
                type = "image",
                data = block.data,
                mimeType = block.mimeType,
            })
        else
            return nil, "pi takes no " .. block.type .. " content"
        end
    end
    local command = {
        type = "prompt",
        message = table.concat(texts, "\n\n"),
        streamingBehavior = delivery,
    }
    if #images > 0 then
        command.images = images
    end
    return command, nil
end

--- Run a prompt's callback once.
--- @param entry agentic.pi.PiClient.Prompt
--- @param result table|nil
--- @param err agentic.AgentClient.Error|nil
local function settle(entry, result, err)
    if entry.done then
        return
    end
    entry.done = true
    entry.callback(result, err)
end

--- Send `prompt`. The callback runs when pi takes it in, or with the error
--- when pi rejects it or a stop cancels it first.
--- @param session_id string
--- @param prompt agentic.Content[]
--- @param delivery agentic.AgentClient.Delivery
--- @param callback fun(result: table|nil, err: agentic.AgentClient.Error|nil)
function PiClient:send_prompt(session_id, prompt, delivery, callback)
    local session = self._sessions[session_id]
    local command, reason = prompt_command(prompt, delivery)
    if not session or not command then
        vim.schedule(function()
            callback(nil, {
                code = session and AgentClient.ERROR_CODES.INVALID_PARAMS
                    or AgentClient.ERROR_CODES.TRANSPORT_ERROR,
                message = reason or "No pi process for this session",
            })
        end)
        return
    end

    --- @type agentic.pi.PiClient.Prompt
    local entry = { callback = callback }
    session.turns:on_send(entry)
    session.process:request(command, function(data, err)
        if self._sessions[session_id] ~= session then
            return
        end
        entry.data = data
        self:_apply_signals(
            session_id,
            session,
            session.turns:on_answer(entry, data, err)
        )
        if err then
            settle(entry, nil, err)
        end
    end)
end

--- Send `note` as the note command. pi runs it at once, also while the
--- agent streams, and it is not a turn. A run that the note starts reaches
--- the turns as `agent_start`.
--- @param session_id string
--- @param note agentic.pi.PiAgents.Note
--- @param callback fun(err: agentic.AgentClient.Error|nil)
function PiClient:send_note(session_id, note, callback)
    self:send_command(session_id, PiAgents.note_command(note), callback)
end

--- Send `/view <action> <id>`. pi runs it at once, also while the agent
--- streams, and it is not a turn.
--- @param session_id string
--- @param action "open"|"close"
--- @param id string The view id
--- @param callback fun(err: agentic.AgentClient.Error|nil)
function PiClient:send_view(session_id, action, id, callback)
    self:send_command(session_id, PiViews.command(action, id), callback)
end

--- Send `text`, an extension command, as a prompt. pi runs an extension
--- command at once, also while the agent streams, and outside the session's
--- turns. It answers when the command's handler ends.
--- @param session_id string
--- @param text string
--- @param callback fun(err: agentic.AgentClient.Error|nil)
function PiClient:send_command(session_id, text, callback)
    local session = self._sessions[session_id]
    if not session then
        vim.schedule(function()
            callback(no_process())
        end)
        return
    end
    session.process:request({
        type = "prompt",
        message = text,
    }, function(_, err)
        callback(err)
    end)
end

--- Compact the session's conversation: a summary takes the place of its
--- older part. The subscriber's `on_compaction` gets the start and the
--- end. pi stops a running turn first. The compaction is a turn of its
--- own: the subscriber's `on_turn_state` gets `running` at once and `idle`
--- at pi's answer.
--- @param session_id string
--- @param instructions string|nil What the summary must focus on
function PiClient:compact(session_id, instructions)
    local session = self._sessions[session_id]
    if not session then
        local subscriber = self.subscribers[session_id] or {}
        if not subscriber.on_turn_state then
            return
        end
        subscriber.on_turn_state({ state = "running", compaction = true })
        vim.schedule(function()
            subscriber.on_turn_state({
                state = "idle",
                stop_reason = "error",
                error = no_process(),
            })
        end)
        return
    end
    self:_apply_signals(session_id, session, session.turns:on_compact())
    session.process:request(
        { type = "compact", customInstructions = instructions },
        function(_, err)
            if self._sessions[session_id] ~= session then
                return
            end
            self:_apply_signals(
                session_id,
                session,
                session.turns:on_compact_answer(err)
            )
        end
    )
end

--- @param session_id string
--- @return string|nil path Nil without a pi process for the session
function PiClient:session_file(session_id)
    local session = self._sessions[session_id]
    return session and session.file
end

--- The session's name, as pi last reported it.
--- @param session_id string
--- @return string|nil name Nil when the session has no name or no pi process
function PiClient:name(session_id)
    local session = self._sessions[session_id]
    return session and session.name
end

--- Name the session. pi reports the name in a `session_info_changed`
--- event before it answers. Without a pi process for the session, `callback`
--- gets a transport error.
--- @param session_id string
--- @param name string
--- @param callback fun(err: agentic.AgentClient.Error|nil)
function PiClient:set_session_name(session_id, name, callback)
    local session = self._sessions[session_id]
    if not session then
        vim.schedule(function()
            callback(no_process())
        end)
        return
    end
    session.process:request(
        { type = "set_session_name", name = name },
        function(_, err)
            callback(err)
        end
    )
end

--- Report turn signals to the subscriber, in order. A taken prompt also runs
--- its callback, and an `idle` state also sends the session's usage.
--- @param session_id string
--- @param session agentic.pi.PiClient.Session
--- @param signals agentic.pi.TurnSignal[]
function PiClient:_apply_signals(session_id, session, signals)
    local subscriber = self.subscribers[session_id] or {}
    for _, signal in ipairs(signals) do
        if signal.taken then
            local entry = signal.taken --[[@as agentic.pi.PiClient.Prompt]]
            if subscriber.on_prompt_taken then
                subscriber.on_prompt_taken(signal.entry == true)
            end
            settle(entry, entry.data or {}, nil)
        else
            local state = signal.turn
            if subscriber.on_turn_state then
                subscriber.on_turn_state(state)
            end
            if state.state == "idle" then
                self:_send_usage(session_id, session)
            end
        end
    end
end

--- Send the session's context use and cost to the subscriber.
--- @param session_id string
--- @param session agentic.pi.PiClient.Session
function PiClient:_send_usage(session_id, session)
    session.process:request({ type = "get_session_stats" }, function(stats)
        local subscriber = self.subscribers[session_id]
        if not (stats and subscriber and subscriber.on_usage) then
            return
        end
        local context = Json.present(stats.contextUsage)
        local used = context and Json.present(context.tokens)
        local size = context and Json.present(context.contextWindow)
        if not (used and size) then
            return
        end
        --- @type agentic.Usage
        local usage = { used = used, size = size }
        local cost = Json.present(stats.cost)
        if cost then
            usage.cost = { amount = cost, currency = "USD" }
        end
        subscriber.on_usage(usage)
    end)
end

--- The end of a compaction that a `compaction_end` event reports.
--- @param event table
--- @return agentic.Compaction
local function compaction_end(event)
    local result = Json.present(event.result)
    --- @type agentic.Compaction
    local compaction = {
        status = result and "completed"
            or event.aborted and "cancelled"
            or "failed",
        -- `compaction.ts` keeps the summary apart from its wrapping.
        summary = result
            and (vim.tbl_get(result, "details", "summary") or result.summary),
        error = Json.present(event.errorMessage),
        reason = event.reason,
    }
    return compaction
end

--- A pi system message as the client reports it. The session's first one
--- names Claude Code's part when the model runs through pi-claude-bridge.
--- @param session agentic.pi.PiClient.Session
--- @param message table A pi `SystemMessage`
--- @param line string The JSON line of the `message_end` event of `message`
--- @return agentic.SystemMessage
local function system_message(session, message, line)
    return PiSystemPrompt.system_message(
        message,
        Json.object_keys(line, { "message", "sections" }) or {},
        session.leading_prompt_due == true,
        session.file_copies,
        PiClient:system_prompt_preset(session.options.model)
    )
end

--- Send a pi session event to the subscriber's handler for it. Events from a replaced process are dropped.
--- @param session_id string
--- @param process agentic.pi.PiProcess
--- @param event table
--- @param line string The event's JSON line
function PiClient:_on_event(session_id, process, event, line)
    local session = self._sessions[session_id]
    if not session or session.process ~= process then
        return
    end
    if event.type == "message_start" and event.message.role == "assistant" then
        session.message_count = session.message_count + 1
    end
    self:_apply_signals(session_id, session, session.turns:on_event(event))
    if
        event.type == "entry_appended"
        and event.entry.customType == PiPermission.REQUEST_ENTRY
    then
        session.permission_request = event.entry.data
        return
    end
    if event.type == "session_info_changed" then
        session.name = event.name
    end

    local subscriber = self.subscribers[session_id]
    if not subscriber then
        return
    end
    if event.type == "message_update" then
        local delta = event.assistantMessageEvent or {}
        local handler = delta.type == "text_delta"
                and subscriber.on_message_chunk
            or delta.type == "thinking_delta"
                and subscriber.on_thought_chunk
        if handler then
            handler({
                content = { type = "text", text = delta.delta },
                messageId = session_id .. ":" .. session.message_count,
            })
        end
    elseif event.parentToolCallId then
        -- A nested call (`codemode`): no block of its own.
        return
    elseif event.type == "tool_execution_start" then
        subscriber.on_tool_call(PiToolCalls.from_start(event, session.cwd))
    elseif event.type == "tool_execution_end" then
        subscriber.on_tool_call_update(PiToolCalls.from_end(event))
    elseif
        event.type == "entry_appended"
        and event.entry.customType == PiSystemPrompt.FILE_COPIES_ENTRY
    then
        session.file_copies = event.entry.data.files
    elseif
        event.type == "entry_appended"
        and event.entry.customType == PiPermission.DECISION_ENTRY
    then
        local record = event.entry.data --[[@as agentic.pi.PiPermission.Decision]]
        if subscriber.on_permission_decided then
            --- @type agentic.PermissionDecision
            local decision = {
                tool_call_id = record.toolCallId,
                allow = record.allow,
                causes = record.causes,
                shell = PiPermission.shell_facts(record),
            }
            subscriber.on_permission_decided(decision)
        end
    elseif event.type == "message_end" and event.message.role == "system" then
        if subscriber.on_system_message then
            subscriber.on_system_message(
                system_message(session, event.message, line)
            )
        end
        session.leading_prompt_due = nil
    elseif
        event.type == "message_end"
        and event.message.role == "custom"
        and PiAgents.NOTE_TYPES[event.message.customType]
    then
        if subscriber.on_agent_note then
            subscriber.on_agent_note(
                PiAgents.note(event.message.customType, event.message.details)
            )
        end
    elseif event.type == "session_info_changed" then
        if subscriber.on_session_name then
            subscriber.on_session_name(event.name)
        end
    elseif event.type == "thinking_level_changed" then
        session.options.level = event.level
        if subscriber.on_config_options then
            subscriber.on_config_options(config_options(session.options))
        end
    elseif event.type == "compaction_start" then
        if subscriber.on_compaction then
            subscriber.on_compaction({ status = "in_progress" })
        end
    elseif event.type == "compaction_end" then
        if subscriber.on_compaction then
            subscriber.on_compaction(compaction_end(event))
        end
    elseif event.type == "extension_error" then
        Logger.notify(
            string.format(
                "pi extension %s failed on %s: %s",
                event.extensionPath,
                event.event,
                event.error
            ),
            vim.log.levels.WARN
        )
    elseif event.type == "auto_retry_start" then
        Logger.notify(
            string.format(
                "pi retries (attempt %d of %d): %s",
                event.attempt,
                event.maxAttempts,
                event.errorMessage
            ),
            vim.log.levels.WARN
        )
    end
end

--- Answer an extension UI request. A permission prompt (a `select` paired
--- with the session's last request record) or an agent operation goes to the
--- subscriber, and is refused when the session has no subscriber, its process
--- is not `process`, or the subscriber takes no agent operations. Other
--- dialogs go to the user.
--- @param session_id string|nil Nil while the session is being set up
--- @param process agentic.pi.PiProcess
--- @param request table An `extension_ui_request`
--- @param shown_notices table<string, true> Keys of the notifications the process has shown
function PiClient:_on_ui_request(session_id, process, request, shown_notices)
    local session = session_id and self._sessions[session_id]
    local subscriber = session_id and self.subscribers[session_id]
    local view = PiViews.parse(request)
    if view then
        -- pi expects no response to setWidget.
        if view.error then
            Logger.notify(
                string.format(
                    "Bad push of the view %s: %s",
                    view.id,
                    view.error
                ),
                vim.log.levels.WARN
            )
        elseif
            session
            and subscriber
            and session.process == process
            and subscriber.on_view
        then
            subscriber.on_view(view.id, view.deltas)
        end
        return
    end
    local op = PiAgents.parse(request)
    if op then
        if
            not (
                session
                and subscriber
                and session.process == process
                and subscriber.on_agent_request
            )
        then
            process:respond_ui(
                request.id,
                PiAgents.to_response(nil, "This session runs no agents")
            )
            return
        end
        subscriber.on_agent_request(op, function(reply, err)
            process:respond_ui(request.id, PiAgents.to_response(reply, err))
        end)
        return
    end
    local record = session and session.permission_request
    if not PiPermission.is_prompt(request, record) then
        PiDialogs.show(request, function(response)
            process:respond_ui(request.id, response)
        end, shown_notices)
        return
    end
    --- @cast session agentic.pi.PiClient.Session
    --- @cast record agentic.pi.PiPermission.Request
    session.permission_request = nil
    if not (subscriber and session.process == process) then
        process:respond_ui(request.id, PiPermission.to_response(nil))
        return
    end

    if record.toolName == "edit" then
        local diff = PiToolCalls.edit_diff(record.input, record.cwd)
        if diff then
            subscriber.on_tool_call_update({
                tool_call_id = record.toolCallId,
                status = "pending",
                diff = diff,
            })
        end
    end
    subscriber.on_request_permission(
        PiPermission.to_request(session_id --[[@as string]], record),
        function(option_id)
            process:respond_ui(request.id, PiPermission.to_response(option_id))
            local allowed = option_id and option_id:match("^allow_")
            if allowed and self.subscribers[session_id] == subscriber then
                subscriber.on_tool_call_update({
                    tool_call_id = record.toolCallId,
                    status = "in_progress",
                })
            end
        end
    )
end

--- A session's process exited while the session was in use: the running
--- turn ends with an error, the untaken prompts fail, then the subscriber
--- gets `on_disconnect`.
--- @param session_id string
--- @param process agentic.pi.PiProcess
function PiClient:_on_process_exit(session_id, process)
    local session = self._sessions[session_id]
    if not session or session.process ~= process then
        return
    end
    local subscriber = self.subscribers[session_id] or {}
    for _, signal in ipairs(session.turns:on_exit()) do
        if subscriber.on_turn_state then
            subscriber.on_turn_state(signal.turn)
        end
    end
    self._sessions[session_id] = nil
    self.subscribers[session_id] = nil
    for _, entry in ipairs(session.turns:cancel_untaken()) do
        --- @cast entry agentic.pi.PiClient.Prompt
        settle(entry, nil, {
            code = AgentClient.ERROR_CODES.TRANSPORT_ERROR,
            message = "pi exited",
        })
    end
    if subscriber and subscriber.on_disconnect then
        subscriber.on_disconnect()
    end
end

--- Drop the messages pi queued for the session's run. The prompts pi had
--- queued fail with `REQUEST_CANCELLED`; pi may still take in the others,
--- which it was preparing to run.
--- @param session agentic.pi.PiClient.Session
--- @param on_cleared fun()|nil Called once the queue is cleared, not when pi fails to clear it
local function clear_queue(session, on_cleared)
    session.process:request({ type = "clear_queue" }, function(_, clear_err)
        if clear_err then
            return
        end
        for _, entry in ipairs(session.turns:cancel_queued()) do
            --- @cast entry agentic.pi.PiClient.Prompt
            settle(entry, nil, {
                code = AgentClient.ERROR_CODES.REQUEST_CANCELLED,
                message = "Cancelled",
            })
        end
        if on_cleared then
            on_cleared()
        end
    end)
end

--- See `clear_queue`.
--- @param session_id string
function PiClient:clear_queue(session_id)
    local session = self._sessions[session_id]
    if session then
        clear_queue(session)
    end
end

--- Drop queued prompts (`clear_queue`), then abort the run.
--- @param session_id string
function PiClient:stop_generation(session_id)
    local session = self._sessions[session_id]
    if not session then
        return
    end
    -- `abort` runs the queued follow-ups after it, so the queue goes first.
    clear_queue(session, function()
        session.process:request({ type = "abort" }, function(_, err)
            if err then
                Logger.notify(
                    "pi failed to abort: " .. err.message,
                    vim.log.levels.WARN
                )
            end
        end)
    end)
end

--- Stop routing the session's events and stop its process.
--- @param session_id string
function PiClient:unsubscribe(session_id)
    self.subscribers[session_id] = nil
    local session = self._sessions[session_id]
    if not session then
        return
    end
    self._sessions[session_id] = nil
    local process = session.process
    self._stopping[session_id] = process
    process:stop(function()
        if self._stopping[session_id] == process then
            self._stopping[session_id] = nil
        end
    end)
end

--- @param session_id string
function PiClient:cancel_session(session_id)
    self:unsubscribe(session_id)
end

--- @param session_id string
--- @param on_closed fun() Runs once the session's process has exited
function PiClient:close_session(session_id, on_closed)
    self:unsubscribe(session_id)
    local stopping = self._stopping[session_id]
    if stopping then
        stopping:stop(on_closed)
    else
        vim.schedule(on_closed)
    end
end

--- Set the model (`model`, value `<provider>/<id>`) or thinking level
--- (`thought_level`). Answers `{ configOptions }`.
--- @param session_id string
--- @param config_id string
--- @param value string
--- @param callback fun(result: table|nil, err: agentic.AgentClient.Error|nil)
function PiClient:set_config_option(session_id, config_id, value, callback)
    local session = self._sessions[session_id]
    if not session then
        vim.schedule(function()
            callback(nil, no_process())
        end)
        return
    end
    local process = session.process
    local options = session.options

    local function answer()
        callback({ configOptions = config_options(options) }, nil)
    end

    if config_id == "thought_level" then
        process:request(
            { type = "set_thinking_level", level = value },
            function(_, err)
                if err then
                    return callback(nil, err)
                end
                options.level = value
                answer()
            end
        )
        return
    end

    local provider, model_id = value:match("^([^/]+)/(.+)$")
    process:request(
        { type = "set_model", provider = provider, modelId = model_id },
        function(model, err)
            if err then
                return callback(nil, err)
            end
            options.model = model_value(model) or value
            -- The model decides which thinking levels exist.
            process:request(
                { type = "get_available_thinking_levels" },
                function(levels)
                    process:request({ type = "get_state" }, function(state)
                        options.levels = levels and levels.levels
                            or options.levels
                        options.level = state and state.thinkingLevel
                            or options.level
                        answer()
                    end)
                end
            )
        end
    )
end

--- Claude Code's, for a model of pi-claude-bridge.
--- @param model_id string|nil `<provider>/<id>`
--- @return string|nil
function PiClient:system_prompt_preset(model_id)
    return on_bridge(model_id) and CLAUDE_CODE or nil
end

return PiClient
