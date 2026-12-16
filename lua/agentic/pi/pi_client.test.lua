--- @diagnostic disable: invisible, missing-fields
local assert = require("tests.helpers.assert")
local deferred_helper = require("tests.helpers.deferred")
local spy = require("tests.helpers.spy")
local MiniTest = require("mini.test")

describe("agentic.pi.PiClient", function()
    local AgentClient = require("agentic.agent_client")
    local PiAgents = require("agentic.pi.pi_agents")
    local PiClient = require("agentic.pi.pi_client")
    local Logger = require("agentic.utils.logger")
    local PiProcessMock = require("tests.mocks.pi_process_mock")

    --- @type tests.mocks.PiProcessMock[]
    local processes
    --- @type tests.helpers.Deferred
    local deferred
    --- @type TestStub
    local notify_stub
    --- @type TestStub
    local system_stub
    --- @type TestStub
    local defer_stub
    --- @type fun()[]
    local timers
    --- @type agentic.pi.PiClient
    local client

    before_each(function()
        deferred = deferred_helper.capture()
        timers = {}
        PiProcessMock.install()
        processes = PiProcessMock.processes
        notify_stub = spy.stub(Logger, "notify")
        system_stub = spy.stub(vim, "system")
        defer_stub = spy.stub(vim, "defer_fn")
        defer_stub:invokes(function(fn)
            table.insert(timers, fn)
        end)
        client = PiClient:new(
            { command = "pi", args = {}, env = {} },
            function() end
        )
        deferred.drain()
    end)

    after_each(function()
        defer_stub:revert()
        system_stub:revert()
        notify_stub:revert()
        PiProcessMock.revert()
        deferred.revert()
    end)

    --- Answer the setup requests of `process`.
    --- @param process tests.mocks.PiProcessMock
    --- @param session_id string
    local function answer_setup(process, session_id)
        process:answer_setup(session_id, {
            state = {
                model = { provider = "litellm", id = "glm-5.3" },
                thinkingLevel = "medium",
            },
            models = {
                { provider = "litellm", id = "glm-5.3", name = "GLM" },
                { provider = "litellm", id = "kimi-k3", name = "Kimi" },
            },
            levels = { "off", "medium", "high" },
            commands = {
                {
                    name = "agent-message",
                    description = "Take a note",
                    source = "extension",
                    sourceInfo = { path = "/extensions/agents.ts" },
                },
                {
                    name = "skill:example",
                    description = "A skill",
                    source = "skill",
                    sourceInfo = { path = "/skills/example/SKILL.md" },
                },
                {
                    name = "template",
                    description = "A prompt template",
                    source = "prompt",
                    sourceInfo = { path = "/prompts/template.md" },
                },
            },
        })
    end

    --- Handlers that record what they get, in order.
    --- @return agentic.AgentClient.ClientHandlers handlers
    --- @return table[] log
    local function recording()
        local log = {}
        --- @type agentic.AgentClient.ClientHandlers
        local handlers = {
            on_message_chunk = function(chunk)
                table.insert(log, { "message_chunk", chunk })
            end,
            on_thought_chunk = function(chunk)
                table.insert(log, { "thought_chunk", chunk })
            end,
            on_commands = function(commands)
                table.insert(log, { "commands", commands })
            end,
            on_config_options = function(options)
                table.insert(log, { "config_options", options })
            end,
            on_usage = function(usage)
                table.insert(log, { "usage", usage })
            end,
            on_compaction = function(compaction)
                table.insert(log, { "compaction", compaction })
            end,
            on_tool_call = function(block)
                table.insert(log, { "tool_call", block })
            end,
            on_tool_call_update = function(update)
                table.insert(log, { "tool_call_update", update })
            end,
            on_request_permission = function(request, callback)
                table.insert(log, { "permission", request, callback })
            end,
            on_permission_decided = function(decision)
                table.insert(log, { "decided", decision })
            end,
            on_turn_state = function(state)
                table.insert(log, { "turn", state })
            end,
            on_prompt_taken = function()
                table.insert(log, { "taken" })
            end,
            on_disconnect = function()
                table.insert(log, { "disconnect" })
            end,
            on_agent_note = function(note)
                table.insert(log, { "agent_note", note })
            end,
            on_agent_request = function(op, respond)
                table.insert(log, { "agent_request", op, respond })
            end,
            on_system_message = function(message)
                table.insert(log, { "system_message", message })
            end,
            on_view = function(id, deltas)
                table.insert(log, { "view", id, deltas })
            end,
            on_session_name = function(name)
                table.insert(log, { "session_name", name })
            end,
        }
        return handlers, log
    end

    --- The entries of `log` named `name`.
    --- @param log table[]
    --- @param name string
    --- @return table[]
    local function named(log, name)
        return vim.tbl_filter(function(entry)
            return entry[1] == name
        end, log)
    end

    --- A created session "s1".
    --- @return tests.mocks.PiProcessMock process
    --- @return table[] log
    local function created()
        local handlers, log = recording()
        client:create_session("/w", handlers, function() end)
        local process = processes[#processes]
        answer_setup(process, "s1")
        return process, log
    end

    local USER = { type = "message_start", message = { role = "user" } }
    local ASSISTANT =
        { type = "message_start", message = { role = "assistant" } }

    describe("with a session id", function()
        it("starts pi on that id", function()
            client:create_session("/w", recording(), function() end, {
                session_id = "ab12cd34",
            })

            assert.equal("ab12cd34", processes[1]:arg("--session-id"))
        end)
    end)

    it("starts pi in the session's cwd with the extensions", function()
        local result
        client:create_session("/w", recording(), function(r)
            result = r
        end)
        local process = processes[1]
        local args = process.opts.args
        assert.equal("/w", process.opts.cwd)
        local names = {}
        local i = 3
        while args[i] == "--extension" do
            table.insert(names, args[i + 1]:match("/pi/(.*)$"))
            i = i + 2
        end
        assert.same({ "--mode", "rpc" }, { unpack(args, 1, 2) })
        assert.same({
            "dist/permissions.js",
            "dist/ledger.js",
            "extensions/agents/index.ts",
            "agents.ts",
            "bash.ts",
            "compaction.ts",
            "environment.ts",
            "prompt.ts",
            "tool-timings.ts",
            "views.ts",
            "worktree.ts",
        }, names)
        answer_setup(process, "s1")
        assert.equal("s1", result.sessionId)
        local model = result.configOptions[1]
        assert.equal("litellm/glm-5.3", model.currentValue)
        assert.equal("litellm/kimi-k3", model.options[2].value)
        assert.equal("medium", result.configOptions[2].currentValue)
    end)

    describe("optional extensions", function()
        --- The args of the pi process of a session, with `extensions` set.
        --- @param extensions string[]
        --- @return string[] args
        local function args_with(extensions)
            client = PiClient:new(
                { command = "pi", args = {}, env = {}, extensions = extensions },
                function() end
            )
            client:create_session("/w", recording(), function() end)
            return processes[#processes].opts.args
        end

        it("adds each named extension once, after the fixed ones", function()
            local fixed = args_with({})
            local args = args_with({ "plans", "plans" })
            local n_fixed = vim.fn.index(fixed, "--agentic-editor")
            assert.equal(#fixed + 2, #args)
            assert.same(
                vim.list_slice(fixed, 1, n_fixed),
                vim.list_slice(args, 1, n_fixed)
            )
            assert.equal("--extension", args[n_fixed + 1])
            assert.is_true(
                args[n_fixed + 2]:match("/pi/dist/plans%.js$") ~= nil
            )
        end)

        it("adds none by default", function()
            for _, arg in ipairs(args_with({})) do
                assert.is_nil(arg:match("/pi/dist/plans%.js$"))
            end
        end)

        it("fails an unknown name without starting pi", function()
            client = PiClient:new(
                { command = "pi", args = {}, env = {}, extensions = { "nope" } },
                function() end
            )
            local err
            client:create_session("/w", recording(), function(_, e)
                err = e
            end)
            assert.is_nil(err)
            deferred.drain()
            assert.equal(0, #processes)
            assert.is_true(err.message:find('"nope"', 1, true) ~= nil)
            assert.is_true(err.message:find("plans", 1, true) ~= nil)
        end)
    end)

    describe("flags", function()
        --- The args of the pi process that a session starts, with `config`
        --- merged over the test's default config.
        --- @param config table
        --- @return string[] args
        local function args_with(config)
            client = PiClient:new(
                vim.tbl_extend(
                    "force",
                    { command = "pi", args = { "--user" }, env = {} },
                    config
                ),
                function() end
            )
            client:create_session("/w", recording(), function() end)
            return processes[#processes].opts.args
        end

        --- The value after `flag` in `args`.
        --- @param args string[]
        --- @param flag string
        --- @return string
        local function value_of(args, flag)
            local i = vim.fn.index(args, flag)
            assert.is_true(i >= 0)
            return args[i + 2]
        end

        it("come after every extension, before the user's args", function()
            local args = args_with({ extensions = { "plans" } })
            local last_extension = 0
            for i, arg in ipairs(args) do
                if arg == "--extension" then
                    last_extension = i
                end
            end
            assert.equal("--agentic-editor", args[last_extension + 2])
            assert.equal("--agentic-inject", args[last_extension + 4])
            assert.equal("--agentic-nvim-server", args[last_extension + 6])
            assert.equal("--user", args[last_extension + 8])
        end)

        it("pass the Neovim server address", function()
            assert.equal(
                vim.v.servername,
                value_of(args_with({}), "--agentic-nvim-server")
            )
        end)

        it("name the editor as one argument", function()
            assert.equal(
                "Neovim " .. tostring(vim.version()),
                value_of(args_with({}), "--agentic-editor")
            )
        end)

        it("pass the inject config as a JSON object", function()
            assert.equal(
                7000,
                vim.json.decode(
                    value_of(
                        args_with({ inject = { duration = 7000 } }),
                        "--agentic-inject"
                    )
                ).duration
            )
            for _, inject in ipairs({ vim.NIL, false, {} }) do
                local config = inject == vim.NIL and {} or { inject = inject }
                assert.equal(
                    "{}",
                    value_of(args_with(config), "--agentic-inject")
                )
            end
        end)
    end)

    it("advertises pi's commands, extension commands immediate", function()
        local _, log = created()
        local commands = named(log, "commands")[1][2]
        assert.same(
            {
                { "skill:example", false },
                { "template", false },
                { "grant", true },
            },
            vim.tbl_map(function(command)
                return { command.name, command.immediate == true }
            end, commands)
        )
    end)

    it("keeps the path of the file that defines each command", function()
        local _, log = created()
        local commands = named(log, "commands")[1][2]
        assert.equal("/skills/example/SKILL.md", commands[1].path)
        assert.equal("/prompts/template.md", commands[2].path)
    end)

    it("starts pi with the model, thinking level and parent given", function()
        client:create_session("/w", recording(), function() end, {
            model = "litellm/kimi-k3",
            thinking = "high",
            parent_session_id = "p1",
        })
        local args = processes[1].opts.args
        assert.same({
            "--model",
            "litellm/kimi-k3",
            "--thinking",
            "high",
            "--agent-parent",
            "p1",
        }, vim.list_slice(args, #args - 5))

        client:create_session("/w", recording(), function() end, {
            thinking = "off",
            name = "my work",
        })
        args = processes[2].opts.args
        assert.same(
            { "--thinking", "off", "--name", "my work" },
            vim.list_slice(args, #args - 3)
        )
    end)

    describe("session name", function()
        it("is the setup state's name", function()
            client:create_session("/w", recording(), function() end)
            processes[1]:answer_setup(
                "s1",
                { state = { sessionName = "saved" } }
            )

            assert.equal("saved", client:name("s1"))
        end)

        it("follows session_info_changed and tells the subscriber", function()
            local process, log = created()
            assert.is_nil(client:name("s1"))

            process:emit({ { type = "session_info_changed", name = "set" } })
            assert.equal("set", client:name("s1"))
            process:emit({ { type = "session_info_changed" } })
            assert.is_nil(client:name("s1"))

            assert.same(
                { { "session_name", "set" }, { "session_name" } },
                named(log, "session_name")
            )
        end)

        it("is set with set_session_name, answered by pi", function()
            local process = created()
            local answered = false
            client:set_session_name("s1", "new", function(err)
                assert.is_nil(err)
                answered = true
            end)

            local sent = process:take("set_session_name")
            assert.equal("new", sent.command.name)
            sent.callback({})
            assert.is_true(answered)
        end)
    end)

    describe("agent operations", function()
        local SPAWN = { op = "spawn", prompt = "do it" }

        --- @param process tests.mocks.PiProcessMock
        local function ask_spawn(process)
            process:ui_request({
                id = "u1",
                method = "input",
                title = PiAgents.TITLE_PREFIX .. vim.json.encode(SPAWN),
            })
        end

        it("go to the subscriber, which answers them", function()
            local process, log = created()
            ask_spawn(process)
            local request = named(log, "agent_request")[1]
            assert.same(SPAWN, request[2])
            request[3]({ id = "s2" }, nil)
            assert.same({
                { id = "u1", response = { value = '{"id":"s2"}' } },
            }, process.ui_responses)
        end)

        it("fail without a subscriber that takes them", function()
            local handlers = recording()
            handlers.on_agent_request = nil
            client:create_session("/w", handlers, function() end)
            local process = processes[1]
            answer_setup(process, "s1")
            ask_spawn(process)
            local reply =
                vim.json.decode(process.ui_responses[1].response.value)
            assert.equal("string", type(reply.error))
        end)
    end)

    it("sends a note outside the turns", function()
        local process, log = created()
        --- @type agentic.pi.PiAgents.Note
        local note = { customType = "agent-message", text = "hi", from = "s0" }
        local errs = {}
        client:send_note("s1", note, function(err)
            table.insert(errs, err or false)
        end)
        local prompt = process:take("prompt")
        assert.equal(PiAgents.note_command(note), prompt.command.message)
        prompt.callback({ disposition = "handled" })
        assert.same({ false }, errs)
        assert.same({}, named(log, "turn"))
        assert.same({}, named(log, "taken"))

        client:send_note("gone", note, function(err)
            table.insert(errs, err)
        end)
        deferred.drain()
        assert.equal(AgentClient.ERROR_CODES.TRANSPORT_ERROR, errs[2].code)
    end)

    it("sends a command at once, outside the turns", function()
        local process, log = created()
        local errs = {}
        client:send_command("s1", "/grant root", function(err)
            table.insert(errs, err or false)
        end)
        local prompt = process:take("prompt")
        assert.equal("/grant root", prompt.command.message)
        assert.is_nil(prompt.command.streamingBehavior)
        prompt.callback({ disposition = "handled" })
        assert.same({ false }, errs)
        assert.same({}, named(log, "turn"))
        assert.same({}, named(log, "taken"))
    end)

    it("sends a view command outside the turns", function()
        local process, log = created()
        local errs = {}
        client:send_view("s1", "open", "tool:bash", function(err)
            table.insert(errs, err or false)
        end)
        local prompt = process:take("prompt")
        assert.equal("/view open tool:bash", prompt.command.message)
        prompt.callback({ disposition = "handled" })
        assert.same({ false }, errs)
        assert.same({}, named(log, "turn"))
    end)

    it("gives view pushes to the subscriber, unanswered", function()
        local process, log = created()
        process:ui_request({
            id = "u1",
            method = "setWidget",
            widgetKey = "agentic-view:tool:bash",
            widgetLines = { '{"type":"reset"}' },
        })
        process:ui_request({
            id = "u2",
            method = "setWidget",
            widgetKey = "agentic-view:tool:bash",
        })
        assert.same({
            { "view", "tool:bash", { { type = "reset" } } },
            { "view", "tool:bash" },
        }, named(log, "view"))
        assert.same({}, process.ui_responses)
    end)

    --- A raw `message_end` line of a system message, with its sections in
    --- the order given.
    --- @param sections string JSON members of `sections`, in order
    --- @param tools string|nil JSON members after `sections`
    --- @return string
    local function system_line(sections, tools)
        return '{"type":"message_end","message":{"role":"system",'
            .. '"content":"","sections":{'
            .. sections
            .. "}"
            .. (tools and ("," .. tools) or "")
            .. ',"timestamp":1}}'
    end

    local SOURCES = {
        type = "entry_appended",
        entry = {
            type = "custom",
            customType = "agentic-file-copies",
            data = { files = { { path = "/pi/SYSTEM.md", text = "Host." } } },
        },
    }

    it("reports system messages in pi's order, files as paths", function()
        local process, log = created()
        process:emit({
            SOURCES,
            system_line(
                '"preamble":"Host.","rules":"<rules>\\n- a\\n</rules>","cwd":"<cwd>\\n/w\\n</cwd>"',
                '"toolsAdded":[{"name":"read"},{"name":"bash"}]'
            ),
            system_line('"rules":null', '"toolsRemoved":[{"name":"bash"}]'),
        })
        assert.same({
            {
                "system_message",
                {
                    text = "`/pi/SYSTEM.md`\n\n<rules>\n- a\n</rules>\n\n<cwd>\n/w\n</cwd>",
                    update = false,
                    tools_added = { "read", "bash" },
                    tools_removed = {},
                },
            },
            {
                "system_message",
                {
                    text = 'Removed system prompt section "rules".',
                    update = true,
                    tools_added = {},
                    tools_removed = { "bash" },
                },
            },
        }, named(log, "system_message"))
    end)

    it(
        "reports the first system message of a loaded session as a change",
        function()
            local handlers, log = recording()
            client:load_session("s1", "/w", {}, handlers, function() end)
            local process = processes[#processes]
            answer_setup(process, "s1")
            process:emit({ system_line('"skills":"x"') })
            assert.same({
                text = 'Updated system prompt section "skills":\n\nx',
                update = true,
                tools_added = {},
                tools_removed = {},
            }, named(log, "system_message")[1][2])
        end
    )

    it(
        "reports the first system message of a fork of a file as a change",
        function()
            local handlers, log = recording()
            client:create_session("/w", handlers, function() end, {
                fork_from = "/s/a_s0.jsonl",
            })
            local process = processes[#processes]
            local args = process.opts.args
            assert.same(
                { "--fork", "/s/a_s0.jsonl" },
                vim.list_slice(args, #args - 1)
            )
            answer_setup(process, "s1")
            process:emit({ system_line('"skills":"x"') })
            assert.is_true(named(log, "system_message")[1][2].update)
        end
    )

    it("names Claude Code's part before the bridge's first prompt", function()
        local handlers, log = recording()
        client:create_session("/w", handlers, function() end)
        local process = processes[#processes]
        process:answer_setup("s1", {
            state = { model = { provider = "claude-bridge", id = "opus" } },
            models = { { provider = "claude-bridge", id = "opus" } },
        })
        process:emit({
            system_line('"preamble":"Host."'),
            system_line('"skills":"x"'),
        })
        local messages = named(log, "system_message")
        assert.equal("Claude Code", messages[1][2].preset)
        assert.is_nil(messages[2][2].preset)
    end)

    it("names Claude Code's preset of a bridge model", function()
        assert.equal(
            "Claude Code",
            client:system_prompt_preset("claude-bridge/opus")
        )
        assert.is_nil(client:system_prompt_preset("litellm/glm-5.3"))
        assert.is_nil(client:system_prompt_preset(nil))
    end)

    it("reports a note the agent took in", function()
        local process, log = created()
        process:emit({
            {
                type = "message_end",
                message = {
                    role = "custom",
                    customType = "agent-report",
                    content = "From agent s2:\n\ndone",
                    details = { from = "s2", text = "done" },
                },
            },
            {
                type = "message_end",
                message = {
                    role = "custom",
                    customType = "agent-message",
                    content = "x",
                    details = {
                        from = "s3",
                        text = "hi",
                        title = "T",
                        cwd = "/r",
                    },
                },
            },
            {
                type = "message_end",
                message = { role = "custom", customType = "other" },
            },
        })
        assert.same({
            {
                "agent_note",
                { customType = "agent-report", from = "s2", text = "done" },
            },
            {
                "agent_note",
                {
                    customType = "agent-message",
                    from = "s3",
                    text = "hi",
                    title = "T",
                    cwd = "/r",
                },
            },
        }, named(log, "agent_note"))
    end)

    it("sends a prompt with its delivery", function()
        local process = created()
        client:send_prompt(
            "s1",
            { { type = "text", text = "hi" } },
            "followUp",
            function() end
        )
        local prompt = process:take("prompt")
        assert.equal("followUp", prompt.command.streamingBehavior)
    end)

    it("runs a turn with text, thinking and a bash call", function()
        local process, log = created()
        local answered
        client:send_prompt(
            "s1",
            { { type = "text", text = "hi" } },
            "steer",
            function(r, e)
                answered = { r, e }
            end
        )
        local prompt = process:take("prompt")
        assert.equal("hi", prompt.command.message)
        assert.equal("steer", prompt.command.streamingBehavior)
        prompt.callback({ disposition = "started" })
        process:emit({
            { type = "agent_start" },
            USER,
            ASSISTANT,
            {
                type = "message_update",
                assistantMessageEvent = {
                    type = "thinking_delta",
                    delta = "hm",
                },
            },
            {
                type = "message_update",
                assistantMessageEvent = { type = "text_delta", delta = "ok" },
            },
            {
                type = "tool_execution_start",
                toolCallId = "c1",
                toolName = "bash",
                args = { command = "ls" },
            },
            {
                type = "tool_execution_end",
                toolCallId = "c1",
                toolName = "bash",
                isError = false,
                durationMs = 2,
                result = { content = { { type = "text", text = "a" } } },
            },
            {
                type = "message_end",
                message = { role = "assistant", stopReason = "stop" },
            },
            { type = "agent_settled", aborted = false },
        })
        assert.same({ { disposition = "started" } }, { answered[1] })
        local kinds = vim.tbl_map(function(entry)
            return entry[1] == "turn" and "turn:" .. entry[2].state or entry[1]
        end, log)
        assert.same({
            "commands",
            "turn:running",
            "taken",
            "thought_chunk",
            "message_chunk",
            "tool_call",
            "tool_call_update",
            "turn:idle",
        }, kinds)
        local chunk = named(log, "message_chunk")[1][2]
        assert.equal("s1:1", chunk.messageId)
        assert.equal("end_turn", named(log, "turn")[2][2].stop_reason)

        process:answer("get_session_stats", {
            cost = 0.5,
            contextUsage = { tokens = 100, contextWindow = 1000 },
        })
        local usage = named(log, "usage")[1][2]
        assert.same({
            used = 100,
            size = 1000,
            cost = { amount = 0.5, currency = "USD" },
        }, usage)
    end)

    it("skips usage while pi has no context estimate", function()
        local process, log = created()
        client:send_prompt(
            "s1",
            { { type = "text", text = "hi" } },
            "steer",
            function() end
        )
        process:emit({
            { type = "agent_start" },
            USER,
            { type = "agent_settled", aborted = false },
        })
        local count = #log
        process:answer("get_session_stats", {
            contextUsage = { tokens = vim.NIL, contextWindow = 1000 },
        })
        assert.equal(count, #log)
    end)

    it("ends a turn when a prompt sent mid-turn is taken in", function()
        local process, log = created()
        client:send_prompt(
            "s1",
            { { type = "text", text = "a" } },
            "steer",
            function() end
        )
        process:emit({ { type = "agent_start" }, USER })
        client:send_prompt(
            "s1",
            { { type = "text", text = "b" } },
            "steer",
            function() end
        )
        process:emit({
            {
                type = "message_end",
                message = { role = "assistant", stopReason = "stop" },
            },
            USER,
        })
        local turns = named(log, "turn")
        assert.equal(3, #turns)
        assert.same(
            { state = "idle", stop_reason = "end_turn", more = true },
            turns[2][2]
        )
        assert.equal("running", turns[3][2].state)
        assert.equal(2, #named(log, "taken"))
    end)

    it("gives each process its own set of shown notifications", function()
        client:create_session("/w", recording(), function() end)
        client:create_session("/w", recording(), function() end)
        local notice = { id = "u1", method = "notify", message = "rate" }
        processes[1]:ui_request(notice)
        processes[1]:ui_request(notice)
        processes[2]:ui_request(notice)

        local sets = vim.tbl_map(function(call)
            return call[3].shown
        end, notify_stub.calls)
        assert.equal(3, #sets)
        assert.is_true(sets[1] == sets[2])
        assert.is_true(sets[1] ~= sets[3])
    end)

    it(
        "shows a multi-replacement edit's diff before asking, then rejects",
        function()
            local dir = vim.fn.tempname()
            vim.fn.mkdir(dir, "p")
            vim.fn.writefile({ "one", "two", "three" }, dir .. "/f.txt")
            local handlers, log = recording()
            client:create_session(dir, handlers, function() end)
            local process = processes[1]
            answer_setup(process, "s1")

            process:ask_permission("u1", {
                toolCallId = "c1",
                toolName = "edit",
                cwd = dir,
                input = {
                    path = "f.txt",
                    edits = {
                        { oldText = "one", newText = "1" },
                        { oldText = "three", newText = "3" },
                    },
                },
            })
            vim.fs.rm(dir, { recursive = true })

            local update = named(log, "tool_call_update")[1][2]
            assert.same({
                hunks = {
                    {
                        old_lines = { "one", "two", "three" },
                        new_lines = { "1", "two", "3" },
                        old_start = 1,
                        new_start = 1,
                    },
                },
            }, update.diff)
            local permission = named(log, "permission")[1]
            assert.equal(dir .. "/f.txt", permission[2].toolCall.rawInput.path)
            permission[3]("reject_once")
            assert.same(
                { { id = "u1", response = { value = "Reject once" } } },
                process.ui_responses
            )
            assert.equal(1, #named(log, "tool_call_update"))
        end
    )

    describe("permission records", function()
        it("fails a session whose pi has no permission extension", function()
            local err
            client:create_session("/w", recording(), function(_, e)
                err = e
            end)
            local process = processes[1]
            process:answer("get_state", { sessionId = "s1" })
            process:answer("get_available_models", { models = {} })
            process:answer("get_available_thinking_levels", { levels = {} })
            process:answer("get_commands", { commands = {} })

            assert.is_true(err.message:find("permission extension") ~= nil)
            assert.is_true(process.stopped)
        end)

        it("gives a decision record to the subscriber", function()
            local process, log = created()
            process:decide({
                toolCallId = "c1",
                allow = false,
                causes = { { code = "deny", text = "a deny rule matches it" } },
                input = { command = "rm -f x" },
                leaves = { { name = "rm", argv = { "-f", "x" } } },
            })

            assert.same({
                tool_call_id = "c1",
                allow = false,
                causes = { { code = "deny", text = "a deny rule matches it" } },
                shell = {
                    read_only = false,
                    leaves = { { name = "rm", argv = { "-f", "x" } } },
                    effects = {},
                },
            }, named(log, "decided")[1][2])
        end)

        it("shows a select with no request record as a dialog", function()
            local process, log = created()
            local show = spy.stub(require("agentic.pi.pi_dialogs"), "show")
            MiniTest.finally(function()
                show:revert()
            end)
            process:ui_request({
                id = "u1",
                method = "select",
                title = "Pick",
                options = {
                    "Allow once",
                    "Allow always",
                    "Reject once",
                    "Reject always",
                },
            })

            assert.equal(1, show.call_count)
            assert.same({}, named(log, "permission"))
        end)

        it("pairs a prompt with its request record once", function()
            local process, log = created()
            process:ask_permission("u1", {
                toolCallId = "c1",
                toolName = "bash",
                cwd = "/w",
                input = { command = "frob" },
                causes = {
                    {
                        code = "no-allow",
                        text = "no allow rule",
                        range = { 0, 4 },
                    },
                },
            })
            local show = spy.stub(require("agentic.pi.pi_dialogs"), "show")
            MiniTest.finally(function()
                show:revert()
            end)
            process:ui_request({
                id = "u2",
                method = "select",
                title = "Again",
                options = {
                    "Allow once",
                    "Allow always",
                    "Reject once",
                    "Reject always",
                },
            })

            local permissions = named(log, "permission")
            assert.equal(1, #permissions)
            assert.same({
                {
                    code = "no-allow",
                    text = "no allow rule",
                    range = { 0, 4 },
                },
            }, permissions[1][2].causes)
            assert.equal(1, show.call_count)
        end)
    end)

    it("takes a handled prompt in a turn of its own", function()
        local process, log = created()
        local answered
        client:send_prompt(
            "s1",
            { { type = "text", text = "/x" } },
            "steer",
            function(r)
                answered = r
            end
        )
        process:answer("prompt", { disposition = "handled" })
        assert.same({ disposition = "handled" }, answered)
        assert.equal(1, #named(log, "taken"))
        local turns = named(log, "turn")
        assert.equal("running", turns[1][2].state)
        assert.equal("idle", turns[2][2].state)
    end)

    it("returns a rejected prompt with pi's error", function()
        local process, log = created()
        local err
        client:send_prompt(
            "s1",
            { { type = "text", text = "x" } },
            "steer",
            function(_, e)
                err = e
            end
        )
        process:fail("prompt", "No API key")
        assert.equal("No API key", err.message)
        assert.same({}, named(log, "taken"))
    end)

    it("sends a compaction as a turn that ends at its answer", function()
        local process, log = created()
        client:compact("s1", "Focus on tests")
        assert.same(
            { { "turn", { state = "running", compaction = true } } },
            named(log, "turn")
        )
        local request = process:take("compact")
        assert.equal("Focus on tests", request.command.customInstructions)
        process:emit({
            {
                type = "compaction_end",
                reason = "manual",
                result = { summary = "S" },
                aborted = false,
            },
        })
        assert.equal(1, #named(log, "turn"))
        request.callback({ summary = "S" })
        assert.same(
            { "turn", { state = "idle", stop_reason = "end_turn" } },
            named(log, "turn")[2]
        )

        client:compact("s1", nil)
        assert.is_nil(process:take("compact").command.customInstructions)
    end)

    it("ends a compaction with an error without a pi process", function()
        created()
        local states = {}
        client.subscribers.gone = {
            on_turn_state = function(state)
                table.insert(states, state)
            end,
        }
        client:compact("gone", nil)
        assert.same({ { state = "running", compaction = true } }, states)
        deferred.drain()
        assert.equal("idle", states[2].state)
        assert.equal("error", states[2].stop_reason)
        assert.equal(
            AgentClient.ERROR_CODES.TRANSPORT_ERROR,
            states[2].error.code
        )
    end)

    it("gives no signal for the answer of a replaced process", function()
        local process = created()
        client:compact("s1", nil)
        local request = process:take("compact")
        client:unsubscribe("s1")
        local handlers, log = recording()
        client.subscribers.s1 = handlers
        request.callback({})
        assert.same({}, log)
    end)

    it("reports a compaction's start and each kind of end", function()
        local process, log = created()
        local first = #named(log, "compaction")
        process:emit({
            { type = "compaction_start", reason = "threshold" },
            {
                type = "compaction_end",
                reason = "threshold",
                result = { summary = "WRAPPED", details = { summary = "S" } },
                aborted = false,
            },
            {
                type = "compaction_end",
                reason = "manual",
                result = { summary = "PI" },
                aborted = false,
            },
            { type = "compaction_end", reason = "manual", aborted = true },
            {
                type = "compaction_end",
                reason = "manual",
                aborted = false,
                errorMessage = "Compaction failed: Already compacted",
            },
        })
        local updates = vim.tbl_map(function(entry)
            return entry[2]
        end, vim.list_slice(named(log, "compaction"), first + 1))
        assert.same({
            { status = "in_progress" },
            {
                status = "completed",
                summary = "S",
                reason = "threshold",
            },
            {
                status = "completed",
                summary = "PI",
                reason = "manual",
            },
            { status = "cancelled", reason = "manual" },
            {
                status = "failed",
                error = "Compaction failed: Already compacted",
                reason = "manual",
            },
        }, updates)
    end)

    it("fails an audio prompt without sending it", function()
        local process = created()
        local err
        client:send_prompt(
            "s1",
            { { type = "audio", data = "", mimeType = "a" } },
            "steer",
            function(_, e)
                err = e
            end
        )
        deferred.drain()
        assert.equal(AgentClient.ERROR_CODES.INVALID_PARAMS, err.code)
        assert.equal(0, #vim.tbl_filter(function(r)
            return r.command.type == "prompt"
        end, process.requests))
    end)

    it("clears the queue before aborting and cancels queued prompts", function()
        local process = created()
        local errs = {}
        for _, prompt in ipairs({
            { "a", "started" },
            { "b", "queued" },
            { "c", "started" },
        }) do
            client:send_prompt(
                "s1",
                { { type = "text", text = prompt[1] } },
                "steer",
                function(_, e)
                    table.insert(errs, e or false)
                end
            )
            process:answer("prompt", { disposition = prompt[2] })
        end
        -- "c" is still in pi's preflight: pi may take it in after the abort.
        process:emit({ { type = "agent_start" }, USER })
        client:stop_generation("s1")
        assert.same(
            { "clear_queue" },
            vim.tbl_map(function(r)
                return r.command.type
            end, process.requests)
        )
        process:answer("clear_queue", { followUp = { "b" } })
        assert.equal(2, #errs)
        assert.is_false(errs[1])
        assert.equal(AgentClient.ERROR_CODES.REQUEST_CANCELLED, errs[2].code)
        process:take("abort")
        process:emit({ USER })
        assert.equal(3, #errs)
        assert.is_false(errs[3])
    end)

    describe("a second load of a session", function()
        it("starts once the first has answered", function()
            local results = {}
            for _ = 1, 2 do
                client:load_session("s1", "/w", {}, recording(), function(r, e)
                    table.insert(results, { r, e })
                end)
            end
            assert.equal(1, #processes)

            answer_setup(processes[1], "s1")

            assert.equal("s1", results[1][1].sessionId)
            assert.equal(2, #processes)
        end)

        it("refuses a second process while the first is open", function()
            local handlers = recording()
            local results = {}
            for _ = 1, 2 do
                client:load_session("s1", "/w", {}, handlers, function(r, e)
                    table.insert(results, { r, e })
                end)
            end
            answer_setup(processes[1], "s1")
            answer_setup(processes[2], "s1")

            assert.equal(
                AgentClient.ERROR_CODES.INTERNAL_ERROR,
                results[2][2].code
            )
            assert.is_false(processes[1].stopped)
            assert.is_true(processes[2].stopped)
            assert.equal(handlers, client.subscribers.s1)
        end)

        it(
            "waits for the first's process to exit once it is given up",
            function()
                local second = recording()
                client:load_session("s1", "/w", {}, recording(), function()
                    client:unsubscribe("s1")
                end)
                client:load_session("s1", "/w", {}, second, function() end)

                answer_setup(processes[1], "s1")

                assert.is_true(processes[1].stopped)
                assert.equal(1, #processes)
                processes[1]:exit()
                assert.equal(2, #processes)
                assert.equal(second, client.subscribers.s1)
            end
        )
    end)

    it("has pi open the session's file when given", function()
        client:load_session(
            "s1",
            "/w",
            { file = "/s/a_s1.jsonl" },
            recording(),
            function() end
        )

        assert.equal("/s/a_s1.jsonl", processes[1]:arg("--session"))
    end)

    it("passes the parent of a child agent's session", function()
        client:load_session(
            "s1",
            "/w",
            { parent_session_id = "p1" },
            recording(),
            function() end
        )

        assert.equal("p1", processes[1]:arg("--agent-parent"))
    end)

    it("fails a load that pi never answers, without a disconnect", function()
        local handlers, log = recording()
        local err
        client:load_session("s9", "/w", {}, handlers, function(_, e)
            err = e
        end)
        local process = processes[1]
        local args = process.opts.args
        assert.same({ "--session", "s9" }, { unpack(args, #args - 1, #args) })
        timers[#timers]()
        assert.equal(AgentClient.ERROR_CODES.TRANSPORT_ERROR, err.code)
        assert.is_true(process.stopped)
        assert.is_nil(client.subscribers.s9)
        process:exit()
        assert.same({}, named(log, "disconnect"))
    end)

    it("stops the process of a session given up during its creation", function()
        local result
        client:create_session("/w", recording(), function(r)
            result = r
            client:unsubscribe("s1")
        end)
        local process = processes[1]
        answer_setup(process, "s1")
        assert.equal("s1", result.sessionId)
        assert.is_true(process.stopped)
        assert.is_nil(client.subscribers.s1)
    end)

    it("waits for a stopping process before loading its session", function()
        local process = created()
        client:unsubscribe("s1")
        client:load_session("s1", "/w", {}, recording(), function() end)
        assert.equal(1, #processes)
        deferred.drain()
        assert.is_true(process.exited)
        assert.equal(2, #processes)
    end)

    it("ends the running turn, then reports a process exit", function()
        local process, log = created()
        client:send_prompt(
            "s1",
            { { type = "text", text = "a" } },
            "steer",
            function() end
        )
        process:answer("prompt", { disposition = "started" })
        process:emit({ { type = "agent_start" }, USER })
        process:exit()
        local idle = log[#log - 1]
        assert.equal("turn", idle[1])
        assert.equal("error", idle[2].stop_reason)
        assert.equal(
            AgentClient.ERROR_CODES.TRANSPORT_ERROR,
            idle[2].error.code
        )
        assert.same({ "disconnect" }, log[#log])
        assert.is_nil(client.subscribers.s1)
    end)

    it("rejects a call with invalid arguments before it runs", function()
        local process, log = created()
        process:emit({
            {
                type = "tool_execution_start",
                toolCallId = "c1",
                toolName = "edit",
                args = { path = 3 },
            },
            {
                type = "tool_execution_end",
                toolCallId = "c1",
                toolName = "edit",
                isError = true,
                result = { content = { { type = "text", text = "bad" } } },
            },
        })
        local update = named(log, "tool_call_update")[1][2]
        assert.equal("bad", update.rejection)
        assert.equal("failed", update.status)
    end)

    it("sets the model and reads the thinking levels again", function()
        local process = created()
        local result
        client:set_config_option("s1", "model", "litellm/kimi-k3", function(r)
            result = r
        end)
        local set = process:take("set_model")
        assert.equal("litellm", set.command.provider)
        assert.equal("kimi-k3", set.command.modelId)
        set.callback({ provider = "litellm", id = "kimi-k3" })
        process:answer("get_available_thinking_levels", {
            levels = { "off" },
        })
        process:answer("get_state", { thinkingLevel = "off" })
        assert.equal("litellm/kimi-k3", result.configOptions[1].currentValue)
        assert.equal("off", result.configOptions[2].currentValue)
        assert.equal(1, #result.configOptions[2].options)
    end)
end)
