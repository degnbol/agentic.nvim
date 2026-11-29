--- @diagnostic disable: invisible, missing-fields
local assert = require("tests.helpers.assert")
local deferred_helper = require("tests.helpers.deferred")
local spy = require("tests.helpers.spy")
local MiniTest = require("mini.test")

--- The `cwd` of the permission requests built here: a directory that does
--- not exist, so no script is read from it.
local REQUEST_CWD = vim.fn.tempname()

describe("agentic.BackgroundSession", function()
    local AgentInstance = require("agentic.acp.agent_instance")
    local BackgroundSession = require("agentic.background_session")
    local ChatHistory = require("agentic.ui.chat_history")
    local ChatWidget = require("agentic.ui.chat_widget")
    local Logger = require("agentic.utils.logger")
    local SessionRegistry = require("agentic.session_registry")

    --- A client that records each request and answers only when told.
    --- @class tests.FakeClient
    --- @field handlers? agentic.AgentClient.ClientHandlers
    --- @field on_created? fun(result: table|nil, err: table|nil)
    --- @field prompts { text: string, callback: fun(result: table|nil, err: table|nil) }[]
    --- @field config_sets { id: string, value: string }[]
    --- @field stops string[]
    --- @field closes string[]
    local client

    --- @type tests.helpers.Deferred
    local deferred
    --- @type TestStub
    local instance_stub
    --- @type TestStub
    local notify_stub
    --- @type TestStub
    local defer_stub
    --- @type TestStub
    local save_stub
    --- @type { fn: fun(), timer: table }[]
    local timers
    --- @type agentic.ui.ChatWidget
    local widget
    --- @type agentic.BackgroundSession[]
    local sessions
    local owner_id = 5240

    before_each(function()
        deferred = deferred_helper.capture()
        timers = {}
        sessions = {}
        client = {
            provider_config = { name = "pi" },
            prompts = {},
            config_sets = {},
            stops = {},
            closes = {},
        }
        function client:create_session(_cwd, handlers, callback)
            self.handlers = handlers
            self.on_created = callback
        end
        function client:send_prompt(_sid, prompt, _delivery, callback)
            table.insert(
                self.prompts,
                { text = prompt[1].text, callback = callback }
            )
        end
        function client:set_config_option(_sid, id, value, callback)
            table.insert(self.config_sets, { id = id, value = value })
            callback({}, nil)
        end
        function client:stop_generation(sid)
            table.insert(self.stops, sid)
        end
        function client:close_session(sid, on_closed)
            table.insert(self.closes, sid)
            on_closed()
        end

        instance_stub = spy.stub(AgentInstance, "get_instance")
        instance_stub:invokes(function(on_ready)
            on_ready(client)
            return client
        end)
        notify_stub = spy.stub(Logger, "notify")
        save_stub = spy.stub(ChatHistory, "save")
        defer_stub = spy.stub(vim, "defer_fn")
        defer_stub:invokes(function(fn)
            local timer = {
                is_closing = function()
                    return false
                end,
                stop = function() end,
                close = function() end,
            }
            table.insert(timers, { fn = fn, timer = timer })
            return timer
        end)

        owner_id = owner_id + 1
        widget = ChatWidget:new(owner_id, "c" .. owner_id, function()
            return true
        end)
    end)

    after_each(function()
        for _, session in ipairs(sessions) do
            session:destroy()
        end
        widget:destroy()
        defer_stub:revert()
        save_stub:revert()
        notify_stub:revert()
        instance_stub:revert()
        deferred.revert()
    end)

    --- @param overrides table|nil
    --- @return agentic.BackgroundSession|nil
    local function new_session(overrides)
        --- @type agentic.BackgroundSession.Opts
        local opts = vim.tbl_extend("force", {
            label = "skeptic",
            kind = "skeptic",
            cwd = vim.fn.getcwd(),
            widget = widget,
            get_config_dir = function()
                return vim.fn.tempname()
            end,
            turn_timeout_ms = 1000,
            max_refusals = 1,
            refusal_text = "Refused:\n%s",
        }, overrides or {}) --[[@as agentic.BackgroundSession.Opts]]
        local session = BackgroundSession:new(opts)
        if session then
            table.insert(sessions, session)
        end
        deferred.drain()
        return session
    end

    --- Answer session/new.
    --- @param config_options table[]|nil
    local function create(config_options)
        client.on_created({ sessionId = "bg-1", configOptions = config_options })
    end

    --- Take the current prompt in, then end its turn.
    --- @param stop_reason string
    local function end_turn(stop_reason)
        client.handlers.on_prompt_taken()
        client.handlers.on_turn_state({
            state = "idle",
            stop_reason = stop_reason,
        })
    end

    --- End the latest prompt's turn `end_turn`, or fail the prompt before the
    --- agent took it in.
    --- @param err table|nil
    local function answer(err)
        if err then
            client.prompts[#client.prompts].callback(nil, err)
        else
            end_turn("end_turn")
        end
    end

    --- @param text string
    local function message(text)
        client.handlers.on_session_update({
            sessionUpdate = "agent_message_chunk",
            content = { type = "text", text = text },
        })
    end

    --- @param id string
    --- @param command string
    --- @return agentic.acp.RequestPermission
    local function shell_request(id, command)
        return {
            sessionId = "bg-1",
            cwd = REQUEST_CWD,
            toolCall = {
                toolCallId = id,
                kind = "execute",
                rawInput = { command = command },
            },
            options = {
                { optionId = "once", kind = "allow_once", name = "Allow" },
                { optionId = "no", kind = "reject_once", name = "Reject" },
            },
        }
    end

    --- Record what `on_done` gets.
    --- @return { text: string|nil, err: string|nil }[] results
    --- @return agentic.BackgroundSession.OnDone on_done
    local function collector()
        local results = {}
        return results,
            function(text, err)
                table.insert(results, { text = text, err = err })
            end
    end

    it("asks for the unattended client", function()
        new_session()
        assert.is_true(instance_stub.calls[1][2])
    end)

    it("is nil and starts no timer without a client", function()
        instance_stub:invokes(function() end)
        assert.is_nil(new_session())
        assert.equal(0, #timers)
    end)

    it("names its transcript under the chat by its kind", function()
        local session = new_session() --[[@as agentic.BackgroundSession]]
        create()
        assert.equal(
            "agentic://c"
                .. owner_id
                .. "/skeptic/"
                .. require("agentic.utils.buffer_names").short_key("bg-1"),
            vim.api.nvim_buf_get_name(session.bufnr)
        )
    end)

    it("is no registry session and saves no history", function()
        local session = new_session() --[[@as agentic.BackgroundSession]]
        create()
        local results, on_done = collector()
        session:prompt("hi", on_done)
        message("hello")
        answer()
        assert.same({ { text = "hello" } }, results)
        assert.same({}, SessionRegistry.by_id)
        assert.equal(0, save_stub.call_count)
    end)

    it("sets the model through its config option before prompting", function()
        local session = new_session({ model = "litellm/glm" }) --[[@as agentic.BackgroundSession]]
        session:prompt("hi", function() end)
        assert.equal(0, #client.prompts)
        create({ { id = "model-opt", category = "model" } })
        assert.same(
            { { id = "model-opt", value = "litellm/glm" } },
            client.config_sets
        )
        assert.equal(1, #client.prompts)
    end)

    it("fails queued prompts without a model option", function()
        local session = new_session({ model = "litellm/glm" }) --[[@as agentic.BackgroundSession]]
        local results, on_done = collector()
        session:prompt("hi", on_done)
        create({})
        assert.same({ { err = "The session offers no model option" } }, results)
        assert.equal(0, #client.prompts)
        assert.same({ "bg-1" }, client.closes)
    end)

    it("fails queued prompts when the model set fails", function()
        function client:set_config_option(_sid, _id, _value, callback)
            callback(nil, { message = "no such model" })
        end
        local session = new_session({ model = "x" }) --[[@as agentic.BackgroundSession]]
        local results, on_done = collector()
        session:prompt("hi", on_done)
        create({ { id = "model-opt", category = "model" } })
        assert.same({ { err = "no such model" } }, results)
        assert.equal(0, #client.prompts)
        assert.same({ "bg-1" }, client.closes)
    end)

    it("ends no turn at an idle before its prompt is taken in", function()
        local session = new_session() --[[@as agentic.BackgroundSession]]
        create()
        local results, on_done = collector()
        session:prompt("hi", on_done)
        client.handlers.on_turn_state({
            state = "idle",
            stop_reason = "end_turn",
        })
        assert.same({}, results)
        answer(nil)
        assert.equal(1, #results)
    end)

    describe("permissions", function()
        --- @type agentic.BackgroundSession
        local session
        local results, on_done

        before_each(function()
            session = new_session() --[[@as agentic.BackgroundSession]]
            create()
            results, on_done = collector()
            session:prompt("check", on_done)
        end)

        it("rejects and retries with the reasons", function()
            local sent = {}
            client.handlers.on_request_permission(
                shell_request("t1", "git add x"),
                function(option_id)
                    table.insert(sent, option_id)
                end
            )
            assert.same({ "no" }, sent)

            answer()
            assert.equal(2, #client.prompts)
            assert.equal(
                "Refused:\ngit add x: no allow rule matches it",
                client.prompts[2].text
            )
            message("done")
            answer()
            assert.same({ { text = "done" } }, results)
        end)

        it("approves what the read-only policy allows", function()
            local sent = {}
            client.handlers.on_request_permission(
                shell_request("t1", "cat x"),
                function(option_id)
                    table.insert(sent, option_id)
                end
            )
            assert.same({ "once" }, sent)
        end)

        it("approves what the auto mode classifier does not flag", function()
            local request = shell_request("t1", "git add x")
            request.safeguard = { outcome = "not_flagged" }
            local sent = {}
            client.handlers.on_request_permission(request, function(option_id)
                table.insert(sent, option_id)
            end)
            assert.same({ "once" }, sent)
        end)

        it("rejects what the auto mode classifier flags", function()
            local request = shell_request("t1", "git add x")
            request.safeguard = { outcome = "flagged" }
            local sent = {}
            client.handlers.on_request_permission(request, function(option_id)
                table.insert(sent, option_id)
            end)
            assert.same({ "no" }, sent)
        end)

        it("gives up after max_refusals", function()
            for _ = 1, 2 do
                client.handlers.on_request_permission(
                    shell_request("t" .. #client.prompts, "rm y"),
                    function() end
                )
                answer()
            end
            assert.equal(2, #client.prompts)
            assert.same({ { err = "refused" } }, results)
        end)

        it("cancels a request with no reject option", function()
            local request = shell_request("t1", "rm y")
            request.options = { request.options[1] }
            local sent = {}
            client.handlers.on_request_permission(request, function(option_id)
                table.insert(sent, option_id or "cancelled")
            end)
            assert.same({ "cancelled" }, sent)
            answer()
            assert.equal(
                "Refused:\nt1: cancelled, the request offers no option to answer it",
                client.prompts[2].text
            )
        end)

        it(
            "retries when the provider cancels the turn after a reject",
            function()
                client.handlers.on_request_permission(
                    shell_request("t1", "git add x"),
                    function() end
                )
                end_turn("cancelled")
                assert.equal(2, #client.prompts)
                assert.equal(
                    "Refused:\ngit add x: no allow rule matches it",
                    client.prompts[2].text
                )
            end
        )

        it("gives up when the provider cancels at max_refusals", function()
            for i = 1, 2 do
                client.handlers.on_request_permission(
                    shell_request("t" .. i, "rm y"),
                    function() end
                )
                end_turn("cancelled")
            end
            assert.equal(2, #client.prompts)
            assert.same({ { err = "refused" } }, results)
        end)

        it("fails on a provider cancel without a reject", function()
            end_turn("cancelled")
            assert.equal(1, #client.prompts)
            assert.same({ { err = "interrupted" } }, results)
        end)

        for _, stop_reason in ipairs({ "end_turn", "cancelled" }) do
            it(
                "fails at once on a stop, with no retry on " .. stop_reason,
                function()
                    client.handlers.on_request_permission(
                        shell_request("t1", "rm y"),
                        function() end
                    )
                    session:stop()
                    assert.same({ "bg-1" }, client.stops)
                    assert.same({ { err = "interrupted" } }, results)
                    end_turn(stop_reason)
                    assert.equal(1, #client.prompts)
                    assert.equal(1, #results)
                end
            )
        end
    end)

    it("sends no cancel on a stop with no turn open", function()
        local session = new_session() --[[@as agentic.BackgroundSession]]
        create()
        session:stop()
        assert.same({}, client.stops)
    end)

    describe("tripwire", function()
        --- @type agentic.BackgroundSession
        local session

        before_each(function()
            session = new_session() --[[@as agentic.BackgroundSession]]
            create()
            session:prompt("check", function() end)
        end)

        --- @param id string
        --- @param argument string
        --- @param status string|nil Its end; default completed
        --- @param kind string|nil Default execute
        --- @param rejection string|nil The end's rejection line
        local function run_unasked(id, argument, status, kind, rejection)
            client.handlers.on_tool_call({
                tool_call_id = id,
                kind = kind or "execute",
                status = "pending",
                argument = argument,
            })
            client.handlers.on_tool_call_update({
                tool_call_id = id,
                status = status or "completed",
                rejection = rejection,
            })
        end

        it("stops on an unasked write", function()
            run_unasked("t1", "rm -r src")
            assert.equal(1, notify_stub.call_count)
            assert.same({ "bg-1" }, client.closes)
        end)

        it("stops on an unasked write that failed after it ran", function()
            run_unasked("t1", "rm -r src; false", "failed")
            assert.same({ "bg-1" }, client.closes)
        end)

        it("ignores an unasked write rejected before it ran", function()
            run_unasked("t1", "rm -r src", "failed", nil, "Rejected")
            assert.same({}, client.closes)
        end)

        it("stops on an unasked edit outside the temp dirs", function()
            run_unasked("t1", vim.fn.getcwd() .. "/README.md", nil, "edit")
            assert.same({ "bg-1" }, client.closes)
        end)

        it("ignores an unasked command the policy approves", function()
            run_unasked("t1", "cat a")
            assert.equal(0, notify_stub.call_count)
            assert.same({}, client.closes)
        end)

        it("ignores a call that asked", function()
            client.handlers.on_request_permission(
                shell_request("t1", "rm -r src"),
                function() end
            )
            run_unasked("t1", "rm -r src")
            assert.same({}, client.closes)
        end)

        -- The script ran before the check, and may have rewritten itself.
        it("reads no relative script from the session's cwd", function()
            local dir = vim.fn.tempname()
            vim.fn.mkdir(dir, "p")
            vim.fn.writefile({ "ls" }, dir .. "/run.sh")
            MiniTest.finally(function()
                vim.fs.rm(dir, { recursive = true })
            end)
            local in_dir = new_session({ cwd = dir }) --[[@as agentic.BackgroundSession]]
            create()
            in_dir:prompt("check", function() end)

            run_unasked("t1", "zsh run.sh")

            assert.same({ "bg-1" }, client.closes)
        end)
    end)

    describe("timeout", function()
        it(
            "stops the turn, keeps the session and ignores a late answer",
            function()
                local session = new_session() --[[@as agentic.BackgroundSession]]
                create()
                local results, on_done = collector()
                session:prompt("slow", on_done)
                timers[#timers].fn()
                assert.same({ "bg-1" }, client.stops)
                assert.same({ { err = "timeout" } }, results)

                session:prompt("next", on_done)
                -- The cancelled turn's output counts for no job.
                message("stale")
                client.handlers.on_request_permission(
                    shell_request("t1", "rm y"),
                    function() end
                )
                assert.equal(1, #client.prompts)
                end_turn("cancelled")
                assert.equal(2, #client.prompts)
                assert.equal(1, #results)
                message("ok")
                answer()
                assert.same({ { err = "timeout" }, { text = "ok" } }, results)
                assert.same({}, client.closes)
            end
        )

        it("gives a stop's cancel a full timeout, then destroys", function()
            local session = new_session() --[[@as agentic.BackgroundSession]]
            create()
            session:prompt("slow", function() end)
            local n_timers = #timers
            session:stop()
            assert.equal(n_timers + 1, #timers)
            session:prompt("next", function() end)
            assert.equal(1, #client.prompts)
            timers[#timers].fn()
            assert.same({ "bg-1" }, client.closes)
        end)

        it("destroys when the cancel goes unanswered", function()
            local session = new_session() --[[@as agentic.BackgroundSession]]
            create()
            session:prompt("slow", function() end)
            timers[#timers].fn()
            timers[#timers].fn()
            assert.same({ "bg-1" }, client.closes)
        end)

        it("fails queued prompts when the start never ends", function()
            instance_stub:invokes(function()
                return client
            end)
            local session = new_session() --[[@as agentic.BackgroundSession]]
            local results, on_done = collector()
            session:prompt("hi", on_done)
            timers[1].fn()
            assert.same({ { err = "timeout" } }, results)
        end)
    end)

    describe("start and end", function()
        it("answers queued prompts with a session/new error", function()
            local session = new_session() --[[@as agentic.BackgroundSession]]
            local results, on_done = collector()
            session:prompt("hi", on_done)
            client.on_created(nil, { message = "boom" })
            assert.same({ { err = "boom" } }, results)
        end)

        it("closes a session created after its destroy", function()
            local session = new_session() --[[@as agentic.BackgroundSession]]
            session:destroy()
            create()
            assert.same({ "bg-1" }, client.closes)
        end)

        --- A session whose `on_destroy` calls are recorded.
        --- @return agentic.BackgroundSession session
        --- @return { err: string|nil, ready: boolean }[] ends
        local function recorded_session()
            local ends = {}
            local session = new_session({
                on_destroy = function(err, ready)
                    table.insert(ends, { err = err, ready = ready })
                end,
            }) --[[@as agentic.BackgroundSession]]
            return session, ends
        end

        it("calls on_destroy once, after the pending prompts", function()
            local events = {}
            local session = new_session({
                on_destroy = function()
                    table.insert(events, "destroyed")
                end,
            }) --[[@as agentic.BackgroundSession]]
            session:prompt("hi", function(_, err)
                table.insert(events, err)
            end)
            session:destroy()
            session:destroy()
            assert.same({ "closed", "destroyed" }, events)
        end)

        it("gives on_destroy no error for destroy()", function()
            local session, ends = recorded_session()
            create()
            session:destroy()
            assert.same({ { ready = true } }, ends)
        end)

        it("gives on_destroy no error for a wiped transcript", function()
            local session, ends = recorded_session()
            create()
            vim.api.nvim_buf_delete(session.bufnr, { force = true })
            assert.same({ { ready = true } }, ends)
        end)

        it("gives on_destroy the error of a failed start", function()
            local _, ends = recorded_session()
            timers[1].fn()
            assert.same({ { err = "timeout", ready = false } }, ends)
        end)

        it("gives on_destroy an error on disconnect", function()
            local _, ends = recorded_session()
            create()
            client.handlers.on_disconnect()
            assert.same({ { err = "disconnected", ready = true } }, ends)
        end)

        it("answers a pending prompt with closed on disconnect", function()
            local session = new_session() --[[@as agentic.BackgroundSession]]
            create()
            local results, on_done = collector()
            session:prompt("hi", on_done)
            client.handlers.on_disconnect()
            assert.same({ { err = "closed" } }, results)
        end)
    end)

    describe("prompt_all", function()
        --- A stand-in session that records its prompts.
        --- @return table session
        local function fake()
            local session = { prompts = {} }
            function session:prompt(text, on_done)
                table.insert(self.prompts, { text = text, on_done = on_done })
            end
            return session
        end

        it("answers once every prompted session answered", function()
            local a, b, c = fake(), fake(), fake()
            local results

            BackgroundSession.prompt_all(
                { a, b, c },
                { "x", nil, "z" },
                function(r)
                    results = r
                end
            )
            a.prompts[1].on_done("ax", nil)
            assert.is_nil(results)
            c.prompts[1].on_done(nil, "timeout")

            assert.equal("x", a.prompts[1].text)
            assert.equal(0, #b.prompts)
            assert.same(
                { { text = "ax" }, false, { err = "timeout" } },
                results
            )
        end)

        it("answers at once without texts", function()
            local results

            BackgroundSession.prompt_all({ fake() }, {}, function(r)
                results = r
            end)

            assert.same({ false }, results)
        end)

        it("answers when a session is closed", function()
            local closed = new_session() --[[@as agentic.BackgroundSession]]
            closed:destroy()
            local results

            BackgroundSession.prompt_all({ closed }, { "x" }, function(r)
                results = r
            end)

            assert.same({ { err = "closed" } }, results)
        end)
    end)

    describe("transcript", function()
        --- @type agentic.BackgroundSession
        local session

        before_each(function()
            session = new_session() --[[@as agentic.BackgroundSession]]
            create()
        end)

        it("binds the stop key to the background session only", function()
            session:prompt("hi", function() end)
            vim.api.nvim_buf_call(session.bufnr, function()
                local map = vim.fn.maparg("<C-c>", "n", false, true)
                assert.equal(1, map.buffer)
                map.callback()
            end)
            assert.same({ "bg-1" }, client.stops)
        end)

        it("destroys the session on wipeout", function()
            local results, on_done = collector()
            session:prompt("hi", on_done)
            vim.api.nvim_buf_delete(session.bufnr, { force = true })
            assert.same({ "bg-1" }, client.closes)
            assert.same({ { err = "closed" } }, results)
        end)

        it("replays the history on :e", function()
            session:prompt("question", function() end)
            message("answer text")
            answer()
            local bufnr = session.bufnr --[[@as integer]]
            vim.cmd.sbuffer(bufnr)
            vim.cmd("edit")
            vim.cmd.close()
            local text = table.concat(
                vim.api.nvim_buf_get_lines(bufnr, 0, -1, false),
                "\n"
            )
            assert.truthy(text:find("question", 1, true))
            assert.truthy(text:find("answer text", 1, true))
        end)
    end)
end)
