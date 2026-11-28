--- @diagnostic disable: invisible, missing-fields, assign-type-mismatch, need-check-nil, undefined-field, param-type-mismatch, return-type-mismatch
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

local Recovery = require("agentic.session_recovery")
local SessionManager = require("agentic.session_manager")

describe("agentic.session_recovery", function()
    describe("session renewal", function()
        --- `on_closed` of each `close_session`, by session id.
        --- @type table<string, fun()>
        local close_answers
        --- A client shared by the sessions.
        local client

        before_each(function()
            close_answers = {}
            client = {
                stop = spy.new(function() end),
                close_session = spy.new(function(_self, session_id, on_closed)
                    close_answers[session_id] = on_closed
                end),
            }
        end)

        --- A session on `agent` holding ACP session `session_id`.
        --- @param id integer `SessionManager.id`
        --- @param session_id string|nil
        --- @param agent table|nil Default the shared client
        --- @return agentic.SessionManager
        local function make_session(id, session_id, agent)
            local session = {
                id = id,
                session_id = session_id,
                destroyed = false,
                _session_epoch = 0,
                agent = agent or client,
                chat_history = {
                    chat_id = session_id,
                    session_id = session_id,
                    timestamp = 1,
                    messages = { { type = "user", text = "hi" } },
                },
                permission_manager = {
                    cancel_requests = spy.new(function() end),
                },
                todo_list = { clear = function() end },
                config_options = {
                    current_model_id = function()
                        return "live"
                    end,
                },
                _reapply_model = function() end,
                new_session = spy.new(function(self, opts)
                    self._session_epoch = self._session_epoch + 1
                    if opts.on_created then
                        opts.on_created()
                    end
                end),
            } --[[@as agentic.SessionManager]]
            return session
        end

        describe("renew_session", function()
            it("reapplies the model that ran before the renewal", function()
                local session = make_session(1, "old")
                local order = {}
                session._reapply_model = function(_, model_id)
                    table.insert(order, "reapply " .. model_id)
                end

                Recovery.renew_session(session, function()
                    table.insert(order, "on_created")
                end)
                -- The new session's options hold no model yet when it is created.
                session.config_options.current_model_id = function() end
                close_answers.old()

                assert.same({ "reapply live", "on_created" }, order)
            end)

            it("creates the new session after the old one closes", function()
                local session = make_session(1, "old")
                local history = session.chat_history
                local created = spy.new(function() end)

                Recovery.renew_session(session, created)

                assert.equal(client, session.agent)
                assert.is_nil(session.session_id)
                assert
                    .spy(session.permission_manager.cancel_requests).was
                    .called(1)
                assert.equal("old", client.close_session.calls[1][2])
                assert.spy(session.new_session).was.called(0)

                close_answers.old()

                local opts = session.new_session.calls[1][2]
                assert.equal(history, opts.history)
                assert.is_true(opts.quiet_welcome)
                assert.spy(created).was.called(1)
            end)

            it("creates nothing for a session destroyed meanwhile", function()
                local session = make_session(1, "old")

                Recovery.renew_session(session)
                session.destroyed = true
                close_answers.old()

                assert.spy(session.new_session).was.called(0)
            end)

            it("creates nothing for a session that moved on", function()
                local session = make_session(1, "old")

                Recovery.renew_session(session)
                session._session_epoch = session._session_epoch + 1
                close_answers.old()

                assert.spy(session.new_session).was.called(0)
            end)

            it("creates at once without a session id", function()
                local session = make_session(1, nil)

                Recovery.renew_session(session)

                assert.spy(client.close_session).was.called(0)
                assert.spy(session.new_session).was.called(1)
            end)

            it("leaves the shared client running", function()
                local session = make_session(1, "old")
                local sibling = make_session(2, "other")

                Recovery.renew_session(session)
                close_answers.old()

                assert.spy(client.stop).was.called(0)
                assert.equal(client, sibling.agent)
                assert.equal("other", sibling.session_id)
            end)
        end)
    end)

    describe("prompts put back in the input", function()
        local ChatWidget = require("agentic.ui.chat_widget")
        local UsageLimit = require("agentic.acp.usage_limit")
        local Config = require("agentic.config")
        local MiniTest = require("mini.test")
        local original_key
        local original_fork_key
        local last_owner_id = 9000
        --- @type agentic.SessionManager.PanelContext
        local NO_CONTEXT = { selections = {}, files = {}, diagnostics = {} }
        local FORK_ACTION =
            "The refused prompt stays in this session. Fork before it with [<F>] on its turn."

        before_each(function()
            original_key = Config.keymaps.widget.switch_model
            original_fork_key = Config.keymaps.agent.fork
            Config.keymaps.widget.switch_model = "<M>"
            Config.keymaps.agent.fork = { { "<F>", mode = "n" }, "<G>" }
        end)

        after_each(function()
            Config.keymaps.widget.switch_model = original_key
            Config.keymaps.agent.fork = original_fork_key
        end)

        --- A session over a real widget whose input holds `lines`, each
        --- `{ sr, er }` of `queued` tagged as a queued region, recording what
        --- goes into its context panels and chat.
        --- @param lines string[]
        --- @param queued integer[][]
        --- @return agentic.SessionManager session
        --- @return table sink
        local function make_session(lines, queued)
            local sink = {
                actions = {},
                selections = {},
                files = {},
                diagnostics = {},
            }
            last_owner_id = last_owner_id + 1
            local widget = ChatWidget:new(
                last_owner_id,
                "c" .. last_owner_id,
                function() end
            )
            MiniTest.finally(function()
                widget:destroy()
            end)
            local input = widget.buf_nrs.input
            vim.api.nvim_buf_set_lines(input, 0, -1, false, lines)
            for _, range in ipairs(queued) do
                widget.input_dispatch:_queue_line_range(range[1], range[2])
            end
            local session = {
                widget = widget,
                code_selection = {
                    add = function(_self, selection)
                        table.insert(sink.selections, selection)
                    end,
                },
                file_list = {
                    add = function(_self, path)
                        table.insert(sink.files, path)
                    end,
                },
                diagnostics_list = {
                    add_many = function(_self, diagnostics)
                        vim.list_extend(sink.diagnostics, diagnostics)
                    end,
                },
                message_writer = {
                    write_error_action = function(_self, text)
                        table.insert(sink.actions, text)
                    end,
                },
                agent = {
                    auto_continue_on_usage_limit = function()
                        return sink.auto_continue ~= false
                    end,
                },
                _queue_input = SessionManager._queue_input,
                _withdraw_auto_continue = SessionManager._withdraw_auto_continue,
            }
            return session, --[[@as agentic.SessionManager]]
                sink
        end

        --- @param session agentic.SessionManager
        --- @return string[]
        local function input_lines(session)
            local input = session.widget.buf_nrs.input
            return vim.api.nvim_buf_get_lines(input, 0, -1, false)
        end

        --- Queued regions of the session's input as `{ start_row, end_row }`
        --- pairs in buffer order.
        --- @param session agentic.SessionManager
        --- @return integer[][]
        local function tags(session)
            local ns = vim.api.nvim_create_namespace("agentic_queued_region")
            local marks = vim.api.nvim_buf_get_extmarks(
                session.widget.buf_nrs.input,
                ns,
                0,
                -1,
                { details = true }
            )
            return vim.tbl_map(function(m)
                return { m[2], m[4].end_row }
            end, marks)
        end

        describe("requeue_limited_prompt", function()
            it(
                "puts the text above the queue, tagged, with its context",
                function()
                    local session, sink = make_session(
                        { "draft", "", "queued" },
                        { { 2, 2 } }
                    )

                    Recovery.requeue_limited_prompt(session, "limited", {
                        selections = {},
                        files = { "/a.lua" },
                        diagnostics = {},
                    })

                    assert.same(
                        { "draft", "", "limited", "", "queued" },
                        input_lines(session)
                    )
                    assert.same({ { 2, 2 }, { 4, 4 } }, tags(session))
                    assert.same({ "/a.lua" }, sink.files)
                    assert.same({}, sink.actions)
                end
            )

            it("leaves no room for an automatic continue", function()
                local session = make_session({}, {})
                local limit = UsageLimit:new(function() end)
                limit.lifts_at = os.time() + 600

                Recovery.requeue_limited_prompt(session, "limited", NO_CONTEXT)
                Recovery.offer_auto_continue(session, limit)

                assert.same({ "limited" }, input_lines(session))
                assert.is_nil(session._continue_mark)
            end)
        end)

        describe("return_as_draft", function()
            it("drafts the text on top, keeping the queue tagged", function()
                local session, sink = make_session({ "queued" }, { { 0, 0 } })

                Recovery.return_as_draft(session, "limited", {
                    selections = {},
                    files = { "/a.lua" },
                    diagnostics = {},
                })

                assert.same({ "limited", "", "queued" }, input_lines(session))
                assert.same({ { 2, 2 } }, tags(session))
                assert.same({ "/a.lua" }, sink.files)
                assert.same({}, sink.actions)
            end)
        end)

        describe("offer_auto_continue", function()
            --- @param attempt integer
            --- @return agentic.acp.UsageLimit
            local function limit_at(attempt)
                local limit = UsageLimit:new(function() end)
                limit.attempt = attempt
                -- Reads as 10m through a second boundary.
                limit.lifts_at = os.time() + 630
                return limit
            end

            it(
                "queues continue in a blank input and says when it sends",
                function()
                    local session, sink = make_session({}, {})

                    Recovery.offer_auto_continue(session, limit_at(1))

                    assert.same({ "continue" }, input_lines(session))
                    assert.same({ { 0, 0 } }, tags(session))
                    assert.is_not_nil(session._continue_mark)
                    assert.same(
                        { "Usage limit: queued prompts send in 10m." },
                        sink.actions
                    )
                end
            )

            it("names a repeat attempt", function()
                local session, sink = make_session({}, {})

                Recovery.offer_auto_continue(session, limit_at(2))

                assert.same({
                    "Usage limit: queued prompts send in 10m (attempt 2/3).",
                }, sink.actions)
            end)

            it("queues nothing with draft or queued text", function()
                for _, setup in ipairs({
                    { { "draft" }, {} },
                    { { "queued" }, { { 0, 0 } } },
                }) do
                    local session = make_session(setup[1], setup[2])

                    Recovery.offer_auto_continue(session, limit_at(1))

                    assert.same(setup[1], input_lines(session))
                    assert.is_nil(session._continue_mark)
                end
            end)

            it("queues nothing while the input is typed in", function()
                local session = make_session({}, {})
                local input = session.widget.buf_nrs.input
                local in_insert = spy.stub(
                    require("agentic.utils.buf_helpers"),
                    "in_insert_mode"
                )
                in_insert:returns(true)
                local current = spy.stub(vim.api, "nvim_get_current_buf")
                current:returns(input)
                MiniTest.finally(function()
                    in_insert:revert()
                    current:revert()
                end)

                Recovery.offer_auto_continue(session, limit_at(1))

                assert.is_nil(session._continue_mark)
            end)

            it("queues nothing, with no attempt count, when off", function()
                local session, sink = make_session({}, {})
                sink.auto_continue = false

                Recovery.offer_auto_continue(session, limit_at(2))

                assert.same({ "" }, input_lines(session))
                assert.same(
                    { "Usage limit: queued prompts send in 10m." },
                    sink.actions
                )
            end)

            it("gives up after MAX_ATTEMPTS", function()
                local session, sink = make_session({}, {})

                Recovery.offer_auto_continue(
                    session,
                    limit_at(UsageLimit.MAX_ATTEMPTS + 1)
                )

                assert.same({ "" }, input_lines(session))
                assert.equal(
                    "Auto-continue gave up after 3 attempts.",
                    sink.actions[2]
                )
            end)

            -- The automatic "continue" drains as a prompt; the limit can
            -- turn it away again.
            it("withdraws a turned-away continue on giving up", function()
                local session = make_session({ "mine" }, { { 0, 0 } })
                session._continue_mark = 1
                Recovery.requeue_limited_prompt(session, "continue", NO_CONTEXT)
                assert.same({ "continue", "", "mine" }, input_lines(session))

                Recovery.offer_auto_continue(
                    session,
                    limit_at(UsageLimit.MAX_ATTEMPTS + 1)
                )

                assert.same({ "mine" }, input_lines(session))
                assert.is_nil(session._continue_mark)
            end)

            it("keeps focus and mode", function()
                local session = make_session({}, {})
                local win = vim.api.nvim_get_current_win()
                local mode = vim.api.nvim_get_mode().mode

                Recovery.offer_auto_continue(session, limit_at(1))

                assert.equal(win, vim.api.nvim_get_current_win())
                assert.equal(mode, vim.api.nvim_get_mode().mode)
            end)
        end)

        describe("restore_refused_prompt", function()
            it("returns the text with its context", function()
                local session, sink = make_session({}, {})

                Recovery.restore_refused_prompt(session, "refused", {
                    selections = { { lines = { "x" } } },
                    files = { "/a.lua" },
                    diagnostics = { { message = "d" } },
                })

                assert.same({ "refused" }, input_lines(session))
                assert.is_true(vim.bo[session.widget.buf_nrs.input].modified)
                assert.same({ { lines = { "x" } } }, sink.selections)
                assert.same({ "/a.lua" }, sink.files)
                assert.same({ { message = "d" } }, sink.diagnostics)
            end)

            it("leaves the queue as draft below the text", function()
                local session, sink = make_session(
                    { "one", "", "two", "draft" },
                    { { 0, 0 }, { 2, 2 } }
                )
                session._continue_mark = 1

                Recovery.restore_refused_prompt(session, "refused", NO_CONTEXT)

                assert.same(
                    { "refused", "", "one", "", "two", "draft" },
                    input_lines(session)
                )
                assert.equal(
                    0,
                    session.widget.input_dispatch:queued_block_count()
                )
                assert.is_nil(session._continue_mark)
                assert.same({
                    "Prompt returned to the input. Switch model with [<M>] to send it again.",
                    FORK_ACTION,
                    "2 queued prompt(s) left as draft.",
                }, sink.actions)
            end)

            it("counts a held bufferless prompt as queued", function()
                local session, sink = make_session({}, {})
                session:_queue_input("held")

                Recovery.restore_refused_prompt(session, "refused", NO_CONTEXT)

                assert.same({ "refused", "", "held" }, input_lines(session))
                assert.equal(
                    "1 queued prompt(s) left as draft.",
                    sink.actions[3]
                )
            end)

            it("puts the text in the input it is given", function()
                local session = make_session({}, {})
                local other = vim.api.nvim_create_buf(false, true)
                MiniTest.finally(function()
                    vim.api.nvim_buf_delete(other, { force = true })
                end)

                Recovery.restore_refused_prompt(
                    session,
                    "refused",
                    NO_CONTEXT,
                    other
                )

                assert.same(
                    { "refused" },
                    vim.api.nvim_buf_get_lines(other, 0, -1, false)
                )
                assert.same({ "" }, input_lines(session))
            end)

            it("names no key when switching models has none", function()
                Config.keymaps.widget.switch_model = ""
                local session, sink = make_session({}, {})

                Recovery.restore_refused_prompt(session, "refused", NO_CONTEXT)

                assert.same(
                    { "Prompt returned to the input.", FORK_ACTION },
                    sink.actions
                )
            end)

            it("names no fork key when forking has none", function()
                Config.keymaps.agent.fork = ""
                local session, sink = make_session({}, {})

                Recovery.restore_refused_prompt(session, "refused", NO_CONTEXT)

                assert.same({
                    "Prompt returned to the input. Switch model with [<M>] to send it again.",
                }, sink.actions)
            end)
        end)
    end)
end)
