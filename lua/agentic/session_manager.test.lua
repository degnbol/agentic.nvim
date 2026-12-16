--- @diagnostic disable: invisible, missing-fields, assign-type-mismatch, cast-local-type, param-type-mismatch, need-check-nil, inject-field
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

local AgentClient = require("agentic.agent_client")
local AgentConfigOptions = require("agentic.agent_config_options")
local AgentView = require("agentic.ui.agent_view")
local ChatWidget = require("agentic.ui.chat_widget")
local FileSystem = require("agentic.utils.file_system")
local Config = require("agentic.config")
local Deferred = require("tests.helpers.deferred")
local Budget = require("agentic.budget")
local Glyphs = require("agentic.glyphs")
local Logger = require("agentic.utils.logger")
local MiniTest = require("mini.test")
local PiTranscript = require("agentic.pi.pi_transcript")
local SessionManager = require("agentic.session_manager")
local UsageLimit = require("agentic.usage_limit")

local last_id = 0

--- A fresh `SessionManager.id`.
--- @return integer
local function fresh_id()
    last_id = last_id + 1
    return last_id
end

--- The main view of a fake session: an `AgentView` of its writer and
--- step line.
--- @param session agentic.SessionManager
--- @return agentic.ui.AgentView
local function fake_main_view(session)
    return setmetatable({
        writer = session.message_writer,
        tail_lines = session.tail_lines,
    }, { __index = AgentView }) --[[@as agentic.ui.AgentView]]
end

--- Give a fake session a step line that does nothing and a main view of its
--- writer and step line unless it has them, and no agents panel to render.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager session
local function with_main_view(session)
    local noop = function() end
    session.tail_lines = session.tail_lines
        or {
            show_step = noop,
            clear_step = noop,
            show_prompts = noop,
            reposition = noop,
        }
    session.main_view = session.main_view or fake_main_view(session)
    session.render_agents = function() end
    return session
end

--- Give a fake session the turn predicates and the waiting state of
--- `SessionManager`, idle with no prompt sent and not waiting unless it
--- already has a turn state.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager session
local function with_turn_state(session)
    session._foreground = session._foreground or "idle"
    session._untaken = session._untaken or {}
    session._taken = session._taken or {}
    session._was_waiting = session._was_waiting or false
    session._report_due = session._report_due or false
    session._turn_open = SessionManager._turn_open
    session._in_flight = SessionManager._in_flight
    session._own_work_pending = SessionManager._own_work_pending
    session._waiting = SessionManager._waiting
    session._sync_waiting = SessionManager._sync_waiting
    return session
end

--- Give a fake session the turn methods of `SessionManager`, idle with no
--- prompt sent unless it already has a turn state. A test reports the
--- turns, as the client does, with `start_turn` and `end_turn`.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager session
local function with_turns(session)
    for _, name in ipairs({
        "_dispatch_turn",
        "_drop_untaken",
        "_untaken_changed",
        "_on_prompt_taken",
        "_on_turn_state",
        "_end_turn",
        "_reset_turn_state",
        "_continue_move",
    }) do
        session[name] = session[name] or SessionManager[name]
    end
    return with_turn_state(session)
end

--- Start a turn that takes in the oldest prompt not yet taken in, in the
--- order `PiTurns` reports it.
--- @param session agentic.SessionManager
local function start_turn(session)
    session:_on_turn_state({ state = "running" })
    session:_on_prompt_taken(true)
end

--- End the running turn.
--- @param session agentic.SessionManager
--- @param fields table|nil `agentic.AgentClient.TurnState` fields over `{ state = "idle", stop_reason = "end_turn" }`
local function end_turn(session, fields)
    session:_on_turn_state(
        vim.tbl_extend(
            "force",
            { state = "idle", stop_reason = "end_turn" },
            fields or {}
        )
    )
end

--- Run a whole turn over the oldest prompt not yet taken in.
--- @param session agentic.SessionManager
--- @param fields table|nil As `end_turn`'s
local function run_turn(session, fields)
    start_turn(session)
    end_turn(session, fields)
end

--- The `idle` fields of a turn that pi reports failed.
--- @param message string pi's `errorMessage`
--- @return table fields
local function failed_turn(message)
    return {
        stop_reason = "error",
        error = {
            code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
            message = message,
        },
    }
end

--- Give a fake session the local command methods of `SessionManager`
--- (`_command_*`) it does not define itself.
--- @param session agentic.SessionManager
--- @return agentic.SessionManager session
local function with_commands(session)
    for key, value in pairs(SessionManager) do
        if key:find("^_command_") and session[key] == nil then
            session[key] = value
        end
    end
    return session
end

