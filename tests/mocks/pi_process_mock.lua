local AgentClient = require("agentic.agent_client")
local PiPermission = require("agentic.pi.pi_permission")
local PiProcess = require("agentic.pi.pi_process")
local PiSessions = require("agentic.pi.pi_sessions")

--- A mock of one `pi --mode rpc` process (`agentic.pi.PiProcess`). It holds
--- each command until the test answers it, and the test sends pi's session
--- events. Unlike `PiProcess`, which delivers each record on its own
--- event-loop iteration, the mock calls the callbacks at once, in the test's
--- call: a test that needs the records apart flushes between them.
--- See https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md
--- @class tests.mocks.PiProcessMock
--- @field opts agentic.pi.PiProcess.Opts
--- @field requests tests.mocks.PiProcessMock.Request[] Unanswered commands, oldest first
--- @field sent table[] Every command received, oldest first
--- @field ui_responses { id: string, response: table }[] The answers to extension UI requests, oldest first
--- @field stopped boolean `stop` was called
--- @field exited boolean The exit has run
--- @field session_id? string The session id that the process's `get_state` answer gave
--- @field _exit_waiters fun(code: integer|nil)[] `opts.on_exit`, then `stop`'s callbacks
local PiProcessMock = {}
PiProcessMock.__index = PiProcessMock

--- @class tests.mocks.PiProcessMock.Request
--- @field command table
--- @field callback fun(data: table|nil, err: agentic.AgentClient.Error|nil, line: string|nil)

--- @class tests.mocks.PiProcessMock.Setup
--- @field state? table Merged over `{ sessionId = <session id> }`
--- @field models? table[]
--- @field levels? string[]
--- @field commands? table[]

--- @class tests.mocks.PiProcessMock.Run
--- @field text? string The assistant's reply
--- @field stop_reason? string Its `stopReason`. Default `"stop"`
--- @field error_message? string Its `errorMessage`
--- @field aborted? boolean The run was aborted

--- Every process started since `install`, oldest first.
--- @type tests.mocks.PiProcessMock[]
PiProcessMock.processes = {}

local original_new = PiProcess.new

--- Make `PiProcess:new` start a mock, and forget the processes started
--- before.
function PiProcessMock.install()
    PiProcessMock.processes = {}
    PiProcess.new = function(_, opts)
        return PiProcessMock.new(opts)
    end
end

--- Make `PiProcess:new` start pi again.
function PiProcessMock.revert()
    PiProcess.new = original_new
end

--- Start a mock process and add it to `PiProcessMock.processes`.
--- @param opts agentic.pi.PiProcess.Opts
--- @return tests.mocks.PiProcessMock
function PiProcessMock.new(opts)
    local process = setmetatable({
        opts = opts,
        requests = {},
        sent = {},
        ui_responses = {},
        stopped = false,
        exited = false,
        _exit_waiters = { opts.on_exit },
    }, PiProcessMock)
    table.insert(PiProcessMock.processes, process)
    return process
end