describe("agentic.SessionManager", function()
    describe("_handle_new_config_options", function()
        --- @type TestSpy
        local render_header_spy
        --- @type agentic.SessionManager
        local session
        --- @type integer
        local test_bufnr

        before_each(function()
            render_header_spy = spy.new(function() end)
            test_bufnr = vim.api.nvim_create_buf(false, true)

            local BufHelpers = require("agentic.utils.buf_helpers")
            local keymap_stub = spy.stub(BufHelpers, "multi_keymap_set")

            local config_opts = AgentConfigOptions:new(
                function() end,
                function() end
            )

            keymap_stub:revert()

            session = with_main_view({
                id = fresh_id(),
                config_options = config_opts,
                widget = {
                    render_header = render_header_spy,
                    buf_nrs = { agent = test_bufnr },
                },
                render_info = function() end,
                _update_chat_header = SessionManager._update_chat_header,
                _handle_new_config_options = SessionManager._handle_new_config_options,
            } --[[@as agentic.SessionManager]])
        end)

        after_each(function()
            vim.api.nvim_buf_delete(test_bufnr, { force = true })
        end)

        it("sets config options without touching the header", function()
            --- @type agentic.ConfigOption[]
            local options = {
                {
                    id = "model-1",
                    category = "model",
                    currentValue = "m",
                    description = "Model",
                    name = "Model",
                    options = {
                        {
                            value = "m",
                            name = "M",
                            description = "",
                        },
                    },
                },
            }

            session:_handle_new_config_options(options)

            assert.equal("m", session.config_options:current_model_id())
            assert.spy(render_header_spy).was.called(0)
        end)
    end)

    describe("header state", function()
        it("_set_generating sets the field and the chat's running", function()
            local set_running = spy.new(function() end)
            local session = {
                widget = { set_running = set_running },
                _set_generating = SessionManager._set_generating,
            } --[[@as agentic.SessionManager]]

            session:_set_generating(true)

            assert.is_true(session.is_generating)
            assert.spy(set_running).was.called_with(session.widget, true)
        end)

        it("_update_chat_header shows only tokens", function()
            local render_header = spy.new(function() end)
            local session = {
                file_activity = {
                    count = function()
                        return 3
                    end,
                },
                _usage = { used = 123400, size = 200000 },
                widget = { render_header = render_header },
                _update_chat_header = SessionManager._update_chat_header,
            } --[[@as agentic.SessionManager]]

            session:_update_chat_header()

            assert
                .spy(render_header).was
                .called_with(session.widget, "agent", "123k")
        end)
    end)

    describe("_on_compaction", function()
        --- @type agentic.ui.MessageWriter.Notice[]
        local notices
        --- @type TestStub
        local notify_stub

        local function make_session()
            notices = {}
            local session = {
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                message_writer = {
                    write_notice = function(_self, notice)
                        table.insert(notices, notice)
                    end,
                },
                _turn_open = SessionManager._turn_open,
                _on_compaction = SessionManager._on_compaction,
            } --[[@as agentic.SessionManager]]
            return session
        end

        before_each(function()
            notify_stub = spy.stub(Logger, "notify")
        end)

        after_each(function()
            notify_stub:revert()
        end)

        it(
            "writes a compaction's start, then its end with the summary",
            function()
                local session = make_session()
                session:_on_compaction({
                    status = "in_progress",
                })
                session:_on_compaction({
                    status = "completed",
                    summary = "Line one\nLine two\n",
                })

                assert.equal("Compacting conversation", notices[1].title)
                assert.equal("Conversation compacted", notices[2].title)
                assert.same({ "Line one", "Line two" }, notices[2].fold_body)
            end
        )

        it("writes a cancelled compaction with no summary", function()
            make_session():_on_compaction({
                status = "cancelled",
            })

            assert.equal("Compaction cancelled", notices[1].title)
            assert.is_nil(notices[1].fold_body)
        end)

        it("shows why an automatic compaction failed", function()
            make_session():_on_compaction({
                status = "failed",
                error = "Prompt too long",
                reason = "threshold",
            })

            assert.equal("Compaction failed", notices[1].title)
            assert.equal("Prompt too long", notices[1].detail)
            assert.is_nil(notices[1].fold_body)
        end)

        -- Its turn's error reports it.
        it("writes no end notice for a failed manual compaction", function()
            make_session():_on_compaction({
                status = "failed",
                error = "Already compacted",
                reason = "manual",
            })

            assert.same({}, notices)
        end)

        it("resets is_generating on reset mid-turn", function()
            local SlashCommands = require("agentic.slash_commands")
            local stubs = {
                spy.stub(SlashCommands, "setCommands"),
            }

            local noop = function() end
            local session = {
                session_id = "live-session", -- exercise the teardown block
                is_generating = true, -- as if a turn were streaming
                agent = { cancel_session = noop },
                permission_manager = {
                    cancel_requests = noop,
                },
                todo_list = { clear = noop },
                file_list = { clear = noop },
                code_selection = { clear = noop },
                diagnostics_list = { clear = noop },
                config_options = { clear = noop },
                file_activity = { clear = noop },
                widget = {
                    buf_nrs = { input = 0 },
                    clear = noop,
                    set_chat_title = noop,
                    rename_buffers = noop,
                    set_running = noop,
                    set_idle = noop,
                },
                message_writer = { reset = noop },
                clear_chat = SessionManager.clear_chat,
                _output_tails = {},
                _stop_output_tails = SessionManager._stop_output_tails,
                _cancel_session = SessionManager._cancel_session,
                _reset_conversation = SessionManager._reset_conversation,
                _set_available_commands = SessionManager._set_available_commands,
                render_info = function() end,
                _set_generating = SessionManager._set_generating,
                _update_chat_header = function() end,
                _sync_modified = SessionManager._sync_modified,
                _turn_open = SessionManager._turn_open,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
            } --[[@as agentic.SessionManager]]
            with_main_view(session)

            session:_cancel_session()

            assert.is_false(session.is_generating)

            for _, s in ipairs(stubs) do
                s:revert()
            end
        end)
    end)

    describe("_reset_conversation", function()
        local SlashCommands = require("agentic.slash_commands")
        local noop = function() end

        --- @type TestStub[]
        local stubs

        before_each(function()
            stubs = {
                spy.stub(SlashCommands, "setCommands"),
            }
        end)

        after_each(function()
            for _, s in ipairs(stubs) do
                s:revert()
            end
        end)

        --- @param update_chat_header fun(self: agentic.SessionManager)|nil
        --- @return agentic.SessionManager
        local function make_session(update_chat_header)
            return with_main_view({
                session_id = "old-sid",
                permission_manager = { cancel_requests = noop },
                todo_list = { clear = noop },
                file_list = { clear = noop },
                code_selection = { clear = noop },
                diagnostics_list = { clear = noop },
                config_options = { clear = noop },
                file_activity = { clear = noop },
                widget = {
                    buf_nrs = { input = 0 },
                    clear = noop,
                    set_chat_title = noop,
                    rename_buffers = noop,
                    set_running = noop,
                    set_idle = noop,
                },
                message_writer = { reset = noop },
                clear_chat = SessionManager.clear_chat,
                _output_tails = {},
                _stop_output_tails = SessionManager._stop_output_tails,
                _reset_conversation = SessionManager._reset_conversation,
                _set_available_commands = SessionManager._set_available_commands,
                render_info = function() end,
                _set_generating = SessionManager._set_generating,
                _update_chat_header = update_chat_header or noop,
                _sync_modified = SessionManager._sync_modified,
                _turn_open = SessionManager._turn_open,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
            } --[[@as agentic.SessionManager]])
        end

        it("drops the token count before the header update", function()
            --- @type table|nil
            local seen
            local session = make_session(function(this)
                seen = {
                    usage = this._usage,
                    session_id = this.session_id,
                }
            end)
            session._usage = { used = 1000, size = 200000 }

            session:_reset_conversation()

            assert.same({}, seen)
        end)

        it("ends a running turn", function()
            local session = make_session()
            session.is_generating = true

            session:_reset_conversation()

            assert.is_false(session.is_generating)
        end)

        it("keeps the load state", function()
            local session = make_session()
            session._loading = true

            session:_reset_conversation()

            assert.is_true(session._loading)
        end)

        it("renders the info panel without the usage", function()
            local session = make_session()
            session._usage = { used = 1000, size = 200000 }
            local usage_at_render = "unset"
            session.render_info = function(this)
                usage_at_render = this._usage
            end

            session:_reset_conversation()

            assert.is_nil(usage_at_render)
        end)

        it("keeps the buffer names of a chat with no session", function()
            local session = make_session()
            session.session_id = nil
            local rename = spy.on(session.widget, "rename_buffers")

            session:_reset_conversation()

            assert.spy(rename).was.called(0)
        end)

        it("keeps the buffer names of a chat after a session", function()
            local session = make_session()
            local rename = spy.on(session.widget, "rename_buffers")

            session:_reset_conversation()

            assert.spy(rename).was.called(0)
        end)
    end)

    describe("_on_usage", function()
        --- @return agentic.Usage
        local function usage()
            return { used = 1000, size = 200000 }
        end

        --- @type TestStub
        local record_stub

        before_each(function()
            record_stub = spy.stub(Budget, "record")
        end)

        after_each(function()
            record_stub:revert()
        end)

        --- @param windows agentic.BudgetWindow[]|nil What the agent reports
        --- @return agentic.SessionManager
        local function make_session(windows)
            return {
                agent = {
                    budget_windows = function()
                        return windows
                    end,
                },
                _update_chat_header = function() end,
                _on_usage = SessionManager._on_usage,
                render_info = function() end,
            } --[[@as agentic.SessionManager]]
        end

        it("records the windows the agent reports", function()
            local windows = {
                {
                    label = "5h",
                    utilization = 0.5,
                    resets_at = os.time() + 9000,
                    window_s = 5 * 3600,
                    state = "ok",
                },
            }

            make_session(windows):_on_usage(usage())

            assert.same(windows, record_stub.calls[1][1])
        end)

        it("records nothing when the agent reports no windows", function()
            make_session(nil):_on_usage(usage())

            assert.spy(record_stub).was.called(0)
        end)

        it("preserves prior cost when the update omits it", function()
            local session = make_session()
            session._usage = {
                used = 1,
                size = 2,
                cost = { amount = 1.5, currency = "USD" },
            }

            session:_on_usage(usage())

            assert.equal(1.5, session._usage.cost.amount)
        end)

        it("renders the info panel with the new usage", function()
            local session = make_session()
            local used_at_render
            session.render_info = function(this)
                used_at_render = this._usage.used
            end

            session:_on_usage(usage())

            assert.equal(1000, used_at_render)
        end)

        -- /new is exempt from the deferral gate precisely so it stays
        -- reachable to unwedge one. A load that never completes would
        -- otherwise defer every submit into the fresh session.
        it("opens every session gate on /new", function()
            local SlashCommands = require("agentic.slash_commands")
            local stubs = {
                spy.stub(SlashCommands, "setCommands"),
            }
            local limit = UsageLimit:new(function() end)
            limit.resets_at = os.time() + 3600

            local session = {
                session_id = nil, -- skip the cancel/clear-content block
                agent = { usage_limit = limit },
                _loading = true,
                _session_epoch = 0,
                permission_manager = {
                    cancel_requests = function() end,
                },
                widget = {
                    buf_nrs = { input = 0 },
                    set_chat_title = function() end,
                    rename_buffers = function() end,
                    set_running = function() end,
                    set_idle = function() end,
                },
                _cancel_session = SessionManager._cancel_session,
                _reset_conversation = SessionManager._reset_conversation,
                _set_available_commands = SessionManager._set_available_commands,
                render_info = function() end,
                _set_generating = SessionManager._set_generating,
                _update_chat_header = function() end,
                _sync_modified = SessionManager._sync_modified,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _advance_session_epoch = SessionManager._advance_session_epoch,
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
            } --[[@as agentic.SessionManager]]
            with_turn_state(with_main_view(session))

            -- As `new_session` runs them.
            session:_cancel_session()
            assert.is_true(session._loading)
            session:_advance_session_epoch()

            assert.is_falsy(session._loading)
            -- Only the fresh session's own readiness is left to wait on.
            assert.equal("not_ready", session:_submit_defer_reason("hello"))
            -- The usage limit is the provider account's.
            assert.is_true(limit:is_held())

            for _, s in ipairs(stubs) do
                s:revert()
            end
        end)
    end)

    describe("_do_load_acp_session: load state", function()
        --- @type TestStub
        local schedule_stub
        --- @type TestStub
        local exec_autocmds_stub

        --- @type fun(result: table|nil, err: table|nil)|nil
        local captured_load_cb
        --- @type agentic.AgentClient.LoadOpts|nil
        local captured_load_opts
        --- The `create_session` calls: cwd, callback and opts of each.
        --- @type { cwd: string, cb: fun(result: table|nil, err: table|nil), opts: agentic.AgentClient.CreateOpts|nil }[]
        local creates

        --- Build a minimal session for load_acp_session tests
        --- @return agentic.SessionManager
        local function make_load_session()
            local noop = function() end
            captured_load_cb = nil
            captured_load_opts = nil
            creates = {}
            return with_turn_state(with_main_view({
                session_id = nil,
                _session_epoch = 0,
                agent = {
                    subscribers = {},
                    load_session = function(
                        _self,
                        _sid,
                        _cwd,
                        opts,
                        _handlers,
                        cb
                    )
                        captured_load_opts = opts
                        captured_load_cb = cb
                    end,
                    create_session = function(_self, cwd, _handlers, cb, opts)
                        table.insert(
                            creates,
                            { cwd = cwd, cb = cb, opts = opts }
                        )
                    end,
                    cancel_session = noop,
                    unsubscribe = function(this, session_id)
                        this.subscribers[session_id] = nil
                    end,
                    name = noop,
                    provider_config = { name = "Test" },
                    get_parent_session = function(_self, _sid, _cwd, cb)
                        cb(nil, nil)
                    end,
                    get_entries = function(_self, _sid, _leaf, cb)
                        cb({}, nil, nil, nil)
                    end,
                },
                message_writer = {
                    write_message = noop,
                    write_notice = noop,
                    write_fork_link = noop,
                    reset = noop,
                    tool_call_blocks = {},
                    first_prompt_payload = noop,
                },
                tail_lines = {
                    show_step = noop,
                    clear_step = noop,
                    show_prompts = noop,
                    reposition = noop,
                },
                widget = {
                    clear = noop,
                    set_chat_title = noop,
                    rename_buffers = noop,
                    set_running = noop,
                    set_idle = noop,
                    apply_cwd = noop,
                    buf_nrs = { agent = 0, input = 0 },
                },
                permission_manager = { cancel_requests = noop },
                todo_list = { clear = noop },
                file_list = { clear = noop, render = noop },
                code_selection = { clear = noop, render = noop },
                diagnostics_list = { clear = noop, render = noop },
                config_options = {
                    clear = noop,
                    current_model_id = noop,
                    set_pending_initial_model = noop,
                },
                file_activity = { clear = noop, render = noop },
                clear_chat = SessionManager.clear_chat,
                _output_tails = {},
                _stop_output_tails = SessionManager._stop_output_tails,
                _withdraw_auto_continue = noop,
                _do_load_acp_session = SessionManager._do_load_acp_session,
                _leave_deleted_cwd = SessionManager._leave_deleted_cwd,
                _continue_in = SessionManager._continue_in,
                _announce_resume = SessionManager._announce_resume,
                _new_session_after_failed_load = noop,
                _set_cwd = SessionManager._set_cwd,
                _apply_session_options = SessionManager._apply_session_options,
                _adopt_session = SessionManager._adopt_session,
                _session_changed = SessionManager._session_changed,
                _show_transcript = SessionManager._show_transcript,
                _write_transcript = noop,
                announce_model_loaded = SessionManager.announce_model_loaded,
                _advance_session_epoch = SessionManager._advance_session_epoch,
                _drain_queue = noop,
                _show_name = noop,
                _show_title = noop,
                _cancel_session = SessionManager._cancel_session,
                _reset_conversation = SessionManager._reset_conversation,
                _set_available_commands = SessionManager._set_available_commands,
                render_info = function() end,
                _set_generating = SessionManager._set_generating,
                _update_chat_header = function() end,
                _sync_modified = SessionManager._sync_modified,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _build_handlers = SessionManager._build_handlers,
                _on_tool_call = noop,
                _on_tool_call_update = noop,
                _on_session_ready = SessionManager._on_session_ready,
                _views = {},
            } --[[@as agentic.SessionManager]]))
        end

        before_each(function()
            schedule_stub = spy.stub(vim, "schedule")
            schedule_stub:invokes(function(fn)
                fn()
            end)
            exec_autocmds_stub = spy.stub(vim.api, "nvim_exec_autocmds")
        end)

        after_each(function()
            schedule_stub:revert()
            exec_autocmds_stub:revert()
        end)

        it("loads at once", function()
            local session = make_load_session()
            session.load_acp_session = SessionManager.load_acp_session

            session:load_acp_session("test-session-id", "/tmp")

            assert.is_not_nil(captured_load_cb)
        end)

        it("enters a load state while the load is in flight", function()
            local session = make_load_session()

            session:_do_load_acp_session("test-session-id", "/tmp")

            assert.is_true(session._loading)
        end)

        it("cancels the outgoing session's permission prompts", function()
            local session = make_load_session()
            local cancel = spy.new(function() end)
            session.permission_manager.cancel_requests = cancel

            session:_do_load_acp_session("test-session-id", "/tmp")

            assert.equal(1, cancel.call_count)
        end)

        describe("on a live session", function()
            --- @return agentic.SessionManager
            local function make_live_session()
                local session = make_load_session()
                session.session_id = "old-sid"
                return session
            end

            it("holds the load gate after the reset", function()
                local session = make_live_session()

                session:_do_load_acp_session("test-session-id", "/tmp")

                assert.is_true(session._loading)
            end)
        end)

        it("takes the first prompt of the transcript", function()
            local session = make_load_session()
            local replay_stub = spy.stub(PiTranscript, "replay")
            session._write_transcript = SessionManager._write_transcript
            session.message_writer.first_prompt_payload = function()
                return { text = "Saved prompt" }
            end
            local title_spy = spy.new(function() end)
            session.widget.set_chat_title = title_spy
            session._show_title = SessionManager._show_title
            session._own_title = SessionManager._own_title

            session:_do_load_acp_session("test-session-id", "/tmp")
            captured_load_cb(nil, nil)
            replay_stub:revert()

            assert.spy(replay_stub).was.called(1)
            assert.equal("Saved prompt", session._first_prompt)
            assert.equal("Saved prompt", title_spy.calls[#title_spy.calls][2])
        end)

        it("warns and ends the load when pi gives no transcript", function()
            local session = make_load_session()
            session.agent.get_entries = function(_self, _sid, _leaf, cb)
                cb(nil, nil, nil, { message = "boom" })
            end
            local transcript = spy.new(function() end)
            session._write_transcript = transcript
            local notify_stub = spy.stub(Logger, "notify")

            session:_do_load_acp_session("test-session-id", "/tmp")
            captured_load_cb(nil, nil)
            notify_stub:revert()

            assert.spy(transcript).was.called(0)
            assert.equal(1, notify_stub.call_count)
            assert.truthy(notify_stub.calls[1][1]:find("boom", 1, true))
            assert.equal(vim.log.levels.WARN, notify_stub.calls[1][2])
            assert.is_falsy(session._loading)
        end)

        it("takes the cwd given", function()
            local given = FileSystem.canonical_path(vim.fn.tempname())
            vim.fn.mkdir(given, "p")
            local session = make_load_session()

            session:_do_load_acp_session("test-session-id", given)

            assert.equal(given, session._cwd)
        end)

        it("takes the editor cwd when none is given", function()
            local session = make_load_session()

            session:_do_load_acp_session("test-session-id", nil)

            assert.equal(vim.fn.getcwd(), session._cwd)
        end)

        it("takes the editor cwd when the cwd is deleted", function()
            local notify_stub = spy.stub(Logger, "notify")
            local session = make_load_session()

            session:_do_load_acp_session("test-session-id", "/deleted/project")
            notify_stub:revert()

            assert.equal(vim.fn.getcwd(), session._cwd)
            assert.spy(notify_stub).was.called(1)
            local message = notify_stub.calls[1][1]
            assert.truthy(message:find("/deleted/project", 1, true))
            assert.equal(vim.log.levels.WARN, notify_stub.calls[1][2])
        end)

        it("has pi open the session's file", function()
            local session = make_load_session()

            session:_do_load_acp_session("test-session-id", "/tmp", {
                file = "/s/a_test-session-id.jsonl",
            })

            assert.equal("/s/a_test-session-id.jsonl", captured_load_opts.file)
        end)

        describe("of a file whose cwd is deleted", function()
            local file = "/s/a_test-session-id.jsonl"

            it("forks the file into the editor cwd", function()
                local session = make_load_session()

                session:_do_load_acp_session(
                    "test-session-id",
                    "/deleted/project",
                    { file = file }
                )

                assert.is_nil(captured_load_cb)
                assert.equal(1, #creates)
                assert.equal(file, creates[1].opts.fork_from)
                assert.equal(vim.fn.getcwd(), creates[1].cwd)
                assert.equal(vim.fn.getcwd(), session._cwd)
            end)

            it("makes the fork the session, with one info", function()
                local notify_stub = spy.stub(Logger, "notify")
                local session = make_load_session()

                session:_do_load_acp_session(
                    "test-session-id",
                    "/deleted/project",
                    { file = file }
                )
                creates[1].cb({ sessionId = "fork-sid-0123456789" }, nil)
                notify_stub:revert()

                assert.equal("fork-sid-0123456789", session.session_id)
                assert.is_falsy(session._loading)
                local changed = vim.iter(exec_autocmds_stub.calls)
                    :filter(function(call)
                        return call[2].pattern == "AgenticSessionChanged"
                    end)
                    :totable()
                assert.equal(
                    "fork-sid-0123456789",
                    changed[#changed][2].data.session_id
                )
                assert.equal(1, notify_stub.call_count)
                local message = notify_stub.calls[1][1]
                assert.truthy(message:find("/deleted/project", 1, true))
                assert.truthy(message:find("fork-sid", 1, true))
                assert.is_falsy(message:find("fork-sid-0", 1, true))
                assert.equal(vim.log.levels.INFO, notify_stub.calls[1][2])
            end)

            it("drops a fork that a later load superseded", function()
                local session = make_load_session()
                local unsubscribe = spy.new(function() end)
                session.agent.unsubscribe = unsubscribe

                session:_do_load_acp_session(
                    "test-session-id",
                    "/deleted/project",
                    { file = file }
                )
                session:_advance_session_epoch()
                creates[1].cb({ sessionId = "fork-sid" }, nil)

                assert.equal("test-session-id", session.session_id)
                assert.equal("fork-sid", unsubscribe.calls[1][2])
            end)

            it("starts an empty session when the fork fails", function()
                local notify_stub = spy.stub(Logger, "notify")
                local session = make_load_session()
                local fallback = spy.new(function() end)
                session._new_session_after_failed_load = fallback

                session:_do_load_acp_session(
                    "test-session-id",
                    "/deleted/project",
                    { file = file }
                )
                creates[1].cb(nil, { message = "boom" })
                notify_stub:revert()

                assert.spy(fallback).was.called(1)
                assert.equal(0, notify_stub.call_count)
            end)
        end)

        it("ends the load state on successful load", function()
            local session = make_load_session()

            session:_do_load_acp_session("test-session-id", "/tmp")

            assert.is_not_nil(captured_load_cb)
            -- Simulate successful completion
            captured_load_cb(nil, nil)

            assert.is_falsy(session._loading)
        end)

        it("writes nothing after the session is destroyed", function()
            local session = make_load_session()
            local notice_spy = spy.new(function() end)
            session.message_writer.write_notice = notice_spy

            session:_do_load_acp_session("test-session-id", "/tmp")
            session.destroyed = true
            captured_load_cb(nil, nil)

            assert.spy(notice_spy).was.called(0)
        end)

        it("writes the resume notice and model after the transcript", function()
            local session = make_load_session()
            local order = {}
            session._write_transcript = function()
                table.insert(order, "transcript")
            end
            local notice_spy = spy.new(function()
                table.insert(order, "notice")
            end)
            session.message_writer.write_notice = notice_spy
            session.announce_model_loaded = function()
                table.insert(order, "model")
            end

            session:_do_load_acp_session("test-session-id", "/tmp")
            captured_load_cb(nil, nil)

            assert.same({ "Provider: **Test**" }, notice_spy.calls[1][2].body)
            assert.same({ "transcript", "notice", "model" }, order)
        end)

        it("ends the load state on failed load", function()
            local session = make_load_session()
            local notify_stub = spy.stub(Logger, "notify")

            -- Stub _new_session_after_failed_load to avoid side effects
            session._new_session_after_failed_load = function() end

            session:_do_load_acp_session("test-session-id", "/tmp")

            assert.is_not_nil(captured_load_cb)
            -- Simulate failure
            captured_load_cb(nil, { message = "not found" })

            assert.is_falsy(session._loading)
            notify_stub:revert()
        end)

        -- session_id is assigned before the load starts pi, so without this
        -- flag the session check reads clear while pi opens the session.
        it("defers submits for the length of the load", function()
            local session = with_turn_state(make_load_session())
            session.agent.usage_limit = UsageLimit:new(function() end)
            session._submit_defer_reason = SessionManager._submit_defer_reason
            session._busy_reason = SessionManager._busy_reason

            session:_do_load_acp_session("test-session-id", "/tmp")

            assert.equal("loading", session:_submit_defer_reason("hello"))

            captured_load_cb(nil, nil)

            assert.is_nil(session:_submit_defer_reason("hello"))
        end)

        for outcome, err in pairs({
            succeeded = false,
            failed = { message = "x" },
        }) do
            it(
                "ignores a load that /new superseded and that " .. outcome,
                function()
                    local session = make_load_session()
                    --- @type fun(result: table|nil, err: table|nil)|nil
                    local create_cb
                    session.agent.create_session = function(_, _, _, cb)
                        create_cb = cb
                    end
                    session.new_session = SessionManager.new_session
                    local fallback = spy.new(function() end)
                    session._new_session_after_failed_load = fallback

                    session:_do_load_acp_session("loaded-sid", "/tmp")
                    local load_cb = captured_load_cb
                    session:new_session()
                    assert.is_not_nil(create_cb)
                    --- @cast create_cb fun(result: table|nil, err: table|nil)
                    create_cb({ sessionId = "new-sid" }, nil)
                    session.agent.subscribers["loaded-sid"] = {}
                    --- @cast load_cb fun(result: table|nil, err: table|nil)
                    load_cb(nil, err or nil)

                    assert.equal("new-sid", session.session_id)
                    assert.spy(fallback).was.called(0)
                    if not err then
                        assert.is_nil(session.agent.subscribers["loaded-sid"])
                    end
                end
            )
        end

        it("falls back to a new session when pi cannot load", function()
            local session = make_load_session()
            local notify_stub = spy.stub(Logger, "notify")
            local fallback = spy.new(function() end)
            session._new_session_after_failed_load = fallback
            local transcript = spy.new(function() end)
            session._write_transcript = transcript

            session:_do_load_acp_session("test-session-id", "/tmp")
            captured_load_cb(nil, { code = -32603, message = "gone" })
            notify_stub:revert()

            assert.spy(notify_stub).was.called(1)
            assert.spy(fallback).was.called(1)
            assert.spy(transcript).was.called(0)
            assert.is_false(session._loading)
        end)

        -- The success branch is the only drain on this path, and the failure
        -- branch must not also drain — it reaches one via the new session
        -- of its fallback, so draining here too would double-send.
        it("drains once on load success and never on failure", function()
            local drains = 0
            local session = make_load_session()
            session._drain_queue = function()
                drains = drains + 1
            end

            session:_do_load_acp_session("test-session-id", "/tmp")
            captured_load_cb(nil, nil)
            assert.equal(1, drains)

            local notify_stub = spy.stub(Logger, "notify")
            local failed = make_load_session()
            failed._new_session_after_failed_load = function() end
            failed._drain_queue = function()
                drains = drains + 1
            end

            failed:_do_load_acp_session("test-session-id", "/tmp")
            captured_load_cb(nil, { message = "not found" })

            assert.equal(1, drains)
            notify_stub:revert()
        end)

        it(
            "increments _session_epoch to invalidate in-flight create_session",
            function()
                local session = make_load_session()

                -- Simulate: a new_session() was called earlier, epoch is 1
                session._session_epoch = 1

                session:_do_load_acp_session("loaded-session-id", "/tmp")

                -- _do_load must have incremented epoch beyond the
                -- create_session's captured value of 1
                assert.equal(2, session._session_epoch)
                assert.equal("loaded-session-id", session.session_id)
            end
        )

        it(
            "epoch guard rejects stale create_session after load completes",
            function()
                local session = make_load_session()
                --- @type fun(result: table|nil, err: table|nil)|nil
                local captured_create_cb

                -- Wire up create_session to capture its callback
                session.agent.create_session = function(
                    _self,
                    _cwd,
                    _handlers,
                    cb
                )
                    captured_create_cb = cb
                end

                -- Also need new_session method
                session.new_session = SessionManager.new_session
                session.agent.cancel_session = function() end
                session.agent.subscribers = {}

                -- Step 1: new_session sends session/new (callback pending)
                session:new_session()
                assert.is_not_nil(captured_create_cb)
                assert.equal(1, session._session_epoch)

                -- Step 2: load_acp_session runs (increments epoch to 2)
                session:_do_load_acp_session("loaded-sid-aaa", "/tmp")
                assert.equal(2, session._session_epoch)
                assert.equal("loaded-sid-aaa", session.session_id)

                -- Step 3: load completes, its load state ends
                assert.is_not_nil(captured_load_cb)
                captured_load_cb(nil, nil) -- success
                assert.is_falsy(session._loading)

                -- Step 4: stale create_session response arrives AFTER load
                -- This is the race: no load state, but epoch mismatch
                captured_create_cb({ sessionId = "stale-new-sid-bbb" }, nil)

                -- session_id must NOT have been overwritten
                assert.equal("loaded-sid-aaa", session.session_id)
                -- stale subscriber should be cleaned up
                assert.is_nil(session.agent.subscribers["stale-new-sid-bbb"])
            end
        )

        describe("session cwd after an editor cwd change", function()
            --- @type TestStub
            local getcwd_stub
            --- The session's directory. A session keeps it only if it exists.
            --- @type string
            local session_dir

            before_each(function()
                session_dir = vim.fn.tempname()
                vim.fn.mkdir(session_dir, "p")
            end)

            --- A session at `session_dir` whose editor has moved to
            --- `/project/b`.
            --- @return agentic.SessionManager
            local function moved_session()
                local session = make_load_session()
                session.agent.create_session = function() end
                session.new_session = SessionManager.new_session
                session.restart_session = SessionManager.restart_session
                session._cwd = session_dir
                getcwd_stub = spy.stub(vim.fn, "getcwd")
                getcwd_stub:returns("/project/b")
                return session
            end

            after_each(function()
                getcwd_stub:revert()
            end)

            it("new_session takes the editor cwd", function()
                local session = moved_session()
                session:new_session()
                assert.equal("/project/b", session._cwd)
            end)

            it(
                "restart_session with no messages keeps the session cwd",
                function()
                    local session = moved_session()
                    session:restart_session()
                    assert.equal(session_dir, session._cwd)
                end
            )
        end)
    end)

    describe("_generate_welcome_header", function()
        it("returns header with timestamp and short session id", function()
            local header = SessionManager._generate_welcome_header(
                "Claude ACP",
                "abc12345-long-id"
            )

            assert.truthy(
                header:match("^# %d%d%d%d%-%d%d%-%d%d %d%d:%d%d · abc12345$")
            )
        end)

        it("uses 'unknown' when session_id is nil", function()
            local header =
                SessionManager._generate_welcome_header("Claude ACP", nil)

            assert.truthy(
                header:match("^# %d%d%d%d%-%d%d%-%d%d %d%d:%d%d · unknown$")
            )
        end)
    end)

    describe("model announce", function()
        --- @param models table<string, agentic.ConfigOption.Option>
        --- @param current { model_id?: string, thought_level?: string }|nil
        local function make_session(models, current)
            current = current or {}
            local write_spy = spy.new(function() end)
            local notice_spy = spy.new(function() end)
            local session = {
                config_options = {
                    get_model = function(_, id)
                        return models[id]
                    end,
                    current_model_id = function()
                        return current.model_id
                    end,
                    current_thought_level_label = function()
                        return current.thought_level
                    end,
                    model_display = AgentConfigOptions.model_display,
                    model_title = AgentConfigOptions.model_title,
                },
                message_writer = {
                    write_message = write_spy,
                    write_notice = notice_spy,
                },
                agent = {
                    agent_info = { name = "pi", version = "" },
                    system_prompt_preset = function(_, model_id)
                        return model_id == "b" and "Claude Code" or nil
                    end,
                },
                announce_model_loaded = SessionManager.announce_model_loaded,
                _notice_model_switched = SessionManager._notice_model_switched,
                _model_note_of = SessionManager._model_note_of,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                _turn_open = SessionManager._turn_open,
            } --[[@as agentic.SessionManager]]
            session.main_view = fake_main_view(session)
            return session, write_spy, notice_spy
        end

        --- @param spy_obj TestSpy
        --- @param call integer
        --- @return string
        local function written_text(spy_obj, call)
            return spy_obj.calls[call][2].content.text
        end

        it("writes bold name · id and description", function()
            local session, write_spy = make_session({
                ["claude-opus-4-8[1m]"] = {
                    value = "claude-opus-4-8[1m]",
                    name = "Opus 4.8 (1M context)",
                    description = "Opus 4.8 with 1M context window.",
                },
            })

            session:announce_model_loaded("claude-opus-4-8[1m]")

            assert.spy(write_spy).was.called(1)
            assert.equal(
                "**Loaded Opus 4.8 (1M context)** · claude-opus-4-8[1m]\n"
                    .. "Opus 4.8 with 1M context window.",
                written_text(write_spy, 1)
            )
        end)

        it("renders an explicit switch as a notice", function()
            local session, write_spy, notice_spy = make_session({
                ["m"] = { value = "m", name = "M", description = "desc" },
            })

            session:_notice_model_switched("m")

            assert.spy(write_spy).was.called(0)
            assert.spy(notice_spy).was.called(1)
            local notice = notice_spy.calls[1][2]
            assert.equal("M · m", notice.title)
            assert.same({ "desc" }, notice.body)
        end)

        it("adds the thought level to a switch notice", function()
            local session, _, notice_spy = make_session(
                { ["m"] = { value = "m", name = "M" } },
                { model_id = "m", thought_level = "Effort: Medium" }
            )

            session:_notice_model_switched("m")

            assert.equal(
                "M · m · Effort: Medium",
                notice_spy.calls[1][2].title
            )
        end)

        it("takes the notice level from the open turn", function()
            local session, _, notice_spy = make_session({
                ["m"] = { value = "m", name = "M" },
            })
            session._foreground = "running"

            session:_notice_model_switched("m")

            assert.is_true(notice_spy.calls[1][2].mid_turn)
        end)

        it(
            "notes the model and its system prompt on the next turn's footer",
            function()
                local session = make_session({
                    ["m"] = { value = "m", name = "M" },
                    ["b"] = { value = "b", name = "B" },
                })
                local usage_spy = spy.new(function() end)
                session.message_writer.finalize_turn = function() end
                session.message_writer.set_turn_usage = usage_spy
                session._finalize_turn = SessionManager._finalize_turn

                session:_notice_model_switched("b")
                session:_finalize_turn(nil)
                session:_finalize_turn(nil)
                session:_notice_model_switched("m")
                session:_finalize_turn(nil)

                assert.same(
                    {
                        "B · Claude Code's system prompt, then pi's",
                        vim.NIL,
                        "M · pi's system prompt",
                    },
                    vim.tbl_map(function(call)
                        return call[3] == nil and vim.NIL or call[3]
                    end, usage_spy.calls)
                )
            end
        )
    end)

    describe("restart_session", function()
        --- @param first_prompt table|nil What the chat's first prompt payload is
        --- @return agentic.SessionManager
        local function make_session(first_prompt)
            return {
                session_id = "sid-1",
                _cwd = "/project",
                agent = {
                    session_file = function()
                        return nil
                    end,
                },
                _name = "Name",
                _loading = false,
                _in_flight = function()
                    return false
                end,
                message_writer = {
                    first_prompt_payload = function()
                        return first_prompt
                    end,
                },
                _holds_conversation = SessionManager._holds_conversation,
                _cancel_session = spy.new(function() end),
                _do_load_acp_session = spy.new(function() end),
                new_session = spy.new(function() end),
                restart_session = SessionManager.restart_session,
            } --[[@as agentic.SessionManager]]
        end

        it("loads the same pi session in its cwd, keeping a parent", function()
            local session = make_session({ text = "hi" })

            session:restart_session()

            assert.spy(session._cancel_session).was.called(1)
            assert
                .spy(session._do_load_acp_session).was
                .called_with(session, "sid-1", "/project", { keep_parent = true })
            assert.spy(session.new_session).was.called(0)
        end)

        it("has pi open the session's file once pi wrote it", function()
            local session = make_session({ text = "hi" })
            local file = vim.fn.tempname()
            vim.fn.writefile({}, file)
            session.agent.session_file = function()
                return file
            end

            session:restart_session()

            local load = session._do_load_acp_session --[[@as TestSpy]]
            assert.equal(file, load.calls[1][4].file)
        end)

        it("has pi look the id up while pi has not written the file", function()
            local session = make_session({ text = "hi" })
            session.agent.session_file = function()
                return vim.fn.tempname()
            end

            session:restart_session()

            local load = session._do_load_acp_session --[[@as TestSpy]]
            assert.is_nil(load.calls[1][4].file)
        end)

        it("loads again a chat that still loads", function()
            local session = make_session(nil)
            session._loading = true

            session:restart_session()

            assert.spy(session._do_load_acp_session).was.called(1)
            assert.spy(session.new_session).was.called(0)
        end)

        it("starts a new session for a chat with no prompt", function()
            local session = make_session(nil)
            local new_session = spy.new(function() end)
            session.new_session = new_session

            session:restart_session()

            assert.spy(session._do_load_acp_session).was.called(0)
            assert.same(
                { keep_cwd = true, name = "Name" },
                new_session.calls[1][2]
            )
        end)
    end)

    describe("_rename_session", function()
        --- A session whose agent holds each set_session_name answer.
        --- @param fields table|nil Turn state of the session
        --- @return agentic.SessionManager session
        --- @return TestSpy set_name The agent's set_session_name
        --- @return TestSpy notice The writer's write_notice
        local function make_session(fields)
            local set_name = spy.new(function() end)
            local notice = spy.new(function() end)
            local session = with_turn_state(vim.tbl_extend("force", {
                session_id = "s",
                is_generating = false,
                _session_epoch = 1,
                agent = { set_session_name = set_name },
                message_writer = { write_notice = notice },
                _rename_session = SessionManager._rename_session,
                _write_rename_notice = SessionManager._write_rename_notice,
            }, fields or {}) --[[@as agentic.SessionManager]])
            return session, set_name, notice
        end

        it(
            "names the agent session and writes one notice at the answer",
            function()
                local session, set_name, notice = make_session()

                session:_rename_session("  renamed ")

                local call = set_name.calls[1]
                assert.equal("s", call[2])
                assert.equal("renamed", call[3])
                assert.spy(notice).was.called(0)
                call[4](nil)
                assert.spy(notice).was.called(1)
                assert.equal(Glyphs.COMMAND.rename, notice.calls[1][2].glyph)
                assert.equal("renamed", notice.calls[1][2].title)
            end
        )

        it("writes nothing for an answer to a replaced session", function()
            local moved, moved_set, moved_notice = make_session()
            local destroyed, destroyed_set, destroyed_notice = make_session()

            moved:_rename_session("a")
            destroyed:_rename_session("a")
            moved._session_epoch = 2
            destroyed.destroyed = true
            moved_set.calls[1][4](nil)
            destroyed_set.calls[1][4](nil)

            assert.spy(moved_notice).was.called(0)
            assert.spy(destroyed_notice).was.called(0)
        end)

        -- `stop_generation` clears `is_generating` before the callback runs.
        it("leaves a stopped turn open until its callback", function()
            local session, set_name, notice =
                make_session({ _foreground = "running" })
            session:_rename_session("a")
            set_name.calls[1][4](nil)
            assert.is_true(notice.calls[1][2].mid_turn)
        end)
    end)

    describe("_show_name", function()
        local function make_session()
            local session = {
                widget = { set_chat_title = spy.new(function() end) },
                message_writer = { write_notice = spy.new(function() end) },
                render_info = spy.new(function() end),
                _show_name = SessionManager._show_name,
                _show_title = SessionManager._show_title,
                _own_title = SessionManager._own_title,
            }
            return session
        end

        it(
            "shows a name in the header and the panel, without a notice",
            function()
                local SessionRegistry = require("agentic.session_registry")
                local changed = spy.new(function() end)
                SessionRegistry.by_id[990] = { on_child_changed = changed }
                MiniTest.finally(function()
                    SessionRegistry.by_id[990] = nil
                end)
                local session = make_session()
                session.parent_id = 990
                session._first_prompt = "first\nprompt"

                session:_show_name("agentic-nvim-06")

                assert.spy(changed).was.called(1)

                assert.equal("agentic-nvim-06", session._name)
                assert.equal(
                    "agentic-nvim-06",
                    session.widget.set_chat_title.calls[1][2]
                )
                assert.spy(session.message_writer.write_notice).was.called(0)
                assert.spy(session.render_info).was.called(1)
            end
        )

        it(
            "falls back to the first prompt's first line without a name",
            function()
                local session = make_session()
                session._name = "old"
                session._first_prompt = "first\nprompt"

                session:_show_name(nil)

                assert.is_nil(session._name)
                assert.equal("first", session.widget.set_chat_title.calls[1][2])
            end
        )

        it("does nothing once destroyed", function()
            local session = make_session()
            session.destroyed = true

            session:_show_name("agentic-nvim-06")

            assert.is_nil(session._name)
            assert.spy(session.render_info).was.called(0)
        end)
    end)

    describe("agents panel", function()
        local SessionRegistry = require("agentic.session_registry")

        --- @type TestStub
        local notify_stub
        --- @type TestStub
        local children_stub

        before_each(function()
            notify_stub = spy.stub(Logger, "notify")
            children_stub = spy.stub(SessionRegistry, "children")
        end)

        after_each(function()
            notify_stub:revert()
            children_stub:revert()
        end)

        --- A child agent with id `id`, chat name `n` and title `t`, in
        --- flight and waiting as given.
        --- @param id integer
        --- @param in_flight boolean
        --- @param waiting boolean
        --- @return table
        local function make_child(id, in_flight, waiting)
            return {
                id = id,
                widget = {
                    buf_nrs = { agent = 1 },
                    buffer_name = function()
                        return "n"
                    end,
                },
                _in_flight = function()
                    return in_flight
                end,
                _waiting = function()
                    return waiting
                end,
                _own_title = function()
                    return "t"
                end,
            }
        end

        local child = make_child(7, true, false)

        --- @type agentic.ui.AgentsPanel.Entry
        local entry =
            { session_id = 7, state = "working", name = "n", title = "t" }

        --- A session that spawned `children`, its agents panel open when
        --- `open`.
        --- @param children table[]
        --- @param open boolean
        local function make_session(children, open)
            children_stub:returns(children)
            local session = {
                widget = {
                    close_panel = spy.new(function() end),
                    resize_panel = spy.new(function() end),
                    toggle_panel = spy.new(function() end),
                    panel_win = function()
                        return open and 1000 or nil
                    end,
                },
                agents_panel = { render = spy.new(function() end) },
                render_agents = SessionManager.render_agents,
                toggle_agents = SessionManager.toggle_agents,
            }
            return session
        end

        it("renders the child agents and fits the panel", function()
            local session = make_session({ child }, true)

            session:render_agents()

            assert
                .spy(session.agents_panel.render).was
                .called_with(session.agents_panel, { entry })
            assert.spy(session.widget.resize_panel).was.called(1)
            assert.spy(session.widget.close_panel).was.called(0)
        end)

        it("shows each agent working, waiting or idle", function()
            local session = make_session({
                make_child(7, true, false),
                make_child(8, false, true),
                make_child(9, false, false),
            }, true)

            session:render_agents()

            local entries = session.agents_panel.render.calls[1][2]
            assert.same({ "working", "waiting", "idle" }, {
                entries[1].state,
                entries[2].state,
                entries[3].state,
            })
        end)

        it("keeps the panel open without an agent", function()
            local session = make_session({}, true)

            session:render_agents()

            assert
                .spy(session.agents_panel.render).was
                .called_with(session.agents_panel, {})
            assert.spy(session.widget.close_panel).was.called(0)
        end)

        it("opens the empty panel without a notification", function()
            local session = make_session({}, false)

            session:toggle_agents()

            assert.spy(session.widget.toggle_panel).was.called(1)
            assert.spy(notify_stub).was.called(0)
        end)
    end)

    describe("_set_session_option", function()
        local function make_session()
            local set_spy = spy.new(function() end)
            local session = {
                session_id = "s",
                agent = { set_config_option = set_spy },
                config_options = {
                    model = { id = "model-id" },
                    thought_level = { id = "effort" },
                },
                _set_session_option = SessionManager._set_session_option,
            } --[[@as agentic.SessionManager]]
            return session, set_spy
        end

        it("sends the option's id, not its category", function()
            local session, set_spy = make_session()

            session:_set_session_option("thought_level", "high", function() end)
            session:_set_session_option("model", "m", function() end)

            assert.equal("effort", set_spy.calls[1][3])
            assert.equal("model-id", set_spy.calls[2][3])
        end)

        it("reports an option the provider no longer offers", function()
            local session, set_spy = make_session()
            session.config_options.thought_level = nil
            local notify_stub = spy.stub(Logger, "notify")
            MiniTest.finally(function()
                notify_stub:revert()
            end)

            session:_set_session_option("thought_level", "high", function() end)

            assert.spy(set_spy).was.called(0)
            assert.equal(vim.log.levels.ERROR, notify_stub.calls[1][2])
        end)
    end)

    describe("_handle_thought_level_change", function()
        --- @param err table|nil Error the provider answers the option change with
        local function make_session(err)
            local config_options = AgentConfigOptions:new(
                function() end,
                function() end
            )
            --- @param level string
            --- @return agentic.ConfigOption[]
            local function options_at(level)
                return {
                    {
                        id = "effort",
                        category = "thought_level",
                        currentValue = level,
                        name = "Effort",
                        options = {
                            { value = "low", name = "Low" },
                            { value = "high", name = "High" },
                        },
                    },
                }
            end
            config_options:set_options(options_at("low"))
            local notice_spy = spy.new(function() end)
            local session = {
                session_id = "s",
                agent = {
                    set_config_option = function(_, _sid, _id, value, cb)
                        if err then
                            cb(nil, err)
                        else
                            cb({ configOptions = options_at(value) }, nil)
                        end
                    end,
                },
                config_options = config_options,
                message_writer = { write_notice = notice_spy },
                _handle_new_config_options = function(this, options)
                    this.config_options:set_options(options)
                end,
                render_info = function() end,
                _set_session_option = SessionManager._set_session_option,
                _handle_thought_level_change = SessionManager._handle_thought_level_change,
                _notice_thought_level_switched = SessionManager._notice_thought_level_switched,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                _turn_open = SessionManager._turn_open,
            } --[[@as agentic.SessionManager]]
            return session, notice_spy
        end

        it("notices the level from the reply's options", function()
            local session, notice_spy = make_session()

            session:_handle_thought_level_change("high", { as_notice = true })

            assert.spy(notice_spy).was.called(1)
            local notice = notice_spy.calls[1][2]
            assert.equal(Glyphs.COMMAND.effort, notice.glyph)
            assert.equal("Effort: High", notice.title)
        end)

        it("writes no notice without as_notice", function()
            local session, notice_spy = make_session()

            session:_handle_thought_level_change("high")

            assert.spy(notice_spy).was.called(0)
        end)

        it("renders the info panel once the level is set", function()
            local session = make_session()
            local level_at_render
            session.render_info = function(this)
                level_at_render = this.config_options:current_thought_level()
            end

            session:_handle_thought_level_change("high")

            assert.equal("high", level_at_render)
        end)

        it("drops the response of a session destroyed meanwhile", function()
            local session, notice_spy = make_session()
            local render_spy = spy.new(function() end)
            session.render_info = render_spy --[[@as function]]
            session.destroyed = true

            session:_handle_thought_level_change("high", { as_notice = true })

            assert.equal("low", session.config_options:current_thought_level())
            assert.spy(notice_spy).was.called(0)
            assert.spy(render_spy).was.called(0)
        end)

        it("reports a failed change as an error, not a notice", function()
            local session, notice_spy = make_session({ message = "nope" })
            local notify_stub = spy.stub(Logger, "notify")
            MiniTest.finally(function()
                notify_stub:revert()
            end)

            session:_handle_thought_level_change("high", { as_notice = true })

            assert.spy(notice_spy).was.called(0)
            assert.spy(notify_stub).was.called(1)
            assert.equal(vim.log.levels.ERROR, notify_stub.calls[1][2])
        end)
    end)

    describe("_handle_model_change", function() end)

    describe("_display_context_usage", function()
        --- @param usage table|nil
        --- @return agentic.ui.MessageWriter.Notice
        local function notice_for(usage)
            local captured
            local session = {
                _usage = usage,
                message_writer = {
                    write_notice = function(_, notice)
                        captured = notice
                    end,
                },
                _display_context_usage = SessionManager._display_context_usage,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                _turn_open = SessionManager._turn_open,
            } --[[@as agentic.SessionManager]]

            session:_display_context_usage()
            return captured
        end

        it("titles with the totals and bodies the cost", function()
            local notice = notice_for({
                used = 72400,
                size = 200000,
                cost = { amount = 0.0412, currency = "USD" },
            })

            assert.equal("72.4k / 200k tokens (36%)", notice.title)
            assert.same({ "- Cost: 0.0412 USD" }, notice.body)
        end)

        it("falls back to a bare title with no totals to show", function()
            local notice = notice_for(nil)

            assert.equal("context", notice.title)
            assert.same({ "No usage data available yet." }, notice.body)
        end)

        it("omits the cost when the provider reported none", function()
            local notice = notice_for({ used = 1000, size = 200000 })

            assert.same({}, notice.body)
        end)

        it("keeps a cost figure away from the no-data line", function()
            -- size 0 means no totals; a spend figure under "no usage data"
            -- would contradict the line above it.
            local notice = notice_for({
                used = 0,
                size = 0,
                cost = { amount = 1, currency = "USD" },
            })

            assert.same({ "No usage data available yet." }, notice.body)
        end)
    end)

    describe("render_info", function()
        it("renders the snapshot and fits the panel", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            MiniTest.finally(function()
                vim.api.nvim_buf_delete(bufnr, { force = true })
            end)
            local resize_spy = spy.new(function() end)
            local session = {
                agent = {
                    provider_config = { name = "Claude" },
                    auth_status = { kind = "none", label = "None" },
                },
                config_options = {
                    current_model_id = function()
                        return nil
                    end,
                    current_thought_level_label = function()
                        return nil
                    end,
                },
                widget = {
                    panel_buf = function()
                        return bufnr
                    end,
                    resize_panel = resize_spy,
                },
                _info_snapshot = SessionManager._info_snapshot,
                render_info = SessionManager.render_info,
            } --[[@as agentic.SessionManager]]

            session:render_info()

            assert.same({
                "- Provider: Claude",
                "- Model: ",
                "- Account: not logged in",
            }, vim.api.nvim_buf_get_lines(bufnr, 0, -1, false))
            assert.spy(resize_spy).was.called(1)
            assert.equal("info", resize_spy.calls[1][2])
        end)

        it("does nothing without an info buffer", function()
            local resize_spy = spy.new(function() end)
            local session = {
                widget = {
                    panel_buf = function()
                        return nil
                    end,
                    resize_panel = resize_spy,
                },
                render_info = SessionManager.render_info,
            } --[[@as agentic.SessionManager]]

            session:render_info()

            assert.spy(resize_spy).was.called(0)
        end)
    end)

    describe("on_tool_call_update: buffer reload", function()
        --- @type TestStub
        local checktime_stub
        --- @type TestStub
        local schedule_stub

        --- @param tool_call_blocks table<string, table>
        --- @return agentic.SessionManager
        local function make_session(tool_call_blocks)
            --- @type agentic.SessionManager
            local session = {
                message_writer = {
                    update_tool_call_block = function() end,
                    tool_call_blocks = tool_call_blocks,
                },
                permission_manager = {
                    current_request = nil,
                    queue = {},
                    remove_request_by_tool_call_id = function() end,
                    finalize_edit_range = function() end,
                    drop_pending_edit = function() end,
                    has_edit_range = function()
                        return true
                    end,
                },
                _try_record_edit_range = function() end,
                _record_file_op = function() end,
                tail_lines = { reposition = function() end },
                _sync_output_tail = SessionManager._sync_output_tail,
            } --[[@as agentic.SessionManager]]
            with_main_view(session)
            return session
        end

        before_each(function()
            checktime_stub = spy.stub(vim.cmd, "checktime")
            schedule_stub = spy.stub(vim, "schedule")
            schedule_stub:invokes(function(fn)
                fn()
            end)
        end)

        after_each(function()
            checktime_stub:revert()
            schedule_stub:revert()
        end)

        it("calls checktime for each file-mutating kind", function()
            for _, kind in ipairs({
                "edit",
                "create",
                "write",
                "delete",
                "move",
            }) do
                checktime_stub:reset()
                local tc_id = "tc-" .. kind
                local session = make_session({
                    [tc_id] = { kind = kind, status = "in_progress" },
                })

                SessionManager._on_tool_call_update(
                    session,
                    { tool_call_id = tc_id, status = "completed" }
                )

                assert.spy(checktime_stub).was.called(1)
            end
        end)

        it("does not call checktime for failed tool calls", function()
            local session = make_session({
                ["tc-1"] = { kind = "edit", status = "in_progress" },
            })

            SessionManager._on_tool_call_update(
                session,
                { tool_call_id = "tc-1", status = "failed" }
            )

            assert.spy(checktime_stub).was.called(0)
        end)

        it("does not call checktime for non-mutating kinds", function()
            local session = make_session({
                ["tc-1"] = { kind = "read", status = "in_progress" },
            })

            SessionManager._on_tool_call_update(
                session,
                { tool_call_id = "tc-1", status = "completed" }
            )

            assert.spy(checktime_stub).was.called(0)
        end)

        it("does not call checktime when tracker is missing", function()
            local debug_stub = spy.stub(Logger, "debug")
            local session = make_session({})

            SessionManager._on_tool_call_update(
                session,
                { tool_call_id = "tc-missing", status = "completed" }
            )

            assert.spy(checktime_stub).was.called(0)
            debug_stub:revert()
        end)
    end)

    describe("_record_file_op", function()
        --- @param tracker table|nil MessageWriter tracker for "tc-1"
        --- @return agentic.SessionManager
        --- @return table[] recorded
        local function make_session(tracker)
            --- @type table[]
            local recorded = {}
            --- @type agentic.SessionManager
            local session = {
                message_writer = {
                    tool_call_blocks = tracker and { ["tc-1"] = tracker } or {},
                },
                file_activity = {
                    record = function(_self, op)
                        table.insert(recorded, op)
                        return true
                    end,
                },
                _record_file_op = SessionManager._record_file_op,
                _record_shell_ops = SessionManager._record_shell_ops,
            } --[[@as agentic.SessionManager]]
            with_main_view(session)
            return session, recorded
        end

        it("records a completed edit against the tracker's path", function()
            -- One hunk only adds lines, the other has old lines: an edit.
            local session, recorded = make_session({
                kind = "edit",
                status = "completed",
                argument = "/repo/a.lua",
                diff = {
                    hunks = {
                        { old_lines = {}, new_lines = { "added" } },
                        { old_lines = { "before" }, new_lines = { "after" } },
                    },
                },
            })

            session:_record_file_op("tc-1")

            assert.equal(1, #recorded)
            assert.equal("/repo/a.lua", recorded[1].path)
            assert.equal("edit", recorded[1].op)
            assert.equal("tc-1", recorded[1].tool_call_id)
        end)

        it("prefers the provider's own created-or-not answer", function()
            -- A whole-file write over an existing file: the diff has no old
            -- side, so only file_created distinguishes it from a creation.
            local session, recorded = make_session({
                kind = "edit",
                status = "completed",
                argument = "/repo/a.lua",
                file_created = false,
                diff = {
                    hunks = { { old_lines = {}, new_lines = { "whole file" } } },
                },
            })

            session:_record_file_op("tc-1")

            assert.equal("edit", recorded[1].op)
        end)

        it("falls back to an empty diff old side meaning creation", function()
            local session, recorded = make_session({
                kind = "edit",
                status = "completed",
                argument = "/repo/new.lua",
                diff = {
                    hunks = { { old_lines = {}, new_lines = { "hello" } } },
                },
            })

            session:_record_file_op("tc-1")

            assert.equal("create", recorded[1].op)
        end)

        it("records a delete kind as a deletion", function()
            local session, recorded = make_session({
                kind = "delete",
                status = "completed",
                argument = "/repo/a.lua",
            })

            session:_record_file_op("tc-1")

            assert.equal("delete", recorded[1].op)
        end)

        it("carries the provider's hunk ranges through", function()
            local session, recorded = make_session({
                kind = "edit",
                status = "completed",
                argument = "/repo/a.lua",
                diff = {
                    hunks = { { old_lines = { "x" }, new_lines = { "y" } } },
                },
                hunk_ranges = { { start_line = 9, end_line = 11 } },
            })

            session:_record_file_op("tc-1")

            assert.same(
                { { start_line = 9, end_line = 11 } },
                recorded[1].ranges
            )
        end)

        it("lowercases the kind before dispatching", function()
            -- display_kind hides the casing of a kind.
            local session, recorded = make_session({
                kind = "Edit",
                status = "completed",
                argument = "/repo/a.lua",
                diff = {
                    hunks = { { old_lines = { "x" }, new_lines = { "y" } } },
                },
            })

            session:_record_file_op("tc-1")

            assert.equal(1, #recorded)
        end)

        it("ignores a call that has not finished", function()
            local session, recorded = make_session({
                kind = "edit",
                status = "in_progress",
                argument = "/repo/a.lua",
            })

            session:_record_file_op("tc-1")

            assert.equal(0, #recorded)
        end)

        it("ignores a failed call, which includes a rejected prompt", function()
            local session, recorded = make_session({
                kind = "edit",
                status = "failed",
                argument = "/repo/a.lua",
            })

            session:_record_file_op("tc-1")

            assert.equal(0, #recorded)
        end)

        describe("a shell command", function()
            --- The facts of a decision record that found `effects`.
            --- @param effects agentic.FileEffect[]
            --- @return agentic.ShellFacts
            local function facts(effects)
                return { read_only = false, leaves = {}, effects = effects }
            end

            it(
                "records the files its decision found it writes and deletes",
                function()
                    local session, recorded = make_session({
                        kind = "execute",
                        status = "completed",
                        argument = "echo x > /nonexistent-root/a && rm /nonexistent-root/b",
                        shell_facts = facts({
                            {
                                kind = "write",
                                mode = "truncate",
                                path = "/nonexistent-root/a",
                            },
                            {
                                kind = "write",
                                mode = "delete",
                                path = "/nonexistent-root/b",
                            },
                        }),
                    })

                    session:_record_file_op("tc-1")

                    assert.same({
                        {
                            tool_call_id = "tc-1",
                            path = "/nonexistent-root/a",
                            op = "edit",
                            source = "parsed",
                        },
                        {
                            tool_call_id = "tc-1",
                            path = "/nonexistent-root/b",
                            op = "delete",
                            source = "parsed",
                        },
                    }, recorded)
                end
            )

            it("resolves a relative path against the session's cwd", function()
                local session, recorded = make_session({
                    kind = "execute",
                    status = "completed",
                    argument = "rm x",
                    shell_facts = facts({
                        { kind = "write", mode = "delete", path = "x" },
                    }),
                })
                session._cwd = "/repo"

                session:_record_file_op("tc-1")

                assert.equal("/repo/x", recorded[1].path)
            end)

            it("records nothing without a decision record", function()
                local session, recorded = make_session({
                    kind = "execute",
                    status = "completed",
                    argument = "rm /tmp/b",
                })

                session:_record_file_op("tc-1")

                assert.equal(0, #recorded)
            end)

            it("records a command that ran and exited non-zero", function()
                local session, recorded = make_session({
                    kind = "execute",
                    status = "failed",
                    argument = "rm /tmp/b",
                    shell_facts = facts({
                        { kind = "write", mode = "delete", path = "/tmp/b" },
                    }),
                })

                session:_record_file_op("tc-1")

                assert.equal(1, #recorded)
            end)

            it("ignores a command that was rejected", function()
                local session, recorded = make_session({
                    kind = "execute",
                    status = "failed",
                    rejection = "the user rejected it",
                    argument = "rm /tmp/b",
                    shell_facts = facts({
                        { kind = "write", mode = "delete", path = "/tmp/b" },
                    }),
                })

                session:_record_file_op("tc-1")

                assert.equal(0, #recorded)
            end)

            it("ignores a command that has not finished", function()
                local session, recorded = make_session({
                    kind = "execute",
                    status = "in_progress",
                    argument = "rm /tmp/b",
                    shell_facts = facts({
                        { kind = "write", mode = "delete", path = "/tmp/b" },
                    }),
                })

                session:_record_file_op("tc-1")

                assert.equal(0, #recorded)
            end)
        end)

        it("ignores non-mutating kinds", function()
            for _, kind in ipairs({ "read", "search", "fetch" }) do
                local session, recorded = make_session({
                    kind = kind,
                    status = "completed",
                    argument = "/repo/a.lua",
                })

                session:_record_file_op("tc-1")

                assert.equal(0, #recorded)
            end
        end)

        it("ignores a mutation with no path", function()
            local session, recorded = make_session({
                kind = "edit",
                status = "completed",
                argument = "",
            })

            session:_record_file_op("tc-1")

            assert.equal(0, #recorded)
        end)

        it("ignores an unknown tool call", function()
            local session, recorded = make_session(nil)

            session:_record_file_op("tc-1")

            assert.equal(0, #recorded)
        end)

        it("does nothing while tracking is disabled", function()
            local original = Config.windows.activity
            Config.windows.activity =
                vim.tbl_extend("force", original, { display = false })

            local session, recorded = make_session({
                kind = "edit",
                status = "completed",
                argument = "/repo/a.lua",
                diff = {
                    hunks = { { old_lines = { "x" }, new_lines = { "y" } } },
                },
            })

            session:_record_file_op("tc-1")

            assert.equal(0, #recorded)
            Config.windows.activity = original
        end)
    end)

    describe("notifications.bell", function()
        --- @type TestStub
        local bell_stub
        --- @type TestStub
        local schedule_stub
        local original_notifications

        before_each(function()
            original_notifications = Config.notifications
            bell_stub = spy.stub(SessionManager, "_ring_bell")
            schedule_stub = spy.stub(vim, "schedule")
            schedule_stub:invokes(function(fn)
                fn()
            end)
        end)

        after_each(function()
            Config.notifications = original_notifications
            bell_stub:revert()
            schedule_stub:revert()
        end)

        --- Build a minimal session whose turns the test reports.
        --- @return agentic.SessionManager
        local function make_session()
            local noop = function() end
            local empty = function()
                return true
            end
            return with_turns(with_main_view({
                session_id = "s-1",
                id = 1,
                is_generating = false,
                destroyed = false,
                agent = {
                    provider_config = { name = "Test" },
                    send_prompt = noop,
                    usage_limit = UsageLimit:new(function() end),
                },
                message_writer = {
                    write_message = noop,
                    write_user_prompt = noop,
                    write_error_message = function()
                        return nil, nil
                    end,
                    finalize_turn = noop,
                    set_turn_usage = noop,
                    any_following = empty,
                    tool_call_blocks = {},
                },
                _end_open_tool_calls = noop,
                _finalize_turn = SessionManager._finalize_turn,
                _show_name = noop,
                _show_title = noop,
                _held_tool_call_updates = {},
                tail_lines = {
                    show_step = noop,
                    clear_step = noop,
                    show_prompts = noop,
                    reposition = noop,
                },
                widget = {
                    buf_nrs = { agent = 0 },
                    get_chat_width = function()
                        return 80
                    end,
                    set_idle = noop,
                    set_running = noop,
                    set_chat_title = noop,
                    rename_buffers = noop,
                    input_dispatch = {
                        next_queued_block = function()
                            return nil
                        end,
                        consume_queued_block = noop,
                    },
                },
                permission_manager = {
                    current_request = nil,
                    queue = {},
                },
                todo_list = { close_if_all_completed = noop },
                file_list = { is_empty = empty },
                code_selection = { is_empty = empty },
                diagnostics_list = { is_empty = empty },
                _handle_input_submit = SessionManager._handle_input_submit,
                _handle_input_submit_inner = SessionManager._handle_input_submit_inner,
                _send_user_prompt = SessionManager._send_user_prompt,
                _dispatch_turn = SessionManager._dispatch_turn,
                _set_generating = SessionManager._set_generating,
                _notify_attention = SessionManager._notify_attention,
                file_activity = { serialize = noop },
                config_options = { current_model_id = noop },
                _turn_open = SessionManager._turn_open,
                _sync_modified = SessionManager._sync_modified,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _drain_queue = SessionManager._drain_queue,
                _commands_pending = 0,
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
            } --[[@as agentic.SessionManager]]))
        end

        it("calls _ring_bell on response complete", function()
            local session = make_session()
            session:_handle_input_submit("hello")
            run_turn(session)
            assert.spy(bell_stub).was.called(1)
        end)

        it("calls _ring_bell on response error too", function()
            local session = make_session()
            session:_handle_input_submit("hello")
            run_turn(session, failed_turn("some error"))
            assert.spy(bell_stub).was.called(1)
        end)

        describe("of a child agent", function()
            --- A child agent, its reports recorded by `_report_to_parent`.
            --- @return agentic.SessionManager
            local function make_agent()
                local session = make_session()
                session.parent_id = 99
                session._report_to_parent = spy.new(function() end)
                return session
            end

            --- The `idle` fields of a turn that ended as its pi process
            --- exited.
            local exited = {
                stop_reason = "error",
                error = {
                    code = AgentClient.ERROR_CODES.TRANSPORT_ERROR,
                    message = "pi exited",
                },
            }

            -- A run that settles reports from the child's pi extension. An
            -- instant turn (an extension command) ends as `run_turn` does.
            it("rings no bell and sends no report at its turn end", function()
                local session = make_agent()
                session:_handle_input_submit("hello")
                run_turn(session)
                session:_handle_input_submit("again")
                run_turn(session, failed_turn("overloaded"))
                session:_handle_input_submit("stop")
                run_turn(session, { stop_reason = "cancelled" })
                assert.spy(bell_stub).was.called(0)
                assert.spy(session._report_to_parent).was.called(0)
            end)

            it("reports the exit of its pi process", function()
                local session = make_agent()
                session:_handle_input_submit("hello")
                run_turn(session, exited)
                assert
                    .spy(session._report_to_parent).was
                    .called_with(session, "pi exited")
            end)

            -- The parent reads the due report when it hears of the change,
            -- so it does not mark itself idle before the report's turn.
            it("reports before it tells its parent it stopped", function()
                local SessionRegistry = require("agentic.session_registry")
                local log = {}
                local session = make_agent()
                SessionRegistry.by_id[99] = {
                    permission_manager = session.permission_manager,
                    on_child_changed = function()
                        table.insert(log, "changed")
                    end,
                } --[[@as agentic.SessionManager]]
                MiniTest.finally(function()
                    SessionRegistry.by_id[99] = nil
                end)
                session._report_to_parent = function()
                    table.insert(log, "report")
                end
                session:_handle_input_submit("hello")
                run_turn(session, exited)

                assert.same(
                    { "report", "changed" },
                    { log[#log - 1], log[#log] }
                )
            end)

            it("reports a task that failed before it was taken in", function()
                local sink = {}
                local session = make_agent()
                session.agent.send_prompt = function(_, _, _, _, cb)
                    table.insert(sink, cb)
                end
                session.send_from = SessionManager.send_from
                session:send_from("agent", "the task")
                sink[1](nil, {
                    code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
                    message = "no model",
                })
                assert
                    .spy(session._report_to_parent).was
                    .called_with(session, "no model")
            end)

            --- @param host_win integer|nil
            --- @return agentic.SessionManager
            local function with_float(host_win)
                local session = make_agent()
                session._permission_owner = {}
                session.permission_manager.current_request =
                    { owner = session._permission_owner }
                session.permission_manager.permission_float = {
                    host_win = function()
                        return host_win
                    end,
                }
                return session
            end

            it("rings for a permission request", function()
                with_float(nil):_notify_attention(false)
                assert.spy(bell_stub).was.called(1)
            end)

            it(
                "rings no bell for a permission request in the float's window",
                function()
                    with_float(vim.api.nvim_get_current_win()):_notify_attention(
                        false
                    )
                    assert.spy(bell_stub).was.called(0)
                end
            )
        end)
    end)

    describe("send_prompt error dispatch", function()
        local MessageWriter = require("agentic.ui.message_writer")
        local Recovery = require("agentic.session_recovery")
        --- @type TestStub
        local auto_continue_stub
        --- @type TestStub
        local schedule_stub

        before_each(function()
            auto_continue_stub = spy.stub(Recovery, "offer_auto_continue")
            schedule_stub = spy.stub(vim, "schedule")
            schedule_stub:invokes(function(fn)
                fn()
            end)
        end)

        after_each(function()
            auto_continue_stub:revert()
            schedule_stub:revert()
        end)

        --- Minimal session whose write_error_message reports the given
        --- class, and whose turns the test reports. `sink` collects the
        --- writes and prompts the turn tail produces, and the callbacks of
        --- the prompts sent (`answers`).
        --- @param error_type string|nil
        --- @param sink table|nil
        --- @return agentic.SessionManager
        local function make_session(error_type, sink)
            local noop = function() end
            local empty = function()
                return true
            end
            sink = sink or {}
            sink.drains = sink.drains or 0
            sink.errors = sink.errors or {}
            sink.actions = sink.actions or {}
            sink.prompts = sink.prompts or {}
            sink.answers = sink.answers or {}
            sink.headings = sink.headings or {}
            sink.stamped = sink.stamped or {}

            --- Records the stamp under `key` and makes the status stick, so a
            --- second sweep over the same writer finds nothing left.
            --- @param key string Which writer the stamp went to
            --- @return fun(this: table, update: table)
            local function record_stamp(key)
                sink.stamped[key] = {}
                return function(this, update)
                    table.insert(sink.stamped[key], update)
                    this.tool_call_blocks[update.tool_call_id].status =
                        update.status
                end
            end

            local session = with_main_view({
                session_id = "s-1",
                id = 1,
                is_generating = false,
                destroyed = false,
                _session_epoch = 0,
                agent = {
                    provider_config = { name = "Test" },
                    send_prompt = function(_self, _sid, prompt, _delivery, cb)
                        table.insert(sink.prompts, prompt)
                        table.insert(sink.answers, cb)
                    end,
                },
                message_writer = {
                    write_message = noop,
                    write_user_prompt = function(_self, text, extra_lines)
                        table.insert(sink.headings, text)
                        sink.extra_lines = extra_lines
                    end,
                    write_error_message = function(_self, err)
                        table.insert(sink.errors, err)
                        return error_type, nil
                    end,
                    write_error_action = function(_self, text)
                        table.insert(sink.actions, text)
                    end,
                    finalize_turn = noop,
                    set_turn_usage = noop,
                    any_following = empty,
                    tool_call_blocks = {},
                    nonfinal_tool_call_ids = MessageWriter.nonfinal_tool_call_ids,
                    stamp_open_calls = MessageWriter.stamp_open_calls,
                    update_tool_call_block = record_stamp("main"),
                },
                _end_open_tool_calls = SessionManager._end_open_tool_calls,
                _finalize_turn = SessionManager._finalize_turn,
                _show_name = noop,
                _show_title = noop,
                _held_tool_call_updates = {},
                tail_lines = {
                    show_step = noop,
                    clear_step = noop,
                    show_prompts = noop,
                    reposition = noop,
                },
                widget = {
                    buf_nrs = { agent = 0 },
                    get_chat_width = function()
                        return 80
                    end,
                    set_idle = noop,
                    set_running = noop,
                    set_chat_title = noop,
                    rename_buffers = noop,
                    input_dispatch = {
                        next_queued_block = function()
                            sink.drains = (sink.drains or 0) + 1
                            return nil
                        end,
                        consume_queued_block = noop,
                    },
                },
                permission_manager = { current_request = nil, queue = {} },
                todo_list = { close_if_all_completed = noop },
                file_list = { is_empty = empty },
                code_selection = { is_empty = empty },
                diagnostics_list = { is_empty = empty },
                _ring_bell = noop,
                _handle_input_submit = SessionManager._handle_input_submit,
                _handle_input_submit_inner = SessionManager._handle_input_submit_inner,
                _send_user_prompt = SessionManager._send_user_prompt,
                send_from = SessionManager.send_from,
                _dispatch_turn = SessionManager._dispatch_turn,
                _set_generating = SessionManager._set_generating,
                _notify_attention = SessionManager._notify_attention,
                file_activity = { serialize = noop },
                config_options = { current_model_id = noop },
                _turn_open = SessionManager._turn_open,
                _sync_modified = SessionManager._sync_modified,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _drain_queue = SessionManager._drain_queue,
                _commands_pending = 0,
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
            } --[[@as agentic.SessionManager]])
            with_turns(session)
            setmetatable(session.agent, { __index = AgentClient })
            session.agent.usage_limit = UsageLimit:new(function() end)
            return session
        end

        describe("prompt content", function()
            local Attachments = require("agentic.attachments")

            --- A context list that holds `items`.
            --- @param items table[]
            local function list_of(items)
                return {
                    is_empty = function()
                        return #items == 0
                    end,
                    take = function()
                        return items
                    end,
                }
            end

            it("sends only the attachment elements and the input", function()
                local base64_stub = spy.stub(FileSystem, "read_file_base64")
                base64_stub:returns("data")
                MiniTest.finally(function()
                    base64_stub:revert()
                end)
                local sink = {}
                local session = make_session(nil, sink)
                session._cwd = "/project"
                session.code_selection = list_of({
                    {
                        lines = { "x" },
                        start_line = 1,
                        end_line = 1,
                        file_path = "/tmp/a.lua",
                        file_type = "lua",
                    },
                })
                session.file_list = list_of({ "/tmp/b.txt", "/tmp/c.png" })
                session.diagnostics_list = list_of({
                    {
                        bufnr = 1,
                        lnum = 0,
                        col = 0,
                        severity = vim.diagnostic.severity.ERROR,
                        message = "bad",
                        file_path = "/tmp/a.lua",
                    },
                })

                session:_handle_input_submit("hello")

                local texts = {}
                local images = 0
                for _, block in ipairs(sink.prompts[1]) do
                    if block.type == "text" then
                        table.insert(texts, block.text)
                    else
                        images = images + 1
                    end
                end
                local parsed = Attachments.parse(table.concat(texts, "\n\n"))
                assert.equal("hello", parsed.input)
                assert.same(
                    { "selection", "file", "file", "diagnostic" },
                    vim.tbl_map(function(item)
                        return item.kind
                    end, parsed.items)
                )
                assert.equal("/tmp/c.png", parsed.items[3].path)
                assert.equal(1, images)

                start_turn(session)
                assert.truthy(
                    vim.list_contains(sink.extra_lines, "  - @/tmp/b.txt")
                )
            end)
        end)

        describe("in-flight gate accounting", function()
            it("releases the gate when the turn ends", function()
                local session = make_session(nil, {})

                session:_handle_input_submit("hello")
                start_turn(session)
                assert.equal("in_flight", session:_busy_reason())
                end_turn(session)

                assert.is_nil(session:_busy_reason())
            end)

            it(
                "keeps a turn outstanding when a submit lands mid-turn",
                function()
                    local sink = {}
                    local session = make_session(nil, sink)

                    assert.is_true(session:_handle_input_submit("first"))
                    start_turn(session)
                    assert.is_true(session:_handle_input_submit("second"))

                    assert.equal(2, #sink.prompts)
                    assert.equal(1, #session._taken)
                    assert.equal(1, #session._untaken)
                    assert.equal("in_flight", session:_busy_reason())
                end
            )

            -- A turn ending with the mid-turn submit's turn still outstanding
            -- owes the reader its own boundary — the footer, the separator and
            -- the per-turn writer flags, which corrupt the next turn if they
            -- carry — but none of the signals that say the session went idle.
            it("ends its own turn without ending the session's", function()
                local session = make_session(nil, {})
                local finalized = 0
                session.message_writer.finalize_turn = function()
                    finalized = finalized + 1
                end
                local consumed = 0
                session.widget.input_dispatch.next_queued_block = function()
                    return { text = "queued", sr = 0, er = 0 }
                end
                session.widget.input_dispatch.consume_queued_block = function()
                    consumed = consumed + 1
                end

                session:_handle_input_submit("hello")
                start_turn(session)
                session:_handle_input_submit("mid-turn")
                end_turn(session, { more = true })

                assert.equal(1, finalized)
                assert.is_true(session.is_generating)
                -- The queue still advances one block per turn, which is the one
                -- thing the in-flight reason is left to hold.
                assert.equal(0, consumed)
            end)
        end)

        describe("unfinished turn's tool call sweep", function()
            --- Run one turn that ends with `fields`, over a session holding
            --- one non-final and one completed call in the chat.
            --- @param fields table As `end_turn`'s
            --- @return table sink
            local function turn_over_pending_calls(fields)
                local sink = {}
                local session = make_session(nil, sink)
                session.message_writer.tool_call_blocks = {
                    ["main-pending"] = { status = "pending" },
                    ["main-done"] = { status = "completed" },
                }
                session:_handle_input_submit("hello")
                run_turn(session, fields)
                return sink
            end

            for reason, word in pairs({
                cancelled = "interrupted",
                max_tokens = "max_tokens",
            }) do
                it("stamps the chat's non-final calls at " .. reason, function()
                    local sink =
                        turn_over_pending_calls({ stop_reason = reason })

                    assert.same({
                        {
                            tool_call_id = "main-pending",
                            status = "failed",
                            ended_as = word,
                        },
                    }, sink.stamped.main)
                end)
            end

            it("ends the chat's non-final calls failed at an error", function()
                local sink = {}
                local session = make_session(nil, sink)
                session.message_writer.tool_call_blocks = {
                    ["main-pending"] = { status = "pending" },
                }
                session:_handle_input_submit("hello")
                run_turn(session, failed_turn("boom"))

                assert.same({
                    {
                        tool_call_id = "main-pending",
                        status = "failed",
                        ended_as = "failed",
                    },
                }, sink.stamped.main)
            end)

            it("leaves a normally-ended turn's calls alone", function()
                local sink =
                    turn_over_pending_calls({ stop_reason = "end_turn" })

                assert.same({}, sink.stamped.main)
            end)
        end)

        describe("drain trigger", function()
            --- Run one turn that ends with `fields`.
            --- @param fields table|nil As `end_turn`'s
            --- @return integer drains
            local function drains_after(fields)
                local sink = {}
                local session = make_session(nil, sink)
                session:_handle_input_submit("hello")
                run_turn(session, fields)
                return sink.drains
            end

            it("drains on a normal end_turn", function()
                assert.equal(1, drains_after())
            end)

            -- <C-c>. The user stopping a turn that went sideways is asking a
            -- question, not releasing the next task.
            it("does not drain a cancelled turn", function()
                assert.equal(0, drains_after({ stop_reason = "cancelled" }))
            end)

            it("does not drain a turn that ended early", function()
                assert.equal(0, drains_after({ stop_reason = "max_tokens" }))
                assert.equal(0, drains_after(failed_turn("boom")))
            end)

            it("reads an idle without a stop reason as end_turn", function()
                local sink = {}
                local session = make_session(nil, sink)
                session:_handle_input_submit("hello")
                start_turn(session)
                session:_on_turn_state({ state = "idle" })

                assert.equal(1, sink.drains)
            end)

            it(
                "drains at a compaction's end, unless it was cancelled",
                function()
                    for reason, drains in pairs({ end_turn = 1, cancelled = 0 }) do
                        local sink = {}
                        local session = make_session(nil, sink)
                        session:_on_turn_state({
                            state = "running",
                            compaction = true,
                        })
                        assert.equal("compacting", session:_busy_reason())

                        end_turn(session, { stop_reason = reason })

                        assert.is_nil(session:_busy_reason())
                        assert.equal(drains, sink.drains)
                    end
                end
            )

            it("ends no turn for a local command", function()
                local session = make_session(nil, {})
                session._run_local_command = function() end
                local ended = spy.on(session, "_end_turn")
                MiniTest.finally(function()
                    ended:revert()
                end)

                session:_handle_input_submit("/context")

                assert.spy(ended).was.called(0)
            end)
        end)

        describe("send_from", function()
            local original_hooks

            before_each(function()
                original_hooks = Config.hooks
            end)

            after_each(function()
                Config.hooks = original_hooks
            end)

            it("signs the prompt with its author", function()
                local sink = {}
                local session = make_session(nil, sink)
                local signs = {}
                session.message_writer.write_user_prompt = function(
                    _self,
                    text,
                    _extra,
                    author
                )
                    table.insert(signs, { text, author })
                end

                assert.is_nil(session:send_from("agent", "check"))
                start_turn(session)

                assert.same({ { "check", "agent" } }, signs)
                assert.equal("check", sink.prompts[1][1].text)
            end)

            it("runs no on_prompt_submit hook", function()
                local submits = {}
                Config.hooks = {
                    on_prompt_submit = function(data)
                        table.insert(submits, data.prompt)
                    end,
                }
                local session = make_session(nil, {})

                session:send_from("agent", "check")

                assert.same({}, submits)
            end)

            it("returns the cause of a held prompt", function()
                local session = make_session(nil, {})
                session._loading = true

                assert.equal(
                    "the session is still loading",
                    session:send_from("agent", "check")
                )
            end)

            it("holds a prompt during a usage limit", function()
                local sink = {}
                local session = make_session(nil, sink)
                session.agent.usage_limit.resets_at = os.time() + 600

                assert.equal(
                    "the usage limit holds",
                    session:send_from("agent", "check")
                )
                assert.same({}, sink.prompts)
            end)
        end)

        it("offers to continue a run no prompt started", function()
            local session = make_session("usage_limit")
            local reset = os.time() + 3600
            session.message_writer.write_error_message = function()
                return "usage_limit", reset
            end
            session:_on_turn_state({ state = "running" })
            end_turn(session, failed_turn("You've hit your limit"))
            assert.spy(auto_continue_stub).was.called(1)
            session.agent.usage_limit:stop()
        end)

        -- A compaction leaves no reply to continue.
        it("holds a usage limit for a manual compaction", function()
            local session = make_session("usage_limit")
            local reset = os.time() + 3600
            session.message_writer.write_error_message = function()
                return "usage_limit", reset
            end
            session:_on_turn_state({ state = "running", compaction = true })
            end_turn(session, failed_turn("You've hit your limit"))
            assert.equal(reset, session.agent.usage_limit.resets_at)
            assert.spy(auto_continue_stub).was.called(0)
            session.agent.usage_limit:stop()
        end)

        it("billing_error offers no auto-continue", function()
            local session = make_session("billing_error")
            session:_handle_input_submit("hello")
            run_turn(session, failed_turn("boom"))
            assert.spy(auto_continue_stub).was.called(0)
        end)

        describe("usage limit", function()
            local NOTICE = "You've hit your limit · resets 5pm (Europe/London)"
            local RESET = os.time() + 3600

            it("holds the limit and offers to continue", function()
                local session = make_session("usage_limit")
                session.message_writer.write_error_message = function()
                    return "usage_limit", RESET
                end

                session:_handle_input_submit("hello")
                run_turn(session, failed_turn(NOTICE))

                assert.equal(RESET, session.agent.usage_limit.resets_at)
                assert.is_true(
                    auto_continue_stub:called_with(
                        session,
                        session.agent.usage_limit
                    )
                )
                session.agent.usage_limit:stop()
            end)

            it("clears attempts after a success while not held", function()
                local session = make_session(nil, {})
                session.agent.usage_limit.attempt = 2

                session:_handle_input_submit("hello")
                run_turn(session)

                assert.equal(0, session.agent.usage_limit.attempt)
            end)

            it("keeps attempts after a success while held", function()
                local session = make_session(nil, {})
                session.agent.usage_limit.attempt = 2
                session.agent.usage_limit.resets_at = os.time() + 600

                session:_handle_input_submit("hello")
                run_turn(session)

                assert.equal(2, session.agent.usage_limit.attempt)
            end)

            it("keeps attempts after another error", function()
                local session = make_session(nil, {})
                session.agent.usage_limit.attempt = 2

                session:_handle_input_submit("hello")
                run_turn(session, {
                    stop_reason = "error",
                    error = {
                        code = AgentClient.ERROR_CODES.TRANSPORT_ERROR,
                        message = "pi exited",
                    },
                })

                assert.equal(2, session.agent.usage_limit.attempt)
            end)
        end)

        describe("turn state from the client", function()
            local ResponseBoundary = require("agentic.response_boundary")
            --- @type TestStub
            local bell_stub
            --- @type TestStub
            local draft_stub

            before_each(function()
                bell_stub = spy.stub(SessionManager, "_ring_bell")
                draft_stub = spy.stub(Recovery, "return_as_draft")
            end)

            after_each(function()
                bell_stub:revert()
                draft_stub:revert()
            end)

            --- A session whose turn states come only from `_on_prompt_taken`
            --- and `_on_turn_state`, and whose prompt answers wait in
            --- `answers`. `log` records turn ends, prompt writes and idle
            --- marks in order.
            --- @return agentic.SessionManager session
            --- @return table sink
            --- @return fun(result: table|nil, err: table|nil)[] answers
            --- @return string[] log
            local function client_session()
                local sink = {}
                local session = make_session(nil, sink)
                local answers, log = sink.answers, {}
                session.message_writer.any_following = function()
                    return false
                end
                session.message_writer.finalize_turn = function()
                    table.insert(log, "end")
                end
                session.message_writer.write_user_prompt = function(_, text)
                    table.insert(sink.headings, text)
                    table.insert(log, "prompt " .. text)
                end
                session.widget.set_idle = function(_, idle)
                    table.insert(log, idle and "idle" or "not idle")
                end
                session.widget.set_waiting = function(_, waiting)
                    table.insert(log, waiting and "waiting" or "not waiting")
                end
                return session, sink, answers, log
            end

            it("forgets a due report when a turn starts", function()
                local session = client_session()
                session._report_due = true

                session:_on_turn_state({ state = "running" })

                assert.is_false(session._report_due)
            end)

            it(
                "rings no bell and marks no idle at a turn end with a report due",
                function()
                    local session, _, _, log = client_session()
                    session:_handle_input_submit("go")
                    start_turn(session)
                    session._report_due = true

                    end_turn(session)

                    assert.same({ "prompt go", "end" }, log)
                    assert.spy(bell_stub).was.called(0)
                end
            )

            describe("while a child agent works", function()
                local SessionRegistry = require("agentic.session_registry")

                before_each(function()
                    SessionRegistry.by_id[60] = {
                        id = 60,
                        parent_id = 1,
                        _report_due = false,
                        _in_flight = function()
                            return true
                        end,
                    } --[[@as agentic.SessionManager]]
                end)

                after_each(function()
                    SessionRegistry.by_id[60] = nil
                end)

                it("ends a turn waiting, with no bell or idle", function()
                    local session, _, _, log = client_session()

                    session:_handle_input_submit("go")
                    run_turn(session)

                    assert.same({ "prompt go", "waiting", "end" }, log)
                    assert.spy(bell_stub).was.called(0)
                end)

                it("stops waiting at a submit", function()
                    local session, _, _, log = client_session()
                    session:_handle_input_submit("go")
                    run_turn(session)

                    session:_handle_input_submit("next")

                    assert.equal("not waiting", log[#log])
                end)

                it(
                    "rings no bell and marks no idle when a prompt fails before take-in",
                    function()
                        local session, _, answers, log = client_session()

                        session:_handle_input_submit("go")
                        answers[1](nil, {
                            code = AgentClient.ERROR_CODES.INTERNAL_ERROR,
                            message = "no model",
                        })

                        assert.same({ "waiting", "end" }, log)
                        assert.spy(bell_stub).was.called(0)
                    end
                )
            end)

            it(
                "writes the prompt at take-in and ends the turn at idle",
                function()
                    local session, sink, answers = client_session()
                    local shown = spy.new(function() end)
                    session.tail_lines.show_prompts = shown

                    session:_handle_input_submit("hello")
                    answers[1]({ messageId = "m" }, nil)

                    assert.same({}, sink.headings)
                    assert.same(
                        { { sign = "❯ ", text = "hello" } },
                        shown.calls[#shown.calls][2]
                    )

                    session:_on_prompt_taken(true)
                    session:_on_turn_state({ state = "running" })

                    assert.same({ "hello" }, sink.headings)
                    assert.same({}, shown.calls[#shown.calls][2])
                    assert.is_true(session.is_generating)

                    session:_on_turn_state({
                        state = "idle",
                        stop_reason = "end_turn",
                    })

                    assert.is_false(session.is_generating)
                    assert.equal(1, sink.drains)
                end
            )

            it("writes a prompt sent mid-turn after the turn's end", function()
                local session, _, _, log = client_session()
                session:_handle_input_submit("first")
                session:_on_prompt_taken(true)
                session:_on_turn_state({ state = "running" })

                session:_handle_input_submit("second")
                session:_on_turn_state({
                    state = "idle",
                    stop_reason = "end_turn",
                })
                session:_on_prompt_taken(true)
                session:_on_turn_state({ state = "running" })

                assert.same({ "prompt first", "end", "prompt second" }, log)
            end)

            it("ends work no prompt started like a prompt's turn", function()
                local session, sink, _, log = client_session()
                local chunk_live = spy.new(function() end)
                session.message_writer.write_message_chunk = chunk_live
                session.main_view.response_boundary = ResponseBoundary:new()
                session._on_agent_chunk = SessionManager._on_agent_chunk

                session:_on_turn_state({ state = "running" })
                session:_on_agent_chunk({
                    content = { type = "text", text = "done" },
                    messageId = "m",
                }, "agent")
                session:_on_turn_state({
                    state = "idle",
                    stop_reason = "end_turn",
                })

                -- The prose cursor shows on a live chunk.
                assert.is_true(chunk_live.calls[1][4])
                assert.same({ "end", "idle" }, log)
                assert.spy(bell_stub).was.called(1)
                assert.equal(1, sink.drains)
            end)

            it(
                "returns a prompt cancelled before take-in, writing nothing",
                function()
                    local session, sink, answers = client_session()

                    session:_handle_input_submit("hello")
                    answers[1](nil, { code = -32800, message = "cancelled" })

                    assert.same({}, sink.errors)
                    assert.same({}, sink.headings)
                    assert.same({}, session._untaken)
                    assert.spy(draft_stub).was.called(1)
                    assert.equal("hello", draft_stub.calls[1][2])
                end
            )

            it("ends nothing at an idle while idle", function()
                local session, sink, _, log = client_session()

                session:_on_turn_state({ state = "idle" })
                session:_on_turn_state({
                    state = "idle",
                    stop_reason = "end_turn",
                })

                assert.same({}, log)
                assert.equal(0, sink.drains)
                assert.spy(bell_stub).was.called(0)
            end)

            it("holds the idle signals for a prompt not taken in", function()
                local session, sink, _, log = client_session()
                session:_on_turn_state({ state = "running" })
                session:_handle_input_submit("next")

                session:_on_turn_state({
                    state = "idle",
                    stop_reason = "end_turn",
                })

                assert.same({ "end" }, log)
                assert.spy(bell_stub).was.called(0)
                assert.equal(0, sink.drains)
                assert.is_true(session.is_generating)
            end)

            -- A cancel fails each prompt not taken in around its turn's
            -- `idle cancelled`.
            it(
                "ends idle when a cancel fails the last prompt not taken in",
                function()
                    local session, _, answers, log = client_session()
                    session:_on_turn_state({ state = "running" })
                    session:_handle_input_submit("next")

                    session:_on_turn_state({
                        state = "idle",
                        stop_reason = "cancelled",
                    })
                    answers[1](nil, { code = -32800, message = "cancelled" })

                    assert.same({ "end", "idle" }, log)
                    assert.spy(bell_stub).was.called(1)
                    assert.is_false(session.is_generating)
                    assert.equal(nil, session:_busy_reason())
                end
            )
        end)
    end)

    describe("_ring_bell", function()
        local original_notifications

        before_each(function()
            original_notifications = Config.notifications
        end)

        after_each(function()
            Config.notifications = original_notifications
        end)

        it("does not error when enabled", function()
            Config.notifications = { bell = true }
            -- Can't stub io.stderr (userdata), just verify no error
            assert.has_no_errors(function()
                SessionManager._ring_bell()
            end)
        end)

        it("does not error when disabled", function()
            Config.notifications = { bell = false }
            assert.has_no_errors(function()
                SessionManager._ring_bell()
            end)
        end)

        it("does not error when notifications is nil", function()
            Config.notifications = nil
            assert.has_no_errors(function()
                SessionManager._ring_bell()
            end)
        end)
    end)

    describe("_tagfunc", function()
        --- @type TestStub
        local lsp_tagfunc_stub
        local lsp_tags = { { name = "f", filename = "/a.lua", cmd = "1" } }

        before_each(function()
            lsp_tagfunc_stub = spy.stub(vim.lsp, "tagfunc")
            lsp_tagfunc_stub:returns(lsp_tags)
        end)

        after_each(function()
            lsp_tagfunc_stub:revert()
        end)

        it(
            "falls back to vim.lsp.tagfunc with no message at the cursor",
            function()
                local session = setmetatable({
                    _writer_of_buf = function()
                        return nil
                    end,
                }, { __index = SessionManager }) --[[@as agentic.SessionManager]]

                assert.same(lsp_tags, session:_tagfunc("f", "c"))
                assert.is_true(lsp_tagfunc_stub:called_with("f", "c"))
            end
        )

        it(
            "falls back to vim.lsp.tagfunc when no message has the tag",
            function()
                local session = setmetatable({
                    message_writer = {
                        notice_row = function()
                            return nil
                        end,
                    },
                }, { __index = SessionManager }) --[[@as agentic.SessionManager]]

                assert.same(lsp_tags, session:_tagfunc("f", ""))
                assert.is_true(lsp_tagfunc_stub:called_with("f", ""))
            end
        )
    end)

    describe("on_permission_request hook", function()
        --- @type TestStub
        local schedule_stub
        local original_hooks

        before_each(function()
            original_hooks = Config.hooks
            schedule_stub = spy.stub(vim, "schedule")
            schedule_stub:invokes(function(fn)
                fn()
            end)
        end)

        after_each(function()
            Config.hooks = original_hooks
            schedule_stub:revert()
        end)

        it("fires on_permission_request hook via invoke_hook", function()
            local hook_data
            Config.hooks = {
                on_permission_request = function(data)
                    hook_data = data
                end,
            }

            -- Invoke hook the same way P.invoke_hook does
            local hook = Config.hooks.on_permission_request
            vim.schedule(function()
                hook({
                    session_id = "s-1",
                    id = 1,
                    tool_call_id = "tc-1",
                })
            end)

            assert.is_not_nil(hook_data)
            assert.equal("s-1", hook_data.session_id)
            assert.equal("tc-1", hook_data.tool_call_id)
        end)
    end)

    describe("_on_request_permission attention gating", function()
        --- @type TestStub
        local bell_stub
        --- @type TestStub
        local schedule_stub
        local original_notifications
        local original_hooks

        before_each(function()
            original_notifications = Config.notifications
            original_hooks = Config.hooks
            Config.notifications = { bell = true }
            bell_stub = spy.stub(SessionManager, "_ring_bell")
            schedule_stub = spy.stub(vim, "schedule")
            schedule_stub:invokes(function(fn)
                fn()
            end)
        end)

        after_each(function()
            Config.notifications = original_notifications
            Config.hooks = original_hooks
            bell_stub:revert()
            schedule_stub:revert()
        end)

        --- @param prompted boolean value add_request should report
        local function make_session(prompted)
            local noop = function() end
            local hook_calls = {}
            Config.hooks = {
                on_permission_request = function(data)
                    table.insert(hook_calls, data)
                end,
            }
            local session = {
                session_id = "s-1",
                id = 1,
                destroyed = false,
                tail_lines = {
                    show_step = noop,
                    clear_step = noop,
                    show_prompts = noop,
                    reposition = noop,
                },
                message_writer = { tool_call_blocks = {} },
                -- chat not current => unfocused => bell would ring if notified
                widget = {
                    buf_nrs = { agent = -1 },
                },
                permission_manager = {
                    add_request = function()
                        return prompted
                    end,
                },
                _notify_attention = SessionManager._notify_attention,
                _on_request_permission = SessionManager._on_request_permission,
            } --[[@as agentic.SessionManager]]
            with_main_view(session)
            return session, hook_calls
        end

        local request = {
            toolCall = { toolCallId = "tc-1" },
            options = {},
        }

        it("stays silent when add_request auto-approves", function()
            local session, hook_calls = make_session(false)
            session:_on_request_permission(request, function() end)
            assert.spy(bell_stub).was.called(0)
            assert.equal(0, #hook_calls)
        end)

        it("rings bell and fires hook on an interactive prompt", function()
            local session, hook_calls = make_session(true)
            session:_on_request_permission(request, function() end)
            assert.spy(bell_stub).was.called(1)
            assert.equal(1, #hook_calls)
            assert.equal("tc-1", hook_calls[1].tool_call_id)
        end)
    end)

    describe("local command interception", function()
        --- @type agentic.SessionManager
        local session
        --- @type TestSpy
        local dispatch_spy
        --- @type TestSpy
        local new_session_spy
        --- @type TestSpy
        local delete_spy
        --- @type TestSpy
        local rename_spy
        --- @type TestSpy
        local rename_notice_spy

        before_each(function()
            local noop = function() end
            local empty = function()
                return true
            end

            dispatch_spy = spy.new(noop)
            delete_spy = spy.new(noop)
            rename_spy = spy.new(noop)
            rename_notice_spy = spy.new(noop)
            new_session_spy = spy.new(function(_self, opts)
                if opts and opts.on_created then
                    opts.on_created()
                end
            end)

            session = {
                session_id = "s-1",
                id = 1,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                agent = {
                    provider_config = { name = "Test" },
                    usage_limit = UsageLimit:new(function() end),
                },
                message_writer = {
                    write_user_prompt = noop,
                    write_error_action = noop,
                },
                _first_prompt = "existing",
                widget = {
                    buf_nrs = { input = 0 },
                    set_idle = noop,
                    set_chat_title = noop,
                    rename_buffers = noop,
                    input_dispatch = {
                        cancel_queue = noop,
                        next_queued_block = function()
                            return nil
                        end,
                        head_is_submitted = function()
                            return false
                        end,
                        queued_block_count = function()
                            return 0
                        end,
                    },
                },
                todo_list = { close_if_all_completed = noop },
                code_selection = { is_empty = empty },
                file_list = { is_empty = empty },
                diagnostics_list = { is_empty = empty },
                new_session = new_session_spy,
                _rename_session = rename_spy,
                _write_rename_notice = rename_notice_spy,
                _show_title = SessionManager._show_title,
                _own_title = SessionManager._own_title,
                _delete_session = delete_spy,
                _dispatch_turn = dispatch_spy,
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
                _in_flight = SessionManager._in_flight,
                _turn_open = SessionManager._turn_open,
                _run_local_command = SessionManager._run_local_command,
                _send_immediate_command = SessionManager._send_immediate_command,
                _drain_queue = SessionManager._drain_queue,
                _commands_pending = 0,
                _truncate_queue = SessionManager._truncate_queue,
                _handle_input_submit = SessionManager._handle_input_submit,
                _handle_input_submit_inner = SessionManager._handle_input_submit_inner,
                _send_user_prompt = SessionManager._send_user_prompt,
                config_options = { current_model_id = noop },
            } --[[@as agentic.SessionManager]]
            with_commands(session)
        end)

        --- Submit each text and return how many reached the provider untouched.
        --- @param texts string[]
        --- @return integer
        local function count_dispatched_as_prose(texts)
            for _, text in ipairs(texts) do
                session:_handle_input_submit(text)
            end
            assert.equal(0, new_session_spy.call_count)
            assert.equal(0, delete_spy.call_count)
            return dispatch_spy.call_count
        end

        it(
            "sends a word merely starting with a command name as prose",
            function()
                local texts = {
                    "/newsflash: build broken",
                    "/granted, it works",
                    "/clearance to land",
                    "/contextual clue",
                    "/renamed the file",
                    "/deleted the file",
                }
                assert.equal(#texts, count_dispatched_as_prose(texts))
            end
        )

        it("sends a command name followed by punctuation as prose", function()
            -- A word boundary is whitespace or end-of-string, not any non-word
            -- character: `/grant/etc` compiling as a path scope would silently
            -- widen edit permissions.
            local texts = {
                "/new: build broken",
                "/new/data/f.csv please read this",
                "/new-parser is failing",
                "/grant: what does this mean?",
                "/grant/etc",
            }
            assert.equal(#texts, count_dispatched_as_prose(texts))
        end)

        it("sends a command spanning two lines as prose", function()
            -- A title argument stops at the line the command is on, so the
            -- second line is never swallowed as part of it.
            assert.equal(1, count_dispatched_as_prose({ "/new\nStart on X" }))
        end)

        it("still intercepts /new, with or without trailing space", function()
            session:_handle_input_submit("/new")
            session:_handle_input_submit("/new ")
            assert.equal(2, new_session_spy.call_count)
            assert.is_nil(new_session_spy.calls[1][2].name)
            assert.is_nil(new_session_spy.calls[2][2].name)
            assert.equal(0, rename_notice_spy.call_count)
            assert.equal(0, dispatch_spy.call_count)
        end)

        it("names the fresh session after a /new or /clear argument", function()
            session:_handle_input_submit("/new fresh start")
            session:_handle_input_submit("/clear  my work  ")
            assert.equal(2, new_session_spy.call_count)
            assert.equal(0, dispatch_spy.call_count)
            assert.equal("fresh start", new_session_spy.calls[1][2].name)
            assert.equal("my work", new_session_spy.calls[2][2].name)
            assert.equal(0, rename_spy.call_count)
            assert.equal("fresh start", rename_notice_spy.calls[1][2])
            assert.equal("my work", rename_notice_spy.calls[2][2])
        end)

        it(
            "titles the chat after its first prompt, without naming the session",
            function()
                local title_spy = spy.new(function() end)
                session.widget.set_chat_title = title_spy
                session._first_prompt = nil

                session:_handle_input_submit("first line\nsecond line")
                session:_handle_input_submit("later")

                assert.equal("first line\nsecond line", session._first_prompt)
                assert.equal(1, title_spy.call_count)
                assert.equal("first line", title_spy.calls[1][2])
            end
        )

        it(
            "sends /grant to the agent: the permission extension runs it",
            function()
                session:_handle_input_submit("/grant root")
                assert.equal(1, dispatch_spy.call_count)
            end
        )

        describe("an immediate command", function()
            --- @type TestSpy
            local send_command
            --- @type agentic.ui.MessageWriter.Notice[]
            local notices

            before_each(function()
                send_command = spy.new(function() end)
                session.agent.send_command = send_command --[[@as function]]
                session._session_epoch = 0
                notices = {}
                session.message_writer.write_notice = function(_, notice)
                    table.insert(notices, notice)
                end
                session._available_commands = {
                    { name = "grant", description = "", immediate = true },
                    { name = "rename", description = "", immediate = true },
                    { name = "review", description = "" },
                }
            end)

            it("goes out mid-turn outside the turns, with a notice", function()
                session._foreground = "running"

                assert.is_true(session:_handle_input_submit("/grant root"))

                assert.equal(0, dispatch_spy.call_count)
                assert.equal("s-1", send_command.calls[1][2])
                assert.equal("/grant root", send_command.calls[1][3])
                assert.equal(0, #notices)

                send_command.calls[1][4](nil)

                assert.same({
                    glyph = Glyphs.COMMAND.grant,
                    title = "/grant root",
                    mid_turn = true,
                }, notices[1])
            end)

            it("writes a transport error as the notice's detail", function()
                session:_handle_input_submit("/grant root")

                send_command.calls[1][4]({ code = -1, message = "gone" })

                assert.equal("gone", notices[1].detail)
                assert.is_false(notices[1].mid_turn)
            end)

            it("writes no notice into a later conversation", function()
                session:_handle_input_submit("/grant root")
                session._session_epoch = session._session_epoch + 1

                send_command.calls[1][4](nil)

                assert.equal(0, #notices)
                assert.equal(0, session._commands_pending)
            end)

            it("writes no notice for a destroyed session", function()
                session:_handle_input_submit("/grant root")
                session.destroyed = true

                send_command.calls[1][4](nil)

                assert.equal(0, #notices)
            end)

            it("keeps a local command advertised as immediate local", function()
                session:_handle_input_submit("/rename a")

                assert.equal(1, rename_spy.call_count)
                assert.equal(0, send_command.call_count)
            end)

            it("sends a command that is not immediate as a turn", function()
                session:_handle_input_submit("/review x")

                assert.equal(1, dispatch_spy.call_count)
                assert.equal(0, send_command.call_count)
            end)
        end)

        -- Local commands need no provider round-trip, so the gate does not
        -- park them; without a session, nothing would ever clear the hold.
        it("runs local commands mid-turn and before the session", function()
            session._foreground = "running"
            assert.is_true(session:_handle_input_submit("/rename a"))

            session._foreground = "idle"
            session.session_id = nil
            assert.is_true(session:_handle_input_submit("/delete"))
            assert.is_true(session:_handle_input_submit("/new"))

            session.agent.usage_limit.resets_at = os.time() + 600
            assert.is_true(session:_handle_input_submit("/rename b"))

            assert.equal(1, new_session_spy.call_count)
            assert.equal(1, delete_spy.call_count)
            assert.equal(2, rename_spy.call_count)
            assert.equal(0, dispatch_spy.call_count)
        end)

        it("holds /new while a turn runs", function()
            local queue_spy = spy.new(function() end)
            session._queue_input = queue_spy --[[@as function]]
            session._foreground = "running"

            assert.is_false(session:_handle_input_submit("/new"))

            assert.equal(0, new_session_spy.call_count)
            assert.equal("/new", queue_spy.calls[1][2])
        end)

        --- Give `session` the real `_on_turn_state`, with its effects
        --- stubbed out, so a test drives the compaction's turn states.
        local function with_turn_states()
            local noop = function() end
            session._on_turn_state = SessionManager._on_turn_state
            session._sync_waiting = noop
            session._sync_modified = noop
            session._set_generating = noop
            session._end_turn = noop
            session._continue_move = noop
        end

        it("sends /compact as a compaction, not as a prompt", function()
            local compact_spy = spy.new(function() end)
            session.agent.compact = compact_spy --[[@as function]]
            with_turn_states()

            session:_handle_input_submit("/compact Focus on tests")

            assert.equal(0, dispatch_spy.call_count)
            assert.equal("s-1", compact_spy.calls[1][2])
            assert.equal("Focus on tests", compact_spy.calls[1][3])

            session:_on_turn_state({ state = "running", compaction = true })
            assert.equal("compacting", session:_busy_reason())
            session:_on_turn_state({ state = "idle", stop_reason = "end_turn" })
            assert.is_nil(session:_busy_reason())

            session:_handle_input_submit("/compact")
            assert.is_nil(compact_spy.calls[2][3])
        end)

        it("forgets a running compaction at a session transition", function()
            with_turn_states()
            session._untaken_changed = function() end
            session._reset_turn_state = SessionManager._reset_turn_state
            session:_on_turn_state({ state = "running", compaction = true })

            session:_reset_turn_state()

            assert.is_nil(session:_busy_reason())
        end)

        it("sends an unadvertised command without a warning", function()
            local warning_spy = spy.new(function() end)
            session.message_writer.write_error_action = warning_spy --[[@as function]]
            session._available_commands =
                { { name = "review", description = "Review" } }

            session:_handle_input_submit("/implement plan.md")

            assert.equal(1, dispatch_spy.call_count)
            assert.spy(warning_spy).was.called(0)
        end)
    end)

    describe("_submit_defer_reason", function()
        --- @return agentic.SessionManager
        local function ready_session()
            return {
                session_id = "s-1",
                agent = {
                    usage_limit = UsageLimit:new(function() end),
                },
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
                _in_flight = SessionManager._in_flight,
                _turn_open = SessionManager._turn_open,
            } --[[@as agentic.SessionManager]]
        end

        it("clears a prose submit on a ready idle session", function()
            assert.is_nil(ready_session():_submit_defer_reason("hello"))
        end)

        it("defers while a prompt callback is outstanding", function()
            local session = ready_session()
            session._foreground = "running"
            assert.equal("in_flight", session:_submit_defer_reason("hello"))
        end)

        it("defers while a load is in flight", function()
            local session = ready_session()
            session._loading = true
            assert.equal("loading", session:_submit_defer_reason("hello"))
        end)

        it("defers before the session is ready", function()
            local session = ready_session()
            session.session_id = nil
            assert.equal("not_ready", session:_submit_defer_reason("hello"))
        end)

        it("defers until the reported usage reset time", function()
            local session = ready_session()
            session.agent.usage_limit.resets_at = os.time() + 600
            assert.equal("usage_limited", session:_submit_defer_reason("hello"))
        end)

        -- A lost timer must not hold the gate for ever.
        it("clears once the reset time has passed with no timer", function()
            local session = ready_session()
            session.agent.usage_limit.resets_at = os.time() - 1
            assert.is_nil(session:_submit_defer_reason("hello"))
        end)

        -- A reset time at or before now would otherwise drain into the limit
        -- while the timer still waits its backoff.
        it("defers past resets_at until the timer fires", function()
            local session = ready_session()
            session.agent.usage_limit.resets_at = os.time() - 1
            session.agent.usage_limit.lifts_at = os.time() + 300
            assert.equal("usage_limited", session:_submit_defer_reason("hello"))
        end)

        -- An automatic drain must not spend a queued `/compact` on a limit.
        it("defers /compact as it defers a prompt", function()
            local session = ready_session()
            assert.is_nil(session:_submit_defer_reason("/compact"))
            session.agent.usage_limit.resets_at = os.time() + 600
            assert.equal(
                "usage_limited",
                session:_submit_defer_reason("/compact")
            )
            assert.is_nil(session:_submit_defer_reason("/context"))
            session._foreground = "running"
            assert.equal("in_flight", session:_submit_defer_reason("/compact"))
        end)

        it("names the session's own readiness ahead of the limit", function()
            local session = ready_session()
            session.agent.usage_limit.resets_at = os.time() + 600
            session.session_id = nil
            assert.equal("not_ready", session:_submit_defer_reason("hello"))
        end)
    end)

    describe("_advance_session_epoch", function()
        -- Releasing the counter belongs to the epoch, not to _cancel_session:
        -- a resume advances the epoch without cancelling, and the epoch guard
        -- then refuses the outgoing turn's decrement, so nothing else would
        -- ever bring it back down.
        it("releases the in-flight gate for the outgoing session", function()
            local session = {
                _session_epoch = 3,
                _foreground = "running",
                agent = {
                    usage_limit = UsageLimit:new(function() end),
                },
                session_id = "s-1",
                _advance_session_epoch = SessionManager._advance_session_epoch,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _set_generating = function() end,
                _sync_modified = function() end,
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
                _turn_open = SessionManager._turn_open,
            } --[[@as agentic.SessionManager]]
            with_turn_state(with_main_view(session))

            session:_advance_session_epoch()

            assert.equal(4, session._session_epoch)
            assert.equal("idle", session._foreground)
            assert.is_nil(session:_submit_defer_reason("hello"))
        end)

        -- The refused prompt callback is what would have cleared it.
        it("ends the outgoing turn's generating state", function()
            local running = spy.new(function() end)
            local session = {
                _session_epoch = 0,
                _foreground = "running",
                is_generating = true,
                widget = { set_running = running },
                _advance_session_epoch = SessionManager._advance_session_epoch,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _set_generating = SessionManager._set_generating,
                _sync_modified = function() end,
            } --[[@as agentic.SessionManager]]
            with_turn_state(with_main_view(session))

            session:_advance_session_epoch()

            assert.is_false(session.is_generating)
            assert.is_false(running.calls[1][2])
        end)

        -- The refused load callback is what would have ended it, and the
        -- constructor's on-ready starts no session while it is set.
        it("ends the outgoing load", function()
            local session = {
                _session_epoch = 0,
                _loading = true,
                widget = { set_running = function() end },
                _advance_session_epoch = SessionManager._advance_session_epoch,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _set_generating = SessionManager._set_generating,
                _sync_modified = function() end,
            } --[[@as agentic.SessionManager]]
            with_turn_state(with_main_view(session))

            session:_advance_session_epoch()

            assert.is_false(session._loading)
        end)

        -- The outgoing session's report turn no longer starts to clear it.
        it("forgets a due report", function()
            local session = {
                _session_epoch = 0,
                _report_due = true,
                widget = { set_running = function() end },
                message_writer = {
                    any_following = function()
                        return true
                    end,
                },
                _advance_session_epoch = SessionManager._advance_session_epoch,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _set_generating = SessionManager._set_generating,
                _sync_modified = function() end,
            } --[[@as agentic.SessionManager]]
            with_turn_state(with_main_view(session))

            session:_advance_session_epoch()

            assert.is_false(session._report_due)
        end)

        -- The refused callback is what would have cleared it.
        it("ends the outgoing step", function()
            local session = {
                _session_epoch = 0,
                widget = { set_running = function() end },
                tail_lines = {
                    clear_step = spy.new(function() end),
                    show_prompts = function() end,
                },
                _advance_session_epoch = SessionManager._advance_session_epoch,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _set_generating = SessionManager._set_generating,
                _sync_modified = function() end,
            } --[[@as agentic.SessionManager]]
            with_turn_state(with_main_view(session))

            session:_advance_session_epoch()

            assert.spy(session.tail_lines.clear_step).was.called(1)
        end)
    end)

    describe("_refresh", function()
        --- @param loading boolean
        --- @return agentic.SessionManager
        local function make_session(loading)
            local noop = function() end
            local session = with_turn_state(with_main_view({
                is_generating = false,
                _loading = loading,
                widget = {},
                message_writer = { reset_turn_state = noop },
                tail_lines = { clear_step = spy.new(noop), show_prompts = noop },
                _refresh = SessionManager._refresh,
                _in_flight = SessionManager._in_flight,
                _untaken_changed = SessionManager._untaken_changed,
                _reset_turn_state = SessionManager._reset_turn_state,
                _sync_modified = noop,
            } --[[@as agentic.SessionManager]]))
            return session
        end

        it("shows waiting once a running turn is reset", function()
            local SessionRegistry = require("agentic.session_registry")
            local session = make_session(false)
            session.id = 70
            session._foreground = "running"
            session.widget.set_waiting = spy.new(function() end)
            SessionRegistry.by_id[71] = {
                id = 71,
                parent_id = 70,
                _report_due = false,
                _in_flight = function()
                    return true
                end,
            } --[[@as agentic.SessionManager]]
            MiniTest.finally(function()
                SessionRegistry.by_id[71] = nil
            end)

            session:_refresh()

            assert
                .spy(session.widget.set_waiting).was
                .called_with(session.widget, true)
        end)

        it("forgets a due report", function()
            local session = make_session(false)
            session._report_due = true

            session:_refresh()

            assert.is_false(session._report_due)
        end)

        it("leaves a load to its callback", function()
            local session = make_session(true)

            session:_refresh()

            assert.is_true(session._loading)
        end)

        it("clears the step a lost callback left shown", function()
            local session = make_session(false)

            session:_refresh()

            assert.spy(session.tail_lines.clear_step).was.called(1)
        end)

        -- Each goes on top of the input, so the oldest must go last.
        it("returns the prompts not taken in, newest first", function()
            local session = make_session(nil)
            local returned = {}
            local function prompt(text)
                return {
                    input_text = text,
                    payload = { text = text },
                    on_returned = function()
                        table.insert(returned, text)
                    end,
                }
            end
            session._untaken = { prompt("older"), prompt("newer") }
            session._foreground = "running"

            session:_refresh()

            assert.same({ "newer", "older" }, returned)
            assert.same({}, session._untaken)
            assert.equal("idle", session._foreground)
        end)
    end)

    describe("views", function()
        --- A session holding a stub view `tool:bash` that records what it
        --- is given.
        --- @return agentic.SessionManager session
        --- @return table[] log
        local function viewing()
            local log = {}
            --- @type agentic.SessionManager
            local session = {
                session_id = "s1",
                _views = {
                    ["tool:bash"] = {
                        apply = function(_, deltas)
                            table.insert(log, { "apply", deltas })
                        end,
                    },
                },
                agent = {
                    send_view = function(_, session_id, action, id)
                        table.insert(log, { action, session_id, id })
                    end,
                },
                _on_view = SessionManager._on_view,
                _on_session_ready = SessionManager._on_session_ready,
                _send_view = SessionManager._send_view,
            }
            return session, log
        end

        it("applies a push to its view", function()
            local session, log = viewing()
            session:_on_view("tool:bash", { { type = "reset" } })
            session:_on_view("failed", { { type = "reset" } })
            assert.same({ { "apply", { { type = "reset" } } } }, log)
        end)

        it("keeps a view through pi's close", function()
            local session, log = viewing()
            session:_on_view("tool:bash", nil)
            assert.same({}, log)
            assert.is_not_nil(session._views["tool:bash"])
        end)

        it("opens its views again when a pi session is ready", function()
            local session, log = viewing()
            session:_on_session_ready()
            assert.same({ { "open", "s1", "tool:bash" } }, log)
        end)
    end)

    describe("tool call handlers", function()
        local MessageWriter = require("agentic.ui.message_writer")
        local PermissionManager = require("agentic.ui.permission_manager")

        --- @type integer
        local bufnr
        --- @type agentic.SessionManager
        local session
        --- @type tests.helpers.Deferred
        local deferred

        before_each(function()
            deferred = Deferred.capture()
            bufnr = vim.api.nvim_create_buf(false, true)
            local writer = MessageWriter:new(bufnr)
            local pm = PermissionManager:new(writer, nil)
            local noop = function() end
            session = {
                message_writer = writer,
                permission_manager = pm,
                tail_lines = { reposition = noop },
                _held_tool_call_updates = {},
                _sync_output_tail = SessionManager._sync_output_tail,
                _record_file_op = noop,
                _on_tool_call = SessionManager._on_tool_call,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                _turn_open = SessionManager._turn_open,
                _on_tool_call_update = SessionManager._on_tool_call_update,
                _on_permission_decided = SessionManager._on_permission_decided,
            } --[[@as agentic.SessionManager]]
            session._apply_tool_call_fields =
                SessionManager._apply_tool_call_fields
            with_main_view(session)
        end)

        after_each(function()
            deferred.revert()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        --- @param id string
        local function tool_call(id)
            session:_on_tool_call({
                tool_call_id = id,
                kind = "execute",
                argument = "grep x f",
                status = "pending",
            })
        end

        it("takes a call that reports no status as pending", function()
            session:_on_tool_call({
                tool_call_id = "tc-1",
                kind = "execute",
                argument = "ls",
            } --[[@as agentic.ui.MessageWriter.ToolCallBlock]])
            assert.equal(
                "pending",
                session.message_writer.tool_call_blocks["tc-1"].status
            )
        end)

        it("adds the fields an update gives to the block", function()
            tool_call("tc-1")
            session:_on_tool_call_update({
                tool_call_id = "tc-1",
                status = "failed",
                search_pattern = "x",
                failure_reason = { "denied" },
            })

            local record = session.message_writer.tool_call_blocks["tc-1"]
            assert.equal("x", record.search_pattern)
            assert.same({ "denied" }, record.failure_reason)
        end)

        it("keeps block fields an update leaves out", function()
            tool_call("tc-1")
            session:_on_tool_call_update({
                tool_call_id = "tc-1",
                status = "completed",
            })

            local record = session.message_writer.tool_call_blocks["tc-1"]
            assert.equal("grep x f", record.argument)
            assert.equal("execute", record.kind)
            assert.equal("completed", record.status)
        end)

        describe("_apply_tool_call_fields", function()
            --- @type agentic.ui.MessageWriter.ToolCallBase
            local UPDATE = {
                tool_call_id = "tc-msg",
                argument = "peer: Tell peer",
                body = { "hi" },
            }

            local function send_message()
                session:_on_tool_call({
                    tool_call_id = "tc-msg",
                    kind = "other",
                    argument = "",
                    status = "completed",
                })
            end

            it("adds to a call already in the chat", function()
                send_message()
                session:_apply_tool_call_fields(UPDATE)

                local tracker =
                    session.message_writer.tool_call_blocks["tc-msg"]
                assert.equal("peer: Tell peer", tracker.argument)
                assert.same({ "hi" }, tracker.body)
                assert.equal("completed", tracker.status)
            end)

            it("holds an update until its call is in the chat", function()
                session:_apply_tool_call_fields(UPDATE)
                assert.is_nil(session.message_writer.tool_call_blocks["tc-msg"])

                send_message()

                local tracker =
                    session.message_writer.tool_call_blocks["tc-msg"]
                assert.equal("peer: Tell peer", tracker.argument)
                assert.same({ "hi" }, tracker.body)
                assert.same({}, session._held_tool_call_updates)
            end)

            it("drops held updates at the turn's end", function()
                session:_apply_tool_call_fields(UPDATE)
                session._finalize_turn = SessionManager._finalize_turn
                session:_finalize_turn(nil)

                assert.same({}, session._held_tool_call_updates)
            end)
        end)

        describe("rejected and ended calls", function()
            local CanonicalToolCall = require("agentic.canonical_tool_call")
            --- @type TestStub[]
            local float_stubs

            before_each(function()
                local noop = function() end
                local pm = session.permission_manager
                float_stubs = {
                    spy.stub(pm.permission_float, "open"),
                    spy.stub(pm.permission_float, "close"),
                }
                session.session_id = "s-1"
                session.destroyed = false
                session.agent = {
                    stop_generation = spy.new(noop),
                } --[[@as agentic.AgentClient]]
                session._set_generating = noop
                session.stop_generation = SessionManager.stop_generation
                session._end_open_tool_calls =
                    SessionManager._end_open_tool_calls
            end)

            after_each(function()
                for _, stub in ipairs(float_stubs) do
                    stub:revert()
                end
            end)

            --- Report an edit and open a prompt for it.
            --- @param id string
            local function prompt(id)
                session:_on_tool_call({
                    tool_call_id = id,
                    kind = "edit",
                    argument = "/etc/agentic-test.lua",
                    status = "pending",
                })
                session.permission_manager:add_request({
                    sessionId = "s-1",
                    toolCall = {
                        toolCallId = id,
                        kind = "edit",
                        rawInput = { file_path = "/etc/agentic-test.lua" },
                    },
                    options = {
                        {
                            optionId = "allow-once",
                            name = "Allow",
                            kind = "allow_once",
                        },
                        {
                            optionId = "reject-once",
                            name = "Reject",
                            kind = "reject_once",
                        },
                    },
                }, function() end)
                deferred.drain()
            end

            --- @param id string
            --- @return string|nil
            local function word(id)
                local tracker = session.message_writer.tool_call_blocks[id]
                return CanonicalToolCall.status_word(tracker)
            end

            --- @param id string
            local function fail(id)
                session:_on_tool_call_update({
                    tool_call_id = id,
                    status = "failed",
                    failure_reason = { "stopped" },
                })
            end

            --- What pi reports for a call the permission extension rejected:
            --- the decision record, then the end with the reason's first line.
            --- @param id string
            --- @param code string
            --- @param text string
            local function rejected(id, code, text)
                session:_on_permission_decided({
                    tool_call_id = id,
                    allow = false,
                    causes = { { code = code, text = text } },
                })
                session:_on_tool_call_update({
                    tool_call_id = id,
                    status = "failed",
                    rejection = text,
                })
            end

            it("draws a prompt reject as rejected", function()
                prompt("tc-1")
                session.permission_manager:_complete_request("reject-once")
                rejected("tc-1", "prompt-reject", "the user rejected it")

                assert.equal("rejected", word("tc-1"))
                local text = table.concat(
                    vim.api.nvim_buf_get_lines(bufnr, 0, -1, false),
                    "\n"
                )
                assert.is_not_nil(
                    text:find(" rejected · prompt-reject", 1, true)
                )
                assert.is_not_nil(text:find("the user rejected it", 1, true))
            end)

            for _, ending in ipairs({ "ends both failed", "leaves both open" }) do
                it(
                    "draws a cancel's prompt rejected and its running call interrupted when the provider "
                        .. ending,
                    function()
                        tool_call("tc-run")
                        session:_on_tool_call_update({
                            tool_call_id = "tc-run",
                            status = "in_progress",
                        })
                        prompt("tc-prompt")

                        session:stop_generation()
                        rejected(
                            "tc-prompt",
                            "prompt-cancel",
                            "the prompt closed with no answer"
                        )
                        if ending == "ends both failed" then
                            fail("tc-run")
                        else
                            session:_end_open_tool_calls("interrupted")
                        end

                        assert.equal("interrupted", word("tc-run"))
                        assert.equal("rejected", word("tc-prompt"))
                    end
                )
            end

            it("keeps a failure before the stop failed", function()
                tool_call("tc-1")
                fail("tc-1")
                session:stop_generation()
                assert.equal("failed", word("tc-1"))
            end)

            it("reads a failure after an idle stop as failed", function()
                session:stop_generation()
                tool_call("tc-1")
                fail("tc-1")
                assert.equal("failed", word("tc-1"))
            end)

            it("keeps a stopped call interrupted at another end", function()
                tool_call("tc-1")
                session:stop_generation()
                session:_end_open_tool_calls("max_tokens")
                fail("tc-1")
                assert.equal("interrupted", word("tc-1"))
            end)

            it("keeps the first rejection line", function()
                tool_call("tc-1")
                session:_on_tool_call_update({
                    tool_call_id = "tc-1",
                    status = "failed",
                    rejection = "Rejected by the auto-mode classifier: [X]",
                })
                session:_on_tool_call_update({
                    tool_call_id = "tc-1",
                    status = "failed",
                    rejection = "Rejected by the auto-mode classifier",
                })

                local expected = "Rejected by the auto-mode classifier: [X]"
                assert.equal(
                    expected,
                    session.message_writer.tool_call_blocks["tc-1"].rejection
                )
            end)

            it("draws a prompt withdrawn without a stop as rejected", function()
                prompt("tc-1")
                -- What a provider switch does to open prompts.
                session.permission_manager:cancel_requests()
                rejected(
                    "tc-1",
                    "prompt-cancel",
                    "the prompt closed with no answer"
                )

                assert.equal("rejected", word("tc-1"))
                assert.same({
                    {
                        code = "prompt-cancel",
                        text = "the prompt closed with no answer",
                    },
                }, session.message_writer.tool_call_blocks["tc-1"].causes)
            end)

            it("queues the closed folds of a written rejected block", function()
                session.message_writer:write_tool_call_block({
                    tool_call_id = "tc-1",
                    kind = "execute",
                    argument = "rm -rf build",
                    status = "failed",
                    causes = { { code = "prompt-reject" } },
                    rejection = "the user rejected it",
                    failure_reason = { "No.", "Stop." },
                })

                local states = vim.tbl_map(function(op)
                    return op.open
                end, session.message_writer._pending_fold_ops)
                assert.same({ false, false }, states)
            end)
        end)

        describe("read range", function()
            before_each(function()
                session:_on_tool_call({
                    tool_call_id = "tc-read",
                    kind = "read",
                    argument = "Read /tmp/f.lua",
                    status = "pending",
                })
            end)

            it("splits the range off an update's argument", function()
                session:_on_tool_call_update({
                    tool_call_id = "tc-read",
                    status = "in_progress",
                    argument = "/tmp/f.lua (10 - 19)",
                })

                local tracker =
                    session.message_writer.tool_call_blocks["tc-read"]
                assert.equal("/tmp/f.lua", tracker.argument)
                assert.same({ offset = 10, limit = 10 }, tracker.read_range)
            end)

            it("takes a newer update's range over the tracker's", function()
                session:_on_tool_call_update({
                    tool_call_id = "tc-read",
                    status = "in_progress",
                    argument = "/tmp/f.lua (10 - 19)",
                })
                session:_on_tool_call_update({
                    tool_call_id = "tc-read",
                    status = "in_progress",
                    argument = "/tmp/f.lua (30 - 39)",
                })

                assert.same(
                    { offset = 30, limit = 10 },
                    session.message_writer.tool_call_blocks["tc-read"].read_range
                )
            end)
        end)

        it("renders a later fenced execute body single-fenced", function()
            tool_call("tc-1")
            session:_on_tool_call_update({
                tool_call_id = "tc-1",
                status = "in_progress",
                body = { "first" },
            })
            session:_on_tool_call_update({
                tool_call_id = "tc-1",
                status = "completed",
                body = { "```console", "second", "```" },
            })

            assert.same(
                { "first", "", "---", "", "second" },
                session.message_writer.tool_call_blocks["tc-1"].body
            )
            local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            local i_second = vim.fn.index(lines, "second")
            assert.equal("```", lines[i_second + 2])
        end)

        --- @return string footer The last line of the chat that holds a status
        local function footer()
            local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            for i = #lines, 1, -1 do
                if lines[i]:find("pending") then
                    return lines[i]
                end
            end
            return ""
        end

        --- The decision record of an allowed call with one cause.
        --- @param id string
        --- @param code string
        local function decided(id, code)
            session:_on_permission_decided({
                tool_call_id = id,
                allow = true,
                causes = { { code = code } },
                shell = { read_only = true, leaves = {}, effects = {} },
            })
        end

        it("shows a decision that comes before the block", function()
            decided("tc-1", "read-only")
            tool_call("tc-1")

            assert.truthy(footer():find("pending · read-only", 1, true))
            assert.same(
                { { code = "read-only" } },
                session.message_writer.tool_call_blocks["tc-1"].causes
            )
            assert.same(
                { read_only = true, leaves = {}, effects = {} },
                session.message_writer.tool_call_blocks["tc-1"].shell_facts
            )
        end)

        it("updates the footer and block for a later decision", function()
            tool_call("tc-1")
            assert.is_nil(footer():find("·", 1, true))

            decided("tc-1", "grant")

            assert.truthy(footer():find("pending · grant", 1, true))
            local tracker = session.message_writer.tool_call_blocks["tc-1"]
            assert.same({ { code = "grant" } }, tracker.causes)
            assert.same(
                { read_only = true, leaves = {}, effects = {} },
                tracker.shell_facts
            )
        end)

        it("ignores a decision that lands after the session ends", function()
            tool_call("tc-1")
            session.destroyed = true
            decided("tc-1", "grant")

            assert.is_nil(footer():find("·", 1, true))
            assert.is_nil(
                session.message_writer.tool_call_blocks["tc-1"].causes
            )
        end)

        describe("run clocks", function()
            local RunClocks = require("agentic.ui.run_clocks")
            --- @type agentic.ui.RunClocks
            local clocks
            --- The prompt's callback, once `request_permission` prompted.
            --- @type fun(option_id: string|nil)
            local answer

            local request = {
                sessionId = "s-1",
                toolCall = { toolCallId = "tc-1" },
                options = {
                    { optionId = "yes", kind = "allow_once", name = "Yes" },
                    { optionId = "no", kind = "reject_once", name = "No" },
                },
            } --[[@as agentic.RequestPermission]]

            before_each(function()
                clocks = RunClocks:new(5000, function() end)
                session._run_clocks = clocks
                session.message_writer.run_clocks = clocks
                session._on_request_permission =
                    SessionManager._on_request_permission
                answer = function(_)
                    error("not prompted")
                end
            end)

            after_each(function()
                clocks:destroy()
            end)

            --- Send `request`, prompting the user, or answering it at once
            --- with `option_id` like an auto-approval.
            --- @param option_id string|nil Answer at once; nil prompts
            local function request_permission(option_id)
                session.permission_manager.add_request = function(_, _, cb)
                    if option_id then
                        cb(option_id)
                        return false
                    end
                    answer = cb
                    return true
                end
                session:_on_request_permission(request, function() end)
            end

            it("runs a live call's clock", function()
                tool_call("tc-1")
                assert.is_not_nil(clocks:elapsed("tc-1"))
            end)

            it("waits on a prompt and runs from an allow", function()
                tool_call("tc-1")
                request_permission(nil)
                assert.is_nil(clocks:elapsed("tc-1"))
                answer("yes")
                assert.is_not_nil(clocks:elapsed("tc-1"))
            end)

            it("restarts at an auto-approval", function()
                tool_call("tc-1")
                local restart = spy.on(clocks, "restart")
                request_permission("yes")
                restart:revert()
                assert.spy(restart).was.called_with(clocks, "tc-1")
            end)

            for name, option_id in pairs({ reject = "no", cancel = false }) do
                it("keeps waiting after a " .. name, function()
                    tool_call("tc-1")
                    request_permission(nil)
                    answer(option_id or nil)
                    assert.is_nil(clocks:elapsed("tc-1"))
                end)
            end

            it(
                "keeps waiting when the request comes before its call",
                function()
                    request_permission(nil)
                    tool_call("tc-1")
                    assert.is_nil(clocks:elapsed("tc-1"))
                end
            )
        end)
    end)

    describe("submit gating", function()
        --- @param close_gate fun(sm: agentic.SessionManager)|nil Puts the
        ---        session into the state under test
        --- @return agentic.SessionManager, table
        local function gated(close_gate)
            local sink = { inner = 0, stopped = 0, actions = {}, queued = {} }
            local session = {
                session_id = "s-1",
                agent = {
                    usage_limit = UsageLimit:new(function() end),
                },
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                message_writer = {
                    write_error_action = function(_self, text)
                        table.insert(sink.actions, text)
                    end,
                },
                stop_generation = function()
                    sink.stopped = sink.stopped + 1
                end,
                _handle_input_submit_inner = function()
                    sink.inner = sink.inner + 1
                end,
                _queue_input = function(_self, text)
                    table.insert(sink.queued, text)
                end,
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
                _in_flight = SessionManager._in_flight,
                _turn_open = SessionManager._turn_open,
                _handle_input_submit = SessionManager._handle_input_submit,
            }
            --- @type agentic.SessionManager
            local typed = session
            if close_gate then
                close_gate(typed)
            end
            return typed, sink
        end

        -- The provider takes a mid-turn prompt as a turn of its own and runs it
        -- after the current one, so an ordinary submit goes out — and must
        -- not cancel what is running to do it.
        it("sends past a running turn, leaving it alone", function()
            local session, sink = gated(function(sm)
                sm._foreground = "running"
            end)

            assert.is_true(session:_handle_input_submit("hi"))

            assert.equal(0, sink.stopped)
            assert.equal(1, sink.inner)
        end)

        -- The provider, not the plugin's view of the limit, decides.
        it("sends past a usage limit", function()
            local session, sink = gated(function(sm)
                sm.agent.usage_limit.resets_at = os.time() + 600
            end)

            assert.is_true(session:_handle_input_submit("hi"))
            assert.equal(1, sink.inner)
        end)

        it("defers when there is no session to send to", function()
            local gates = {
                not_ready = function(sm)
                    sm.session_id = nil
                end,
                loading = function(sm)
                    sm._loading = true
                end,
            }
            for _, close_gate in pairs(gates) do
                local session, sink = gated(close_gate)

                assert.is_false(session:_handle_input_submit("hi"))

                assert.equal(0, sink.inner)
            end
        end)

        it("dispatches a local command under a closed gate", function()
            local session, sink = gated(function(sm)
                sm.session_id = nil
            end)

            assert.is_true(session:_handle_input_submit("/context"))

            assert.equal(1, sink.inner)
        end)

        -- pi's compaction aborts a running turn, so `/compact` waits for it.
        it(
            "holds /compact behind a running turn and without a session",
            function()
                local gates = {
                    in_flight = function(sm)
                        sm._foreground = "running"
                    end,
                    not_ready = function(sm)
                        sm.session_id = nil
                    end,
                }
                for _, close_gate in pairs(gates) do
                    local session, sink = gated(close_gate)

                    assert.is_false(session:_handle_input_submit("/compact"))

                    assert.equal(0, sink.inner)
                    assert.same({ "/compact" }, sink.queued)
                end
            end
        )

        it(
            "runs /compact on an idle session, also under a usage limit",
            function()
                local session, sink = gated(function(sm)
                    sm.agent.usage_limit.resets_at = os.time() + 600
                end)

                assert.is_true(session:_handle_input_submit("/compact"))
                assert.equal(1, sink.inner)
            end
        )

        -- pi rejects a prompt sent during a manual compaction.
        it("holds a prompt while a compaction runs", function()
            local session, sink = gated(function(sm)
                local noop = function() end
                sm._sync_waiting = noop
                sm._sync_modified = noop
                sm._set_generating = noop
                sm._continue_move = noop
                SessionManager._on_turn_state(
                    sm,
                    { state = "running", compaction = true }
                )
            end)

            assert.is_false(session:_handle_input_submit("hi"))
            assert.is_false(session:_handle_input_submit("/compact"))
            assert.is_true(session:_handle_input_submit("/context"))

            assert.same({ "hi", "/compact" }, sink.queued)
            assert.equal(1, sink.inner)
        end)

        it("queues a held bufferless prompt in the input, silently", function()
            local session, sink = gated(function(sm)
                sm.session_id = nil
            end)

            session:_handle_input_submit("first")
            session:_handle_input_submit("second")

            assert.same({ "first", "second" }, sink.queued)
            assert.equal(0, #sink.actions)
        end)

        it("leaves a held buffer submit for its caller to tag", function()
            local session, sink = gated(function(sm)
                sm.session_id = nil
            end)

            session:_handle_input_submit("hi", { from_buffer = true })

            assert.equal(0, #sink.actions)
            assert.same({}, sink.queued)
        end)
    end)

    describe("block sequencing", function()
        local dispatch_spy
        local new_session_spy
        local compact_spy
        local delete_spy
        local context_spy
        local rename_spy
        local errors
        local session
        --- Block texts still tagged in the input buffer, in dispatch order.
        local queued
        --- @type tests.helpers.Deferred
        local deferred

        --- @param head string The block that dispatches now
        --- @param texts string[] What the queue holds after it
        local function submit(head, texts)
            queued = texts
            session:_handle_input_submit_inner(head, "steer")
            -- A local command's continuation is scheduled, so the sequence
            -- advances a tick after the command answers.
            deferred.drain()
        end

        before_each(function()
            local noop = function() end

            deferred = Deferred.capture()
            local empty = function()
                return true
            end

            errors = {}
            dispatch_spy = spy.new(noop)
            context_spy = spy.new(noop)
            compact_spy = spy.new(noop)
            delete_spy = spy.new(noop)
            rename_spy = spy.new(noop)
            new_session_spy = spy.new(function(this)
                -- What _cancel_session leaves behind: no session to send into,
                -- so the gate holds the next block until one is created.
                this.session_id = nil
            end)

            session = {
                session_id = "s-1",
                id = 1,
                _foreground = "idle",
                _untaken = {},
                _taken = {},
                agent = {
                    provider_config = { name = "Test" },
                    usage_limit = UsageLimit:new(function() end),
                },
                message_writer = {
                    write_user_prompt = noop,
                    write_error_action = function(_self, text)
                        table.insert(errors, text)
                    end,
                },
                _first_prompt = "existing",
                widget = {
                    buf_nrs = { input = 0 },
                    set_idle = noop,
                    set_chat_title = noop,
                    input_dispatch = {
                        next_queued_block = function()
                            local text = queued[1]
                            return text and { text = text, sr = 0, er = 0 }
                        end,
                        consume_queued_block = function()
                            local text = table.remove(queued, 1)
                            return text and { text = text, sr = 0, er = 0 }
                        end,
                        head_is_submitted = function()
                            return false
                        end,
                        queued_block_count = function()
                            return #queued
                        end,
                        cancel_queue = function()
                            for i = #queued, 1, -1 do
                                table.remove(queued, i)
                            end
                        end,
                    },
                },
                todo_list = { close_if_all_completed = noop },
                code_selection = { is_empty = empty },
                file_list = { is_empty = empty },
                diagnostics_list = { is_empty = empty },
                new_session = new_session_spy,
                _display_context_usage = context_spy,
                _command_compact = compact_spy,
                _delete_session = delete_spy,
                _rename_session = rename_spy,
                _dispatch_turn = dispatch_spy,
                _submit_defer_reason = SessionManager._submit_defer_reason,
                _submit_hold = SessionManager._submit_hold,
                _busy_reason = SessionManager._busy_reason,
                _in_flight = SessionManager._in_flight,
                _turn_open = SessionManager._turn_open,
                _run_local_command = SessionManager._run_local_command,
                _send_immediate_command = SessionManager._send_immediate_command,
                _drain_queue = SessionManager._drain_queue,
                _commands_pending = 0,
                _truncate_queue = SessionManager._truncate_queue,
                _confirm_queued_command = SessionManager._confirm_queued_command,
                _handle_input_submit = SessionManager._handle_input_submit,
                _handle_input_submit_inner = SessionManager._handle_input_submit_inner,
                _send_user_prompt = SessionManager._send_user_prompt,
                config_options = { current_model_id = noop },
            } --[[@as agentic.SessionManager]]
            with_commands(session)
        end)

        after_each(function()
            deferred.revert()
        end)

        it("steers a submit and follows up with a drained block", function()
            session:_handle_input_submit("do X")
            queued = { "then do Y" }
            session:_drain_queue()

            assert.equal("steer", dispatch_spy.calls[1][3].delivery)
            assert.equal("followUp", dispatch_spy.calls[2][3].delivery)
        end)

        -- A synchronously-answered command reaches no Stop, so the sequence
        -- would stall there if the drain waited for a turn to end.
        it("dispatches the next block after a synchronous command", function()
            submit("/context", { "then do X" })

            assert.equal(1, context_spy.call_count)
            assert.spy(dispatch_spy).was.called(1)
            assert.equal(0, #queued)
        end)

        -- The submit that dispatched the command has not deleted its own lines
        -- yet, and consuming the next block edits the rows it is about to
        -- delete by number. So the continuation waits for the next tick.
        it("does not drain inside the command's own dispatch", function()
            queued = { "then do X" }

            session:_handle_input_submit_inner("/context", "steer")

            assert.equal(1, #queued)
            assert.spy(dispatch_spy).was.called(0)

            deferred.drain()

            assert.equal(0, #queued)
            assert.spy(dispatch_spy).was.called(1)
        end)

        -- A command's argument stops at its own line, so the block queued
        -- behind it can never end up inside the argument.
        it("keeps a command's argument on its own line", function()
            submit("/rename a b", { "then do X" })

            assert.equal("a b", rename_spy.calls[1][2])
            assert.spy(dispatch_spy).was.called(1)
            assert.equal(0, #queued)
        end)

        -- The confirm belongs to the drain path only: as a submit's own first
        -- block the user typed /new *as* the message.
        it("does not confirm /new as a submit's first block", function()
            local confirm = spy.stub(vim.fn, "confirm")

            submit("/new", { "Start on X" })

            assert.equal(0, confirm.call_count)
            assert.equal(1, new_session_spy.call_count)
            confirm:revert()
        end)

        it(
            "does not confirm a held /new that was a submit's first block",
            function()
                local confirm = spy.stub(vim.fn, "confirm")
                session.widget.input_dispatch.head_is_submitted = function()
                    return true
                end

                assert.is_true(session:_confirm_queued_command("/new"))
                assert.equal(0, confirm.call_count)
                confirm:revert()
            end
        )

        it("holds the next block until /new has a session again", function()
            submit("/new", { "Start on X" })

            assert.equal(1, new_session_spy.call_count)
            assert.spy(dispatch_spy).was.called(0)
            assert.equal(1, #queued)

            -- The session-created edge, where the gate clears.
            session.session_id = "s-2"
            session:_drain_queue()

            assert.spy(dispatch_spy).was.called(1)
            assert.equal(0, #queued)
        end)

        it("drains an immediate command mid-turn, then waits for it", function()
            local send_command = spy.new(function() end)
            session.agent.send_command = send_command --[[@as function]]
            session.message_writer.write_notice = function() end
            session._available_commands =
                { { name = "grant", description = "", immediate = true } }
            session._foreground = "running"
            queued = { "/grant root", "then do X" }

            session:_drain_queue()

            assert.equal("/grant root", send_command.calls[1][3])
            assert.equal(1, #queued)

            -- The turn ends while the command's picker is open.
            session._foreground = "idle"
            deferred.drain()
            session:_drain_queue()
            assert.spy(dispatch_spy).was.called(0)

            send_command.calls[1][4](nil)
            deferred.drain()

            assert.spy(dispatch_spy).was.called(1)
            assert.equal(0, #queued)
        end)

        -- The compaction's turn holds the next block; its end drains it.
        it("holds the next block while a compaction runs", function()
            compact_spy = spy.new(function(this)
                this._foreground = "running"
                this._compacting = true
            end)
            session._command_compact = compact_spy

            submit("/compact", { "Also do X" })

            assert.equal(1, compact_spy.call_count)
            assert.spy(dispatch_spy).was.called(0)
            assert.equal(1, #queued)
        end)

        describe("/delete", function()
            local Trash = require("agentic.utils.trash")
            local original_trash_dir = Trash.DIR
            local confirm_stub, notify_stub
            --- A temp directory holding the session file and the trash.
            --- @type string
            local root
            --- pi's session file of `s-1`.
            --- @type string
            local saved_path
            --- The `close_session` callback, held until the test answers it.
            --- @type fun()|nil
            local closed_cb

            before_each(function()
                session._delete_session = SessionManager._delete_session
                session._reset_conversation = function(this)
                    this.session_id = nil
                end
                session._advance_session_epoch = function() end
                confirm_stub = spy.stub(vim.fn, "confirm")
                root = vim.fn.tempname()
                vim.fn.mkdir(root, "p")
                Trash.DIR = root .. "/trash"
                saved_path = root .. "/s-1.jsonl"
                vim.fn.writefile({ "{}" }, saved_path)
                closed_cb = nil
                session.agent.session_file = function(_self, id)
                    return id == "s-1" and saved_path or nil
                end
                session.agent.close_session = spy.new(function(_self, _id, cb)
                    closed_cb = cb
                end)
                notify_stub = spy.stub(Logger, "notify")
            end)

            after_each(function()
                confirm_stub:revert()
                notify_stub:revert()
                Trash.DIR = original_trash_dir
                vim.fs.rm(root, { recursive = true, force = true })
            end)

            it("truncates the sequence", function()
                submit("/delete", { "foo", "bar" })

                assert.is_nil(session.session_id)
                assert.spy(dispatch_spy).was.called(0)
                assert.equal(0, #queued)
                assert.is_true(errors[1]:match("^/delete: 2 queued") ~= nil)
            end)

            it("trashes the session file once pi has closed it", function()
                submit("/delete", {})

                assert.equal("s-1", session.agent.close_session.calls[1][2])
                assert.is_not_nil(vim.uv.fs_stat(saved_path))
                --- @cast closed_cb fun()
                closed_cb()
                assert.is_nil(vim.uv.fs_stat(saved_path))
                assert.equal(saved_path, Trash.list()[1].original)
                assert.equal(vim.log.levels.INFO, notify_stub.calls[1][2])
                assert.spy(confirm_stub).was.called(0)
            end)

            it("reports a file that cannot be trashed", function()
                -- A trash under a file: its directories cannot be made.
                Trash.DIR = saved_path .. "/trash"

                submit("/delete", {})
                --- @cast closed_cb fun()
                closed_cb()

                assert.equal(1, notify_stub.call_count)
                assert.truthy(
                    notify_stub.calls[1][1]:find(
                        "Failed to delete session",
                        1,
                        true
                    )
                )
                assert.equal(vim.log.levels.ERROR, notify_stub.calls[1][2])
                assert.is_not_nil(vim.uv.fs_stat(saved_path))
            end)

            it("reports a session with no saved file", function()
                vim.fn.delete(saved_path)
                local written = spy.new(function() end)
                session.message_writer.write_message = written
                session._finalize_turn = function() end

                submit("/delete", {})

                assert.equal("s-1", session.session_id)
                assert.spy(session.agent.close_session).was.called(0)
                local text = written.calls[1][2].content.text
                assert.truthy(
                    text:find("No saved file for this session", 1, true)
                )
            end)
        end)

        -- One block per turn: a prose head takes its own turn and the drain
        -- that follows its Stop takes the next block.
        it("dispatches one block per turn", function()
            submit("Do X", { "/compact", "then Y" })

            assert.spy(dispatch_spy).was.called(1)
            assert.equal(2, #queued)
        end)
    end)

    describe("_drain_queue", function()
        --- @param queued string|nil Text of the queue's next block
        --- @param gate agentic.SubmitDeferReason|nil
        local function drainable(queued, gate)
            local block = queued and { text = queued, sr = 0, er = 0 }
            local sm
            sm = {
                consumed = false,
                cancelled = false,
                inner_spy = spy.new(function() end),
                message_writer = { write_error_action = function() end },
                widget = {
                    input_dispatch = {
                        next_queued_block = function()
                            return block
                        end,
                        head_is_submitted = function()
                            return false
                        end,
                        queued_block_count = function()
                            return 1
                        end,
                        -- Returns what it deleted, as the real one does: the
                        -- drain dispatches that rather than the block it read
                        -- first.
                        consume_queued_block = function()
                            sm.consumed = true
                            return block
                        end,
                        cancel_queue = function()
                            sm.cancelled = true
                        end,
                    },
                },
                _submit_defer_reason = function()
                    return gate
                end,
                _confirm_queued_command = SessionManager._confirm_queued_command,
                _drain_queue = SessionManager._drain_queue,
                _commands_pending = 0,
            }
            return sm
        end

        --- @param sm table
        local function run(sm)
            sm._handle_input_submit_inner = sm.inner_spy
            return sm:_drain_queue()
        end

        it("dispatches the next block when no gate is active", function()
            local sm = drainable("queued text", nil)

            assert.is_true(run(sm))

            assert.is_true(sm.consumed)
            assert.spy(sm.inner_spy).was.called(1)
            assert.equal("queued text", sm.inner_spy.calls[1][2])
        end)

        -- The block must stay tagged and visible: consuming it first and
        -- finding the gate closed afterwards would eat the text.
        it("leaves the block tagged while the gate is closed", function()
            local sm = drainable("x", "usage_limited")

            assert.is_false(run(sm))

            assert.is_false(sm.consumed)
            assert.spy(sm.inner_spy).was.called(0)
        end)

        it("does nothing when the queue is empty", function()
            local sm = drainable(nil, nil)

            assert.is_false(run(sm))

            assert.spy(sm.inner_spy).was.called(0)
        end)

        -- A queued /new is pasted data as often as it is intent, and running
        -- it destroys the session it was pasted into.
        it("confirms a session-ending command and runs it on yes", function()
            local sm = drainable("/new", nil)
            local confirm = spy.stub(vim.fn, "confirm")
            confirm:returns(1)

            assert.is_true(run(sm))

            assert.equal(1, confirm.call_count)
            assert.is_true(sm.consumed)
            assert.spy(sm.inner_spy).was.called(1)
            confirm:revert()
        end)

        it("drops the whole queue when the command is declined", function()
            local sm = drainable("/new", nil)
            local confirm = spy.stub(vim.fn, "confirm")
            confirm:returns(2)

            assert.is_false(run(sm))

            assert.is_true(sm.cancelled)
            assert.is_false(sm.consumed)
            assert.spy(sm.inner_spy).was.called(0)
            confirm:revert()
        end)

        it("does not confirm an ordinary command block", function()
            local sm = drainable("/compact", nil)
            local confirm = spy.stub(vim.fn, "confirm")

            assert.is_true(run(sm))

            assert.equal(0, confirm.call_count)
            confirm:revert()
        end)
    end)

    describe("on_usage_lifted", function()
        --- @param destroyed boolean
        --- @return table session, TestSpy drain
        local function lifted_session(destroyed)
            local drain = spy.new(function() end)
            local session = {
                destroyed = destroyed,
                _drain_queue = drain,
                _build_handlers = SessionManager._build_handlers,
            }
            return session, drain
        end

        it("drains the session's queue", function()
            local session, drain = lifted_session(false)
            session:_build_handlers().on_usage_lifted()
            assert.spy(drain).was.called(1)
        end)

        it("does nothing for a destroyed session", function()
            local session, drain = lifted_session(true)
            session:_build_handlers().on_usage_lifted()
            assert.spy(drain).was.called(0)
        end)
    end)

    describe("the automatic continue", function()
        local InputDispatch = require("agentic.ui.input_dispatch")
        local bufnr
        --- @type agentic.SessionManager
        local session

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
            local dispatch = InputDispatch:new(bufnr, function()
                return true
            end, function() end)
            dispatch:attach_untag()
            session = {
                widget = {
                    input_dispatch = dispatch,
                    panel_buf = function()
                        return bufnr
                    end,
                },
                message_writer = { write_error_action = function() end },
                _queue_input = SessionManager._queue_input,
                _withdraw_auto_continue = SessionManager._withdraw_auto_continue,
                _truncate_queue = SessionManager._truncate_queue,
            } --[[@as agentic.SessionManager]]
        end)

        after_each(function()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        local function lines()
            return vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
        end

        it(
            "withdraws an unedited continue, keeping the user's queue",
            function()
                session:_queue_input("mine")
                session._continue_mark = session:_queue_input("continue")

                session:_withdraw_auto_continue()

                assert.same({ "mine" }, lines())
                assert.is_nil(session._continue_mark)
                assert.equal(
                    1,
                    session.widget.input_dispatch:queued_block_count()
                )
            end
        )

        it("keeps a continue the user edited", function()
            session._continue_mark = session:_queue_input("continue")
            vim.api.nvim_buf_set_lines(bufnr, 0, 1, false, { "continue now" })

            session:_withdraw_auto_continue()

            assert.same({ "continue now" }, lines())
            assert.is_nil(session._continue_mark)
        end)

        it("_truncate_queue forgets the mark", function()
            session._continue_mark = session:_queue_input("continue")

            session:_truncate_queue()

            assert.is_nil(session._continue_mark)
            assert.same({ "continue" }, lines())
        end)
    end)

    describe("_on_agent_chunk", function()
        local ResponseBoundary = require("agentic.response_boundary")

        --- @type agentic.SessionManager
        local session
        --- @type TestSpy
        local main_write

        before_each(function()
            main_write = spy.new(function() end)
            local noop = function() end
            session = setmetatable({
                main_view = setmetatable({
                    writer = { write_message_chunk = main_write },
                    tail_lines = { reposition = noop },
                    response_boundary = ResponseBoundary:new(),
                }, { __index = AgentView }),
                agent = { provider_config = { name = "test-provider" } },
                widget = { buf_nrs = {} },
                -- A prompt's turn.
                _foreground = "running",
                _untaken = {},
                _taken = { { payload = { text = "go" } } },
            }, { __index = SessionManager }) --[[@as agentic.SessionManager]]
            with_main_view(session)
        end)

        --- @param message_id string|vim.NIL
        --- @param text string
        --- @return agentic.MessageChunk
        local function chunk(message_id, text)
            --- @type agentic.MessageChunk
            local update = {
                content = { type = "text", text = text },
                messageId = message_id,
            }
            return update
        end

        --- `{ text, starts_response }` of each call a writer received.
        --- @param write TestSpy
        --- @return { [1]: string, [2]: boolean }[]
        local function writes(write)
            local out = {}
            for _, call in ipairs(write.calls) do
                table.insert(out, { call[2].content.text, call[3] })
            end
            return out
        end

        it("marks the first text of a new response", function()
            session:_on_agent_chunk(chunk("X", "reviewer."), "agent")
            session:_on_agent_chunk(chunk(vim.NIL, " more"), "agent")
            session:_on_agent_chunk(chunk("Y", "\n"), "agent")
            session:_on_agent_chunk(chunk("Y", "Next"), "agent")

            assert.same({
                { "reviewer.", false },
                { " more", false },
                { "Next", true },
            }, writes(main_write))
        end)

        it("leaves the update it was given unchanged", function()
            session:_on_agent_chunk(chunk("X", "a"), "agent")
            local update = chunk("Y", "\nb")

            session:_on_agent_chunk(update, "agent")

            assert.equal("\nb", update.content.text)
        end)

        it("writes a thought chunk unfiltered", function()
            local write_thought = spy.new(function() end)
            session.main_view.writer.write_thought_chunk = write_thought
            session:_on_agent_chunk(chunk("X", "answer"), "agent")

            session:_on_agent_chunk(chunk("Y", "\nhm"), "thought")

            assert.same({ { "answer", false } }, writes(main_write))
            assert.equal("\nhm", write_thought.calls[1][2].content.text)
        end)

        --- Whether each call a writer received was live.
        --- @param write TestSpy
        --- @return boolean[]
        local function live(write)
            return vim.tbl_map(function(call)
                return call[4]
            end, write.calls)
        end

        it("writes the chat's chunks live while a turn is open", function()
            session:_on_agent_chunk(chunk("X", "a"), "agent")
            session._foreground = "idle"
            session:_on_agent_chunk(chunk("X", "b"), "agent")

            assert.same({ true, false }, live(main_write))
        end)
    end)

    describe("output tails", function()
        local FileTail = require("agentic.utils.file_tail")
        local PATH = "/tmp/tasks/bg.output"

        --- @type TestStub
        local start_stub
        --- @type TestStub
        local read_stub
        --- @type { stop: TestSpy, on_rows: fun(rows: string[]) }[]
        local tails
        --- @type agentic.SessionManager
        local session
        --- @type TestSpy
        local set_output_tail

        before_each(function()
            tails = {}
            start_stub = spy.stub(FileTail, "new")
            start_stub:invokes(function(_self, _path, _max_lines, on_rows)
                local tail =
                    { stop = spy.new(function() end), on_rows = on_rows }
                table.insert(tails, tail)
                -- As the real tail does, before returning.
                on_rows({ "row" })
                return tail
            end)
            read_stub = spy.stub(FileSystem, "read_last_lines")
            read_stub:returns({ "row" })
            set_output_tail = spy.new(function(writer, id, _rows, live)
                writer.tool_call_blocks[id].output_live = live
            end)
            session = {
                _output_tails = {},
                message_writer = {
                    bufnr = vim.api.nvim_get_current_buf(),
                    tool_call_blocks = {},
                    set_output_tail = set_output_tail,
                },
                widget = { clear = function() end },
                _sync_modified = function() end,
                _sync_output_tail = SessionManager._sync_output_tail,
                _show_final_tail = SessionManager._show_final_tail,
                _stop_output_tails = SessionManager._stop_output_tails,
                clear_chat = SessionManager.clear_chat,
            } --[[@as agentic.SessionManager]]
            with_main_view(session)
            session.message_writer.reset = function() end
        end)

        after_each(function()
            start_stub:revert()
            read_stub:revert()
        end)

        --- @param id string
        --- @param fields table|nil
        local function track(id, fields)
            session.message_writer.tool_call_blocks[id] = vim.tbl_extend(
                "force",
                { tool_call_id = id, status = "completed" },
                fields or {}
            )
        end

        --- The `rows` and `live` of each `set_output_tail` call.
        --- @return table[]
        local function shown()
            return vim.tbl_map(function(call)
                return { call[3], call[4] }
            end, set_output_tail.calls)
        end

        it("does nothing without an output file", function()
            track("tc-1")
            session:_sync_output_tail("tc-1")

            assert.equal(0, start_stub.call_count)
            assert.equal(0, set_output_tail.call_count)
        end)

        it("starts on an output file, once", function()
            track("tc-1", { output_file = PATH })
            session:_sync_output_tail("tc-1")
            session:_sync_output_tail("tc-1")

            assert.equal(1, start_stub.call_count)
            assert.same({ { { "row" }, true } }, shown())

            tails[1].on_rows({ "a", "b" })
            assert.same({ "a", "b" }, shown()[2][1])
        end)

        it("ends the tail on output_ended", function()
            track("tc-1", { output_file = PATH })
            session:_sync_output_tail("tc-1")
            session.message_writer.tool_call_blocks["tc-1"].output_ended = true
            session:_sync_output_tail("tc-1")

            assert.equal(1, tails[1].stop.call_count)
            assert.is_nil(session._output_tails["tc-1"])
            assert.same({ { "row" }, false }, shown()[2])
        end)

        it("leaves a final tail alone on later updates", function()
            track("tc-1", { output_file = PATH, output_ended = true })
            session:_sync_output_tail("tc-1")
            session:_sync_output_tail("tc-1")

            assert.equal(1, set_output_tail.call_count)
        end)

        it("shows the rows as final when the tail cannot start", function()
            local notify_stub = spy.stub(Logger, "notify")
            MiniTest.finally(function()
                notify_stub:revert()
            end)
            start_stub:invokes(function()
                return nil, "boom"
            end)
            track("tc-1", { output_file = PATH })
            session:_sync_output_tail("tc-1")

            assert.equal(1, notify_stub.call_count)
            assert.same({ { { "row" }, false } }, shown())
            assert.is_nil(session._output_tails["tc-1"])
        end)

        it("ignores rows while the buffer is unloaded", function()
            local buf = vim.api.nvim_create_buf(false, true)
            session.message_writer.bufnr = buf
            track("tc-1", { output_file = PATH })
            session:_sync_output_tail("tc-1")
            vim.api.nvim_buf_delete(buf, { unload = true })

            tails[1].on_rows({ "late" })
            assert.equal(1, set_output_tail.call_count)
        end)

        it("reads once when ended on arrival", function()
            track("tc-1", { output_file = PATH, output_ended = true })
            session:_sync_output_tail("tc-1")

            assert.equal(0, start_stub.call_count)
            assert.same({ { { "row" }, false } }, shown())
        end)

        it("shows no rows for a missing file", function()
            read_stub:returns(nil)
            track("tc-1", { output_file = PATH, output_ended = true })
            session:_sync_output_tail("tc-1")

            assert.same({ { {}, false } }, shown())
        end)

        it("ignores rows after the block is gone", function()
            track("tc-1", { output_file = PATH })
            session:_sync_output_tail("tc-1")
            session.message_writer.tool_call_blocks["tc-1"] = nil

            tails[1].on_rows({ "late" })
            assert.equal(1, set_output_tail.call_count)
        end)

        it("stops every tail on clear_chat", function()
            track("tc-1", { output_file = PATH })
            track("tc-2", { output_file = PATH })
            session:_sync_output_tail("tc-1")
            session:_sync_output_tail("tc-2")
            set_output_tail:reset()

            session:clear_chat()

            assert.equal(1, tails[1].stop.call_count)
            assert.equal(1, tails[2].stop.call_count)
            assert.same({}, session._output_tails)
            assert.equal(0, set_output_tail.call_count)
        end)

        it("finalises every tail on disconnect", function()
            track("tc-1", { output_file = PATH })
            session:_sync_output_tail("tc-1")

            session:_stop_output_tails(true)

            assert.equal(1, tails[1].stop.call_count)
            assert.same({ { "row" }, false }, shown()[2])
        end)
    end)

    describe("child agents", function()
        local SessionRegistry = require("agentic.session_registry")

        --- @type TestStub
        local create_stub
        --- @type TestStub
        local destroy_stub
        --- @type agentic.SessionManager.Opts|nil
        local spawn_opts
        --- @type table
        local child
        --- @type { [1]: table|nil, [2]: string|nil }[]
        local replies

        --- @param reply table|nil
        --- @param err string|nil
        local function respond(reply, err)
            table.insert(replies, { reply, err })
        end

        --- A session that runs agents: id 1, pi id `p-1`.
        --- @return agentic.SessionManager
        local function make_parent()
            local session = {
                id = 1,
                session_id = "p-1",
                _cwd = "/work",
                destroyed = false,
                config_options = {
                    current_model_id = function()
                        return "anthropic/opus"
                    end,
                    current_thought_level = function()
                        return "high"
                    end,
                },
                widget = { open_panel = function() end },
                on_child_changed = spy.new(function() end),
                _on_agent_request = SessionManager._on_agent_request,
                _spawn_agent = SessionManager._spawn_agent,
            }
            return session --[[@as agentic.SessionManager]]
        end

        before_each(function()
            replies = {}
            spawn_opts = nil
            child = {
                id = 2,
                session_id = "p-2",
                parent_id = 1,
                destroyed = false,
                agent = {
                    send_command = spy.new(function(_self, _sid, _text, cb)
                        cb(nil)
                    end),
                },
                send_from = spy.new(function() end),
                stop_generation = spy.new(function() end),
                receive_note = spy.new(function(_, _, on_sent)
                    on_sent(nil)
                end),
            }
            create_stub = spy.stub(SessionRegistry, "create")
            create_stub:invokes(function(opts)
                spawn_opts = opts
                return child
            end)
            destroy_stub = spy.stub(SessionRegistry, "destroy")
            SessionRegistry.by_id[2] = child --[[@as agentic.SessionManager]]
        end)

        after_each(function()
            create_stub:revert()
            destroy_stub:revert()
            SessionRegistry.by_id[2] = nil
        end)

        it("spawns with the parent's cwd, model and thinking level", function()
            local parent = make_parent()
            parent:_on_agent_request({ op = "spawn", prompt = "task" }, respond)

            local opts = spawn_opts --[[@as agentic.SessionManager.Opts]]
            assert.equal("/work", opts.cwd)
            assert.equal("anthropic/opus", opts.model)
            assert.equal("high", opts.thinking)
            assert.equal(1, opts.parent_id)
            assert.equal("p-1", opts.parent_session_id)
            assert.spy(parent.on_child_changed).was.called(1)
            assert.same({}, replies)

            opts.on_ready(nil)

            local PiAgents = require("agentic.pi.pi_agents")
            assert.equal(
                "/" .. PiAgents.AUTHOR_COMMAND,
                child.agent.send_command.calls[1][3]
            )
            assert.spy(child.send_from).was.called_with(child, "agent", "task")
            assert.same({ { { id = "p-2" } } }, replies)
        end)

        it("spawns with the model and thinking level the op names", function()
            local parent = make_parent()
            parent:_on_agent_request({
                op = "spawn",
                prompt = "task",
                model = "anthropic/haiku",
                thinking = "low",
            }, respond)

            local opts = spawn_opts --[[@as agentic.SessionManager.Opts]]
            assert.equal("anthropic/haiku", opts.model)
            assert.equal("low", opts.thinking)
        end)

        it("answers an error when the author command fails", function()
            child.agent.send_command = spy.new(function(_self, _sid, _text, cb)
                cb({ message = "unknown command" })
            end)
            make_parent():_on_agent_request(
                { op = "spawn", prompt = "t" },
                respond
            )
            spawn_opts.on_ready(nil)

            assert.truthy(replies[1][2]:find("unknown command", 1, true))
            assert.spy(child.send_from).was.called(0)
            assert.spy(destroy_stub).was.called_with(child)
        end)

        it(
            "answers an error and destroys an agent that did not start",
            function()
                make_parent():_on_agent_request(
                    { op = "spawn", prompt = "t" },
                    respond
                )
                spawn_opts.on_ready("no pi")

                assert.is_nil(replies[1][1])
                assert.truthy(replies[1][2]:find("no pi", 1, true))
                assert.spy(destroy_stub).was.called_with(child)
                assert.spy(child.send_from).was.called(0)
            end
        )

        it("answers an error when the task is held", function()
            child.send_from = spy.new(function()
                return "the usage limit holds"
            end)
            make_parent():_on_agent_request(
                { op = "spawn", prompt = "t" },
                respond
            )
            spawn_opts.on_ready(nil)

            assert.truthy(replies[1][2]:find("usage limit", 1, true))
            assert.spy(destroy_stub).was.called_with(child)
        end)

        it("stops a child agent", function()
            make_parent():_on_agent_request(
                { op = "stop", id = "p-2" },
                respond
            )
            assert.spy(child.stop_generation).was.called(1)
            assert.same({ { { id = "p-2" } } }, replies)
        end)

        it("refuses to stop an agent another session spawned", function()
            child.parent_id = 5
            make_parent():_on_agent_request(
                { op = "stop", id = "p-2" },
                respond
            )
            assert.spy(child.stop_generation).was.called(0)
            assert.is_nil(replies[1][1])
            assert.is_not_nil(replies[1][2])
        end)

        it("sends a report to the parent before it answers", function()
            local log = {}
            local parent = make_parent()
            parent.receive_report = function(_, note)
                table.insert(log, note)
            end
            SessionRegistry.by_id[1] = parent
            MiniTest.finally(function()
                SessionRegistry.by_id[1] = nil
            end)
            child._on_agent_request = SessionManager._on_agent_request
            child._report_to_parent = SessionManager._report_to_parent
            child:_on_agent_request(
                { op = "report", text = "done" },
                function(reply, err)
                    table.insert(log, { reply, err })
                end
            )
            assert.same({
                { customType = "agent-report", text = "done", from = "p-2" },
                { {} },
            }, log)
        end)

        it("answers a report with no parent", function()
            local parent = make_parent()
            parent._report_to_parent = SessionManager._report_to_parent
            parent:_on_agent_request({ op = "report", text = "done" }, respond)
            assert.same({ { {} } }, replies)
        end)

        describe("receive_note", function()
            --- @return agentic.SessionManager, TestSpy send_note
            local function make_receiver()
                local send_note = spy.new(function(_, _, _, cb)
                    cb(nil)
                end)
                local session = {
                    session_id = nil,
                    _loading = false,
                    agent = { send_note = send_note },
                    receive_note = SessionManager.receive_note,
                }
                ---@diagnostic disable-next-line: return-type-mismatch -- a partial session
                return session, send_note
            end

            --- @type agentic.pi.PiAgents.Note
            local note =
                { customType = "agent-report", text = "r", from = "p-2" }

            it("holds a note until the session has a pi session", function()
                local session, send_note = make_receiver()
                session:receive_note(note)
                assert.spy(send_note).was.called(0)
                assert.same({ note }, session._held_notes)
            end)

            it("holds a note while the session loads", function()
                local session, send_note = make_receiver()
                session.session_id = "p-1"
                session._loading = true
                session:receive_note(note)
                assert.spy(send_note).was.called(0)
            end)

            it("sends a note to a live session", function()
                local session, send_note = make_receiver()
                session.session_id = "p-1"
                local sent = spy.new(function() end)
                session:receive_note(note, sent --[[@as fun(err: string|nil)]])
                assert.equal("p-1", send_note.calls[1][2])
                assert.same(note, send_note.calls[1][3])
                assert.spy(sent).was.called_with(nil)
            end)
        end)

        describe("links", function()
            --- @type integer[]
            local bufs

            --- A registered session with its own chat buffer.
            --- @param id integer
            --- @param parent_id integer|nil
            --- @return table
            local function make_linked(id, parent_id)
                -- Not a scratch buffer: those ignore 'modified'.
                local chat = vim.api.nvim_create_buf(false, false)
                vim.bo[chat].buftype = "acwrite"
                table.insert(bufs, chat)
                local session = {
                    id = id,
                    parent_id = parent_id,
                    destroyed = false,
                    widget = {
                        buf_nrs = { agent = chat },
                        set_idle = ChatWidget.set_idle,
                        set_waiting = ChatWidget.set_waiting,
                    },
                    message_writer = {
                        any_following = function()
                            return false
                        end,
                    },
                    _sync_modified = SessionManager._sync_modified,
                    render_agents = spy.new(function() end),
                    on_child_changed = SessionManager.on_child_changed,
                    cancel_permission_requests = spy.new(function() end),
                    new_session = spy.new(function() end),
                    _drain_queue = function() end,
                    _command_new = SessionManager._command_new,
                }
                with_turn_state(session --[[@as agentic.SessionManager]])
                SessionRegistry.by_id[id] = session --[[@as agentic.SessionManager]]
                return session
            end

            --- The chat header of `session`.
            --- @param session table
            --- @return agentic.ui.ChatWidget.HeaderParts
            local function header(session)
                return require("agentic.ui.window_decoration").get_header(
                    session.widget.buf_nrs.agent
                )
            end

            before_each(function()
                bufs = {}
            end)

            after_each(function()
                for _, id in ipairs({ 11, 12, 13 }) do
                    SessionRegistry.by_id[id] = nil
                end
                for _, buf in ipairs(bufs) do
                    vim.api.nvim_buf_delete(buf, { force = true })
                end
            end)

            it(
                "keeps every ancestor's chat modified while an agent works",
                function()
                    local root = make_linked(11, nil)
                    local middle = make_linked(12, 11)
                    local grandchild = make_linked(13, 12)

                    grandchild._foreground = "running"
                    middle:on_child_changed()
                    assert.is_true(vim.bo[root.widget.buf_nrs.agent].modified)
                    assert.is_true(vim.bo[middle.widget.buf_nrs.agent].modified)

                    grandchild._foreground = "idle"
                    middle:on_child_changed()
                    assert.is_false(vim.bo[root.widget.buf_nrs.agent].modified)
                end
            )

            it("shows every parent waiting while an agent works", function()
                local root = make_linked(11, nil)
                local middle = make_linked(12, 11)
                local grandchild = make_linked(13, 12)

                grandchild._foreground = "running"
                middle:on_child_changed()

                assert.is_true(header(root).waiting)
                assert.is_true(header(middle).waiting)
                assert.is_nil(header(grandchild).waiting)
            end)

            it(
                "marks a parent idle, with no bell, when its last agent stops unreported",
                function()
                    local bell = spy.stub(SessionManager, "_ring_bell")
                    MiniTest.finally(function()
                        bell:revert()
                    end)
                    local root = make_linked(11, nil)
                    local middle = make_linked(12, 11)
                    local grandchild = make_linked(13, 12)
                    grandchild._foreground = "running"
                    middle:on_child_changed()

                    grandchild._foreground = "idle"
                    middle:on_child_changed()

                    for _, session in ipairs({ root, middle }) do
                        assert.is_nil(header(session).waiting)
                        assert.is_true(header(session).idle)
                    end
                    assert.spy(bell).was.called(0)
                end
            )

            it(
                "marks no parent idle while a report to an agent is due",
                function()
                    local root = make_linked(11, nil)
                    local middle = make_linked(12, 11)
                    local grandchild = make_linked(13, 12)
                    grandchild._foreground = "running"
                    middle:on_child_changed()

                    grandchild._foreground = "idle"
                    middle._report_due = true
                    middle:on_child_changed()

                    assert.is_nil(header(middle).waiting)
                    assert.is_nil(header(middle).idle)
                    assert.is_true(header(root).waiting)
                    assert.is_nil(header(root).idle)
                end
            )

            it("/new cuts the link to the parent", function()
                local parent = make_linked(11, nil)
                local agent = make_linked(12, 11)

                agent:_command_new("")

                assert.is_nil(agent.parent_id)
                assert.spy(agent.cancel_permission_requests).was.called(1)
                assert.spy(parent.render_agents).was.called(1)
                assert.spy(agent.new_session).was.called(1)
            end)

            it("/new ends the agents of the session", function()
                local root = make_linked(11, nil)
                make_linked(12, 11)
                make_linked(13, 12)
                local destroy = spy.stub(SessionRegistry, "destroy")

                root:_command_new("")
                destroy:revert()

                assert.spy(destroy).was.called(1)
                assert.equal(12, destroy.calls[1][1].id)
                assert.spy(root.new_session).was.called(1)
            end)

            it("holds /new and /clear while an agent works", function()
                local root = make_linked(11, nil)
                root._busy_reason = function() end
                local agent = make_linked(12, 11)
                local hold = function(text)
                    return SessionManager._submit_defer_reason(root, text)
                end

                assert.is_nil(hold("/new"))
                agent._foreground = "running"
                assert.equal("agents_working", hold("/new"))
                assert.equal("agents_working", hold("/clear"))
                assert.is_nil(hold("/rename x"))
            end)

            it(
                "holds /new for a turn or compaction, not without a session",
                function()
                    local root = make_linked(11, nil)
                    local busy
                    root._busy_reason = function()
                        return busy
                    end
                    local hold = function(text)
                        return SessionManager._submit_defer_reason(root, text)
                    end

                    for _, reason in ipairs({ "in_flight", "compacting" }) do
                        busy = reason
                        assert.equal(reason, hold("/new"))
                    end
                    for _, reason in ipairs({ "loading", "not_ready" }) do
                        busy = reason
                        assert.is_nil(hold("/clear"))
                    end
                end
            )

            it("runs a held /new once the agent ends", function()
                local root = make_linked(11, nil)
                root._drain_queue = spy.new(function() end)

                root:on_child_changed()

                assert.spy(root._drain_queue).was.called(1)
            end)
        end)

        describe("_report_to_parent", function()
            it("sends the text to the parent as a report", function()
                local parent = { receive_report = spy.new(function() end) }
                SessionRegistry.by_id[1] = parent --[[@as agentic.SessionManager]]
                local session = {
                    parent_id = 1,
                    session_id = "p-2",
                    _report_to_parent = SessionManager._report_to_parent,
                }
                session:_report_to_parent("done")
                session:_report_to_parent(nil)
                SessionRegistry.by_id[1] = nil

                assert.equal(1, parent.receive_report.call_count)
                assert.same({
                    customType = "agent-report",
                    text = "done",
                    from = "p-2",
                }, parent.receive_report.calls[1][2])
            end)
        end)

        describe("receive_report", function()
            --- A session whose agent takes each note or refuses it with
            --- `err`.
            --- @param err string|nil
            --- @return table
            local function make_receiver(err)
                return {
                    _report_due = false,
                    receive_note = function(_, _, on_sent)
                        on_sent(err)
                    end,
                    _sync_waiting = spy.new(function() end),
                    receive_report = SessionManager.receive_report,
                }
            end

            --- @type agentic.pi.PiAgents.Note
            local note =
                { customType = "agent-report", text = "r", from = "p-2" }

            it("holds the report due once pi takes it", function()
                local session = make_receiver(nil)
                session:receive_report(note)
                assert.is_true(session._report_due)
            end)

            it("lets the session go idle when pi refuses it", function()
                local notify = spy.stub(Logger, "notify")
                local session = make_receiver("gone")
                session:receive_report(note)
                notify:revert()

                assert.is_false(session._report_due)
                assert.spy(session._sync_waiting).was.called(1)
                assert.spy(notify).was.called(1)
            end)
        end)
    end)
end)