--- The process started last. Raises when none was.
--- @return tests.mocks.PiProcessMock
function PiProcessMock.last()
    return assert(
        PiProcessMock.processes[#PiProcessMock.processes],
        "no pi process"
    )
end

--- The last process whose setup answer gave `session_id`. Raises when none
--- did.
--- @param session_id string
--- @return tests.mocks.PiProcessMock
function PiProcessMock.of(session_id)
    for i = #PiProcessMock.processes, 1, -1 do
        local process = PiProcessMock.processes[i]
        if process.session_id == session_id then
            return process
        end
    end
    error("no pi process of session " .. session_id)
end

--- The last process started to resume `session_id`. Raises when none was.
--- @param session_id string
--- @return tests.mocks.PiProcessMock
function PiProcessMock.resuming(session_id)
    for i = #PiProcessMock.processes, 1, -1 do
        local process = PiProcessMock.processes[i]
        if process:resumed_session() == session_id then
            return process
        end
    end
    error("no pi process resumes " .. session_id)
end

--- The commands of type `type` that the processes received, oldest process
--- first.
--- @param type string
--- @return table[] commands
function PiProcessMock.sent_of(type)
    local commands = {}
    for _, process in ipairs(PiProcessMock.processes) do
        for _, command in ipairs(process.sent) do
            if command.type == type then
                table.insert(commands, command)
            end
        end
    end
    return commands
end

--- Hold a command until the test answers it. After `stop`, the callback
--- fails with `TRANSPORT_ERROR` on the next event-loop iteration, as pi's
--- stdin is closed.
--- @param command table
--- @param callback fun(data: table|nil, err: agentic.AgentClient.Error|nil)
function PiProcessMock:request(command, callback)
    if self.stopped or self.exited then
        vim.schedule(function()
            callback(nil, {
                code = AgentClient.ERROR_CODES.TRANSPORT_ERROR,
                message = "pi is not running",
            })
        end)
        return
    end
    table.insert(self.sent, command)
    table.insert(self.requests, { command = command, callback = callback })
end

--- @param id string
--- @param response table
function PiProcessMock:respond_ui(id, response)
    table.insert(self.ui_responses, { id = id, response = response })
end

--- Close the process's stdin: it exits on the next event-loop iteration, as
--- pi does. `on_exit` runs after the exit, also when the process has
--- already exited.
--- @param on_exit fun()|nil
function PiProcessMock:stop(on_exit)
    if on_exit then
        if self.exited then
            vim.schedule(on_exit)
        else
            table.insert(self._exit_waiters, on_exit)
        end
    end
    if self.stopped or self.exited then
        return
    end
    self.stopped = true
    vim.schedule(function()
        self:exit()
    end)
end

--- Simulate the process exit: the unanswered commands fail with
--- `TRANSPORT_ERROR`, then `opts.on_exit` and `stop`'s callbacks run.
--- Runs once.
function PiProcessMock:exit()
    if self.exited then
        return
    end
    self.exited = true
    local requests = self.requests
    self.requests = {}
    for _, request in ipairs(requests) do
        request.callback(nil, {
            code = AgentClient.ERROR_CODES.TRANSPORT_ERROR,
            message = "pi exited",
        })
    end
    local waiters = self._exit_waiters
    self._exit_waiters = {}
    for _, waiter in ipairs(waiters) do
        waiter(nil)
    end
end

--- Remove the oldest unanswered command of type `type`. Raises when there
--- is none.
--- @param type string
--- @return tests.mocks.PiProcessMock.Request
function PiProcessMock:take(type)
    for i, request in ipairs(self.requests) do
        if request.command.type == type then
            return table.remove(self.requests, i)
        end
    end
    error("no unanswered " .. type .. " command")
end

--- Answer the oldest unanswered command of type `type` with success, and
--- the response's JSON line, whose key order is arbitrary. Raises when
--- there is none.
--- @param type string
--- @param data table|nil The response's `data`. Default `{}`, as `PiProcess` gives a response without one
function PiProcessMock:answer(type, data)
    data = data or {}
    self:take(type).callback(
        data,
        nil,
        vim.json.encode({
            type = "response",
            command = type,
            success = true,
            data = data,
        })
    )
end

--- Fail the oldest unanswered command of type `type`, as pi fails a
--- command: `INTERNAL_ERROR` with pi's `error` text. Raises when there is
--- none.
--- @param type string
--- @param message string pi's `error`
function PiProcessMock:fail(type, message)
    self:take(type).callback(nil, {
        code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
        message = message,
    })
end

--- Answer `get_state`, `get_available_models`,
--- `get_available_thinking_levels` and `get_commands`, in this order, and
--- set `session_id`. The commands end with the permission extension's, as
--- every pi process the plugin starts has it. Raises when one of them is not
--- unanswered.
--- @param session_id string
--- @param setup tests.mocks.PiProcessMock.Setup|nil Overrides of the empty defaults
function PiProcessMock:answer_setup(session_id, setup)
    setup = setup or {}
    self.session_id = session_id
    self:answer(
        "get_state",
        vim.tbl_extend("force", { sessionId = session_id }, setup.state or {})
    )
    self:answer("get_available_models", { models = setup.models or {} })
    self:answer(
        "get_available_thinking_levels",
        { levels = setup.levels or {} }
    )
    local commands = vim.list_extend({}, setup.commands or {})
    table.insert(commands, {
        name = PiPermission.COMMAND,
        source = "extension",
        sourceInfo = { path = "/extensions/permissions.ts" },
    })
    self:answer("get_commands", { commands = commands })
end

--- The value of the argument `flag` the process started with.
--- @param flag string
--- @return string|nil
function PiProcessMock:arg(flag)
    local args = self.opts.args
    for i, arg in ipairs(args) do
        if arg == flag then
            return args[i + 1]
        end
    end
    return nil
end

--- The id of the session the process resumes: its `--session` argument, or
--- for a session file there, the id that ends the file's name
--- (`PiSessions.id_of_file`).
--- @return string|nil
function PiProcessMock:resumed_session()
    local session = self:arg("--session")
    return session and (PiSessions.id_of_file(session) or session)
end

--- Send session events, in order. An event given as its JSON line goes
--- with that line, as pi's stdout gives it; one given as a table goes with
--- its encoding, whose key order is arbitrary.
--- @param events (table|string)[] pi session events
function PiProcessMock:emit(events)
    for _, event in ipairs(events) do
        if type(event) == "string" then
            self.opts.on_event(vim.json.decode(event), event)
        else
            self.opts.on_event(event, vim.json.encode(event))
        end
    end
end

--- Send an `extension_ui_request`.
--- @param request table Its fields other than `type`
function PiProcessMock:ui_request(request)
    self.opts.on_ui_request(
        vim.tbl_extend("force", { type = "extension_ui_request" }, request)
    )
end

--- Ask permission for a tool call, as the permission extension does: a
--- request record, then the prompt.
--- @param id string The prompt's id
--- @param record table An `agentic.pi.PiPermission.Request`; `causes` defaults to none
function PiProcessMock:ask_permission(id, record)
    self:emit({
        {
            type = "entry_appended",
            entry = {
                type = "custom",
                customType = PiPermission.REQUEST_ENTRY,
                data = vim.tbl_extend("keep", record, { causes = {} }),
            },
        },
    })
    self:ui_request({
        id = id,
        method = "select",
        title = "Allow " .. tostring(record.toolName),
        options = vim.tbl_map(function(option_id)
            return PiPermission.LABELS[option_id]
        end, PiPermission.OPTION_IDS),
    })
end

--- Send a tool call's decision record, as the permission extension does.
--- @param record table An `agentic.pi.PiPermission.Decision`; fields left out default to an allowed call with no causes
function PiProcessMock:decide(record)
    self:emit({
        {
            type = "entry_appended",
            entry = {
                type = "custom",
                customType = PiPermission.DECISION_ENTRY,
                data = vim.tbl_extend("keep", record, {
                    allow = true,
                    causes = {},
                    input = {},
                    readOnly = false,
                    leaves = {},
                    effects = {},
                }),
            },
        },
    })
end

--- The events of one agent run: a user message, an assistant message with
--- `run.text` and the given stop reason, then `agent_settled`.
--- @param run tests.mocks.PiProcessMock.Run|nil
--- @return table[] events
function PiProcessMock.run_events(run)
    run = run or {}
    local events = {
        { type = "agent_start" },
        { type = "message_start", message = { role = "user" } },
        { type = "message_start", message = { role = "assistant" } },
    }
    if run.text then
        table.insert(events, {
            type = "message_update",
            assistantMessageEvent = { type = "text_delta", delta = run.text },
        })
    end
    table.insert(events, {
        type = "message_end",
        message = {
            role = "assistant",
            stopReason = run.stop_reason or "stop",
            errorMessage = run.error_message,
        },
    })
    table.insert(events, { type = "agent_settled", aborted = run.aborted })
    return events
end

return PiProcessMock
