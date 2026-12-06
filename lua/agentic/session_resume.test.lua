local assert = require("tests.helpers.assert")
local MiniTest = require("mini.test")
local Glyphs = require("agentic.glyphs")
local spy = require("tests.helpers.spy")

describe("SessionResume", function()
    --- @type agentic.SessionResume
    local SessionResume
    local ChatHistory
    local SessionRegistry
    local Logger
    local Config

    --- @type TestStub
    local chat_history_list_stub
    --- @type TestStub
    local session_registry_stub
    --- @type TestStub
    local logger_notify_stub
    --- @type TestStub
    local target_win_stub
    --- @type TestStub
    local open_session_stub
    --- @type TestStub
    local read_saved_stub
    --- What `SessionRegistry.target_win()` returns in every case.
    local TARGET_WIN = 4242

    local test_sessions = {
        {
            chat_id = "session-1",
            session_id = "session-1",
            first_prompt = "First chat",
            timestamp = 1704067200,
            file_path = "/storage/p/session-1.json",
        },
        {
            chat_id = "session-2",
            session_id = "acp-2",
            first_prompt = "Second chat",
            timestamp = 1704153600,
            file_path = "/storage/p/session-2.json",
        },
    }

    local function create_mock_session(opts)
        opts = opts or {}
        return {
            session_id = opts.session_id or "current-session",
            agent = { provider_name = opts.provider_name or "claude-acp" },
            widget = {
                show = spy.new(function() end),
                show_in = spy.new(function() end),
            },
            load_acp_session = spy.new(function() end),
        }
    end

    local function setup_list_stub(sessions)
        chat_history_list_stub:invokes(function(_cwd, callback)
            callback(sessions or test_sessions)
        end)
    end

    local original_loaded = {}
    local niled_modules = {
        "agentic.session_resume",
        "agentic.session_resume_builtin",
        "agentic.ui.chat_history",
        "agentic.session_registry",
        "agentic.utils.logger",
        "agentic.config",
    }

    before_each(function()
        for _, mod in ipairs(niled_modules) do
            original_loaded[mod] = package.loaded[mod]
            package.loaded[mod] = nil
        end

        SessionResume = require("agentic.session_resume")
        ChatHistory = require("agentic.ui.chat_history")
        SessionRegistry = require("agentic.session_registry")
        Logger = require("agentic.utils.logger")
        Config = require("agentic.config")

        Config.sessions = { picker = "builtin", cd_on_load = false }

        chat_history_list_stub = spy.stub(ChatHistory, "list_sessions")
        session_registry_stub = spy.stub(SessionRegistry, "create")
        target_win_stub = spy.stub(SessionRegistry, "target_win")
        target_win_stub:returns(TARGET_WIN)
        open_session_stub = spy.stub(SessionRegistry, "session_for_key")
        open_session_stub:returns(nil)
        read_saved_stub = spy.stub(ChatHistory, "read_saved")
        read_saved_stub:returns(nil)
        logger_notify_stub = spy.stub(Logger, "notify")
    end)

    after_each(function()
        chat_history_list_stub:revert()
        session_registry_stub:revert()
        target_win_stub:revert()
        open_session_stub:revert()
        read_saved_stub:revert()
        logger_notify_stub:revert()

        for _, mod in ipairs(niled_modules) do
            package.loaded[mod] = original_loaded[mod]
        end
    end)

    describe("build_items", function()
        it("formats as date │ first prompt", function()
            local items = SessionResume.build_items(test_sessions)
            assert.equal(2, #items)
            assert.truthy(items[1].display:match("│ First chat"))
            assert.truthy(items[1].display:match("^%d%d%d%d%-%d%d%-%d%d"))
            assert.equal("session-1", items[1].chat_id)
        end)

        it("shows a shortened cwd when asked", function()
            local home = vim.uv.os_homedir() --[[@as string]]
            local cases = {
                { home .. "/a/b/c/d", "…/c/d" },
                { home .. "/a/b", "~/a/b" },
                { home, "~" },
                { "/x/y", "/x/y" },
                { home .. "x/y", home .. "x/y" },
            }
            for _, case in ipairs(cases) do
                local items = SessionResume.build_items({
                    {
                        chat_id = "s",
                        session_id = "s",
                        first_prompt = "t",
                        timestamp = 0,
                        file_path = "/s.json",
                        cwd = case[1],
                    },
                }, { show_cwd = true })
                assert.truthy(
                    vim.endswith(items[1].display, "[" .. case[2] .. "]"),
                    items[1].display
                )
            end
        end)

        it("uses (no prompt) without a first prompt", function()
            --- @diagnostic disable-next-line: missing-fields
            local items = SessionResume.build_items({ { session_id = "s1" } })
            assert.truthy(items[1].display:match("%(no prompt%)"))
        end)

        it("passes prompt_count through to items", function()
            local items = SessionResume.build_items({
                {
                    chat_id = "s1",
                    session_id = "s1",
                    first_prompt = "With count",
                    timestamp = 1704067200,
                    file_path = "/storage/p/s1.json",
                    prompt_count = 5,
                },
                {
                    chat_id = "s2",
                    session_id = "s2",
                    first_prompt = "No count",
                    timestamp = 1704067200,
                    file_path = "/storage/p/s2.json",
                },
            })
            assert.equal(5, items[1].prompt_count)
            assert.is_nil(items[2].prompt_count)
        end)

        it("shows the first line of a multi-line prompt", function()
            local items = SessionResume.build_items({
                {
                    chat_id = "s1",
                    session_id = "s1",
                    first_prompt = "First line\nSecond line\nThird",
                    timestamp = 1704067200,
                    file_path = "/storage/p/s1.json",
                },
            })
            assert.is_nil(items[1].display:find("\n"))
            assert.truthy(items[1].display:match("│ First line"))
        end)
    end)

    --- @diagnostic disable: missing-fields
    describe("format_preview", function()
        it("formats user messages with heading", function()
            local lines = SessionResume.format_preview({
                { type = "user", text = "Hello world" },
            })
            assert.truthy(vim.tbl_contains(lines, "## You"))
            assert.truthy(vim.tbl_contains(lines, "Hello world"))
        end)

        it("starts at the last from link", function()
            local lines = SessionResume.format_preview({
                { type = "user", text = "hidden" },
                {
                    type = "fork_link",
                    direction = "from",
                    chat_id = "sid-src",
                    cwd = "/c",
                    title = "t",
                },
                { type = "user", text = "shown" },
            })

            assert.is_false(vim.tbl_contains(lines, "hidden"))
            assert.truthy(vim.tbl_contains(lines, "shown"))
        end)

        it("skips a synthetic prompt", function()
            assert.same(
                {},
                SessionResume.format_preview({
                    { type = "user", text = "continue", synthetic = true },
                })
            )
        end)

        it("formats agent messages with heading", function()
            local lines = SessionResume.format_preview({
                { type = "agent", text = "Response text" },
            })
            assert.truthy(vim.tbl_contains(lines, "## Agent"))
            assert.truthy(vim.tbl_contains(lines, "Response text"))
        end)

        it("formats a message row as a heading over its text", function()
            local lines = SessionResume.format_preview({
                {
                    type = "session_message",
                    message_id = "m1",
                    kind = "result",
                    view = "received",
                    text = "Found it.\nIn lib/.",
                },
                { type = "subagent_end", state = "completed" },
                {
                    type = "subagent_end",
                    state = "failed",
                    error = "boom\ntwo",
                },
            })
            assert.same({
                "## Found it.",
                "In lib/.",
                "",
                "## completed",
                "",
                "## failed",
                "boom",
                "two",
                "",
            }, lines)
        end)

        it("truncates long thought blocks", function()
            local long_thought =
                table.concat(vim.fn["repeat"]({ "line" }, 10), "\n")
            local lines = SessionResume.format_preview({
                { type = "thought", text = long_thought },
            })
            local more_line = vim.tbl_filter(function(l)
                return l:match("more lines")
            end, lines)
            assert.equal(1, #more_line)
        end)

        it("shows tool call with status icon", function()
            local lines = SessionResume.format_preview({
                {
                    type = "tool_call",
                    kind = "edit",
                    argument = "file.lua",
                    status = "completed",
                },
            })
            local tool_line = vim.tbl_filter(function(l)
                return l:match("edit") and l:match("file.lua")
            end, lines)
            assert.equal(1, #tool_line)
            assert.truthy(tool_line[1]:match("✔"))
        end)

        for icon_key, fields in pairs({
            interrupted = { status = "failed", ended_as = "interrupted" },
            rejected = {
                status = "failed",
                rejection = "the user rejected it",
            },
        }) do
            it("shows the " .. icon_key .. " icon", function()
                local lines = SessionResume.format_preview({
                    vim.tbl_extend("force", {
                        type = "tool_call",
                        kind = "edit",
                        argument = "file.lua",
                    }, fields) --[[@as agentic.ui.ChatHistory.ToolCall]],
                })
                local tool_line = vim.tbl_filter(function(l)
                    return l:match("edit")
                end, lines)
                assert.equal(1, #tool_line)
                assert.truthy(
                    tool_line[1]:find(Config.status_icons[icon_key], 1, true)
                )
            end)
        end

        it("marks a saved cancelled tool call as interrupted", function()
            local lines = SessionResume.format_preview({
                {
                    type = "tool_call",
                    kind = "edit",
                    argument = "file.lua",
                    --- @diagnostic disable-next-line: assign-type-mismatch
                    status = "cancelled",
                },
            })
            local tool_line = vim.tbl_filter(function(l)
                return l:match("edit")
            end, lines)
            assert.equal(1, #tool_line)
            -- The preview reads the same glyph vocabulary as the live footer,
            -- so a cancelled call does not take the "…" that means the turn
            -- is still working on it.
            assert.truthy(
                tool_line[1]:find(Config.status_icons.interrupted, 1, true)
            )
            assert.is_nil(tool_line[1]:find("…", 1, true))
        end)

        it("produces no lines with embedded newlines", function()
            local lines = SessionResume.format_preview({
                { type = "user", text = "line1\nline2\nline3" },
                { type = "agent", text = "resp1\nresp2" },
                {
                    type = "tool_call",
                    kind = "edit",
                    argument = "old\nnew",
                    status = "completed",
                },
            })
            for _, line in ipairs(lines) do
                assert.is_nil(line:find("\n"))
            end
        end)
    end)

    describe("show_picker", function()
        --- @type TestStub
        local builtin_show_stub
        --- @type TestStub
        local resume_stub

        before_each(function()
            builtin_show_stub =
                spy.stub(require("agentic.session_resume_builtin"), "show")
            resume_stub = spy.stub(SessionResume, "resume")
        end)

        after_each(function()
            builtin_show_stub:revert()
            resume_stub:revert()
        end)

        it("opens an empty picker when no sessions exist", function()
            setup_list_stub({})

            SessionResume.show_picker()

            assert.spy(logger_notify_stub).was.called(0)
            assert.spy(builtin_show_stub).was.called(1)
            assert.same({}, builtin_show_stub.calls[1][1])
        end)

        it("notifies a notice and opens the picker", function()
            SessionResume.show_picker({ sessions = {}, notice = "No match" })

            assert.spy(logger_notify_stub).was.called(1)
            assert.equal("No match", logger_notify_stub.calls[1][1])
            assert.spy(builtin_show_stub).was.called(1)
        end)

        it(
            "passes the pick and mods to resume, marked_id to the backend",
            function()
                setup_list_stub()
                local mods = { tab = 1 }
                builtin_show_stub:invokes(function(items, on_select)
                    on_select(items[1])
                end)

                SessionResume.show_picker({
                    mods = mods,
                    marked_id = "session-2",
                })

                local opts = builtin_show_stub.calls[1][3]
                assert.equal("session-2", opts.marked_id)
                assert.equal("local", opts.scope)
                assert.equal("session-1", resume_stub.calls[1][1].chat_id)
                assert.same({ mods = mods }, resume_stub.calls[1][2])
            end
        )
    end)

    describe("resume", function()
        it("shows an open session and creates nothing", function()
            local open_session = create_mock_session()
            open_session_stub:returns(open_session)
            local mods = { tab = 1 }

            local shown = SessionResume.resume(
                { chat_id = "sid-x" },
                { mods = mods }
            )

            assert.same(
                { open_session.widget, mods, TARGET_WIN, n = 3 },
                open_session.widget.show.calls[1]
            )
            assert.spy(session_registry_stub).was.called(0)
            assert.equal(open_session, shown)
        end)

        it("shows the open session that runs the ACP id", function()
            local open_session = create_mock_session()
            local acp_stub = spy.stub(SessionRegistry, "session_for_acp_id")
            MiniTest.finally(function()
                acp_stub:revert()
            end)
            acp_stub:returns(open_session)

            local shown = SessionResume.resume({ chat_id = "acp-x" })

            assert.equal("acp-x", acp_stub.calls[1][1])
            assert.spy(session_registry_stub).was.called(0)
            assert.equal(open_session, shown)
        end)

        it("shows the chat in the given window, ignoring mods", function()
            local open_session = create_mock_session()
            open_session_stub:returns(open_session)
            local winid = vim.api.nvim_get_current_win()

            SessionResume.resume(
                { chat_id = "sid-x" },
                { mods = { tab = 1 }, winid = winid }
            )

            assert.same(
                { open_session.widget, winid, n = 2 },
                open_session.widget.show_in.calls[1]
            )
            assert.spy(open_session.widget.show).was.called(0)
        end)

        it("creates a session and loads into it", function()
            local session = create_mock_session()
            session_registry_stub:returns(session)
            local mods = { vertical = true }

            local shown = SessionResume.resume({
                chat_id = "sid-x",
                cwd = "/p",
                model = "m1",
            }, { mods = mods })

            assert.equal(session, shown)
            assert.spy(session_registry_stub).was.called(1)
            assert.same(
                { session, "sid-x", "/p", "m1", n = 4 },
                session.load_acp_session.calls[1]
            )
            assert.equal(mods, session.widget.show.calls[1][2])
            assert.equal(TARGET_WIN, session.widget.show.calls[1][3])
            assert.spy(read_saved_stub).was.called(0)
        end)

        it("fills nil fields from the saved file", function()
            read_saved_stub:returns({
                session_id = "sid-x",
                cwd = "/saved",
                model = "m-saved",
            })
            local session = create_mock_session()
            session_registry_stub:returns(session)

            SessionResume.resume({ chat_id = "sid-x" })

            assert.same(
                { session, "sid-x", "/saved", "m-saved", n = 4 },
                session.load_acp_session.calls[1]
            )
        end)

        it(
            "takes the default rule without a warning when no file is found",
            function()
                session_registry_stub:returns(create_mock_session())

                SessionResume.resume({ chat_id = "sid-x" })

                assert.is_nil(session_registry_stub.calls[1][1])
                assert.spy(logger_notify_stub).was.called(0)
            end
        )

        it("changes directory to the session cwd with cd_on_load", function()
            Config.sessions.cd_on_load = true
            session_registry_stub:returns(create_mock_session())
            local before = vim.fn.getcwd()
            local dir = vim.fn.tempname()
            vim.fn.mkdir(dir, "p")
            MiniTest.finally(function()
                vim.api.nvim_set_current_dir(before)
            end)

            SessionResume.resume({ chat_id = "sid-x", cwd = dir })

            assert.equal(
                vim.uv.fs_realpath(dir),
                vim.uv.fs_realpath(vim.fn.getcwd())
            )
        end)
    end)

    describe("pick", function()
        --- @type TestStub
        local find_stub
        --- @type TestStub
        local show_picker_stub
        --- @type TestStub
        local resume_stub

        --- Make `find` call back with `matches`.
        local function setup_find(matches)
            find_stub:invokes(function(_, callback)
                callback(matches)
            end)
        end

        before_each(function()
            find_stub = spy.stub(SessionResume, "find")
            show_picker_stub = spy.stub(SessionResume, "show_picker")
            resume_stub = spy.stub(SessionResume, "resume")
        end)

        after_each(function()
            find_stub:revert()
            show_picker_stub:revert()
            resume_stub:revert()
        end)

        it("resumes the one match", function()
            setup_find({ test_sessions[1] })
            local mods = { tab = 1 }

            SessionResume.pick("First chat", { mods = mods })

            assert.same(
                { test_sessions[1], { mods = mods }, n = 2 },
                resume_stub.calls[1]
            )
            assert.spy(show_picker_stub).was.called(0)
        end)

        it("picks among several matches in scope all", function()
            setup_find(test_sessions)

            SessionResume.pick("session", { marked_id = "m" })

            local opts = show_picker_stub.calls[1][1]
            assert.equal("all", opts.scope)
            assert.equal(test_sessions, opts.sessions)
            assert.equal("m", opts.marked_id)
            assert.spy(resume_stub).was.called(0)
        end)

        it("picks in scope local with a notice when nothing matches", function()
            setup_find({})

            SessionResume.pick("nope")

            local opts = show_picker_stub.calls[1][1]
            assert.is_nil(opts.scope)
            assert.is_nil(opts.sessions)
            assert.equal("No saved session matches: nope", opts.notice)
        end)

        it("picks in scope local for a nil or empty query", function()
            SessionResume.pick(nil)
            SessionResume.pick("")

            assert.spy(find_stub).was.called(0)
            for _, call in ipairs(show_picker_stub.calls) do
                assert.is_nil(call[1].scope)
                assert.is_nil(call[1].sessions)
                assert.is_nil(call[1].notice)
            end
            assert.equal(2, #show_picker_stub.calls)
        end)
    end)

    describe("list", function()
        it("lists the project folder of the editor cwd", function()
            setup_list_stub()

            SessionResume.list("local", function() end)

            assert.equal(vim.fn.getcwd(), chat_history_list_stub.calls[1][1])
        end)

        it("leaves out the chats of child agents", function()
            local child = vim.tbl_extend(
                "force",
                test_sessions[1],
                { chat_id = "child", agent_task = true }
            )
            setup_list_stub({ child, test_sessions[2] })
            local listed

            SessionResume.list("local", function(sessions)
                listed = sessions
            end)

            assert.same({ test_sessions[2] }, listed)
        end)
    end)

    describe("find", function()
        it("matches the chat of a child agent", function()
            local child =
                { chat_id = "child", session_id = "c", agent_task = true }
            local all_stub = spy.stub(ChatHistory, "list_all_sessions")
            all_stub:invokes(function(callback)
                callback({ child, test_sessions[1] })
            end)
            MiniTest.finally(function()
                all_stub:revert()
            end)
            local matches

            SessionResume.find("chi", function(found)
                matches = found
            end)

            assert.same({ child }, matches)
        end)
    end)

    describe("replay_messages", function()
        local function no_buffer()
            return ""
        end

        it("skips a synthetic prompt", function()
            local write_prompt_spy = spy.new(function() end)
            local writer = {
                write_user_prompt = write_prompt_spy,
                flush_thought_run = function() end,
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                { { type = "user", text = "continue", synthetic = true } },
                no_buffer
            )

            assert.equal(0, write_prompt_spy.call_count)
        end)

        it("keeps a prompt's author", function()
            local write_prompt_spy = spy.new(function() end)
            local writer = {
                write_user_prompt = write_prompt_spy,
                flush_thought_run = function() end,
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                { { type = "user", text = "check", author = "agent" } },
                no_buffer
            )

            assert.equal("agent", write_prompt_spy.calls[1][4])
        end)

        it("writes an agent note mid-turn", function()
            local write_note_spy = spy.new(function() end)
            local writer = {
                write_agent_note = write_note_spy,
                flush_thought_run = function() end,
            }
            --- @type agentic.ui.ChatHistory.AgentNoteMessage
            local note = {
                type = "agent_note",
                customType = "agent-report",
                from = "p-2",
                text = "done",
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                { note },
                no_buffer
            )

            assert.same({ writer, note, true, n = 3 }, write_note_spy.calls[1])
        end)

        it("writes a system message", function()
            local write_system_spy = spy.new(function() end)
            local writer = {
                write_system_message = write_system_spy,
                flush_thought_run = function() end,
            }
            --- @type agentic.ui.ChatHistory.SystemMessage
            local message = {
                type = "system_message",
                text = "Host.",
                update = false,
                tools_added = {},
                tools_removed = {},
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                { message },
                no_buffer
            )

            assert.same({ writer, message, n = 2 }, write_system_spy.calls[1])
        end)

        it("writes links and gives each prompt its message", function()
            local write_prompt_spy = spy.new(function() end)
            local write_link_spy = spy.new(function() end)
            local writer = {
                write_user_prompt = write_prompt_spy,
                write_fork_link = write_link_spy,
                flush_thought_run = function() end,
            }
            --- @type agentic.ui.ChatHistory.ForkLink
            local link = {
                type = "fork_link",
                direction = "from",
                chat_id = "sid-src",
                cwd = "/c",
                title = "t",
            }
            --- @type agentic.ui.ChatHistory.UserMessage
            local prompt = {
                type = "user",
                text = "Hello",
                timestamp = 0,
                provider_name = "p",
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                { link, prompt },
                no_buffer
            )

            assert.same({ writer, link, n = 2 }, write_link_spy.calls[1])
            assert.equal(prompt, write_prompt_spy.calls[1][5])
        end)

        it("replays user and agent messages", function()
            local write_message_spy = spy.new(function() end)
            local write_prompt_spy = spy.new(function() end)
            local write_chunk_spy = spy.new(function() end)
            local write_tool_spy = spy.new(function() end)
            local flush_spy = spy.new(function() end)

            local writer = {
                write_message = write_message_spy,
                write_user_prompt = write_prompt_spy,
                write_thought_chunk = write_chunk_spy,
                write_tool_call_block = write_tool_spy,
                flush_thought_run = flush_spy,
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    { type = "user", text = "Hello" },
                    { type = "agent", text = "Hi there" },
                },
                no_buffer
            )

            assert.equal(1, write_prompt_spy.call_count)
            assert.equal(1, write_message_spy.call_count)
        end)

        it("splits a saved read's range, keeping execute fences", function()
            local write_tool_spy = spy.new(function() end)
            local writer = {
                write_tool_call_block = write_tool_spy,
                flush_thought_run = function() end,
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    {
                        type = "tool_call",
                        tool_call_id = "r",
                        kind = "read",
                        status = "completed",
                        argument = "/tmp/f.lua (1 - 2)",
                    },
                    {
                        type = "tool_call",
                        tool_call_id = "e",
                        kind = "execute",
                        status = "completed",
                        argument = "cat x.md",
                        body = { "```", "x", "```" },
                    },
                },
                no_buffer
            )

            -- Method calls: argument 1 is the writer.
            local read = write_tool_spy.calls[1][2]
            assert.equal("/tmp/f.lua", read.argument)
            assert.same({ offset = 1, limit = 2 }, read.read_range)
            assert.same({ "```", "x", "```" }, write_tool_spy.calls[2][2].body)
        end)

        --- Notices `replay_messages` writes for `rows`, as `write_notice` got them.
        --- @param rows agentic.ui.ChatHistory.Message[]
        --- @param peer_detail fun(session_id: string): string
        --- @return agentic.ui.MessageWriter.Notice[]
        local function replayed_notices(rows, peer_detail)
            local notice_spy = spy.new(function() end)
            local writer = {
                write_notice = notice_spy,
                flush_thought_run = spy.new(function() end),
            }
            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                rows,
                peer_detail
            )
            return vim.tbl_map(function(call)
                return call[2]
            end, notice_spy.calls)
        end

        --- A session message row of `kind` and `view`.
        local function message_row(kind, view, text)
            return {
                type = "session_message",
                message_id = "m-" .. kind .. "-" .. view,
                kind = kind,
                view = view,
                sender_session_id = "root",
                recipient_session_id = "c1",
                text = text or "Title\nbody",
            }
        end

        it("signs an end with its status icon, else the flag", function()
            local original_icons = Config.status_icons
            MiniTest.finally(function()
                Config.status_icons = original_icons
            end)
            Config.status_icons =
                { failed = "F", interrupted = "", completed = "❌" }

            local notices = replayed_notices({
                {
                    type = "subagent_end",
                    state = "failed",
                    error = "boom\ntwo",
                },
                { type = "subagent_end", state = "cancelled" },
                { type = "subagent_end", state = "end_turn_odd" },
                { type = "subagent_end", state = "completed" },
            }, no_buffer)

            assert.equal("F", notices[1].glyph)
            assert.equal("failed", notices[1].title)
            assert.same({ "boom", "two" }, notices[1].body)
            assert.is_true(notices[1].mid_turn)
            assert.equal(Glyphs.RUN_ENDED, notices[2].glyph)
            -- A saved `cancelled` end reads as `interrupted`.
            assert.equal("interrupted", notices[2].title)
            assert.equal(Glyphs.RUN_ENDED, notices[3].glyph)
            -- Too wide for the sign column.
            assert.equal(Glyphs.RUN_ENDED, notices[4].glyph)
        end)

        it(
            "signs a message by its kind, and a plain one by its view",
            function()
                local notices = replayed_notices({
                    message_row("task", "sent"),
                    message_row("result", "received"),
                    message_row("message", "sent"),
                    message_row("message", "received"),
                }, no_buffer)

                assert.same(
                    {
                        Glyphs.MESSAGE.task,
                        Glyphs.MESSAGE.result,
                        Glyphs.KIND.sendmessage,
                        Glyphs.MESSAGE_RECEIVED,
                    },
                    vim.tbl_map(function(n)
                        return n.glyph
                    end, notices)
                )
            end
        )

        it("titles a message by its first line and folds the rest", function()
            local notice = replayed_notices({
                message_row(
                    "task",
                    "sent",
                    "\nFind it.\n\nIn lib/.\nThen tests/.\n"
                ),
            }, no_buffer)[1]

            assert.equal("Find it.", notice.title)
            assert.same({ "In lib/.", "Then tests/." }, notice.fold_body)
            assert.equal("m-task-sent", notice.id)
        end)

        it(
            "titles a message by its first sentence, without heading marks",
            function()
                local notices = replayed_notices({
                    message_row(
                        "message",
                        "sent",
                        "Do it. Then check.\n\nMore."
                    ),
                    message_row("message", "sent", "# Report: done\nbody"),
                }, no_buffer)

                assert.equal("Do it.", notices[1].title)
                assert.same(
                    { "Then check.", "", "More." },
                    notices[1].fold_body
                )
                assert.equal("Report: done", notices[2].title)
                assert.same({ "body" }, notices[2].fold_body)
            end
        )

        it(
            "folds a trailing parenthetical, and titles a bare heading mark by a placeholder",
            function()
                local notices = replayed_notices({
                    message_row(
                        "message",
                        "sent",
                        "Launched (never quote it)\nmore"
                    ),
                    message_row("message", "sent", "## \nbody"),
                }, no_buffer)

                assert.equal("Launched", notices[1].title)
                assert.same(
                    { "(never quote it)", "", "more" },
                    notices[1].fold_body
                )
                assert.equal("(message)", notices[2].title)
                assert.same({ "body" }, notices[2].fold_body)
            end
        )

        it(
            "titles a message with a summary by it, folding the whole text",
            function()
                local row =
                    message_row("task", "sent", "\nReview it.\n\nCarefully.\n")
                row.summary = "Code review"
                local notice = replayed_notices({ row }, no_buffer)[1]

                assert.equal("Code review", notice.title)
                assert.same(
                    { "Review it.", "", "Carefully." },
                    notice.fold_body
                )
            end
        )

        it("gives the other end's peer detail as the detail", function()
            local function peer_detail(session_id)
                return "detail of " .. session_id
            end
            local named = message_row("task", "received")
            named.sender_session_id = nil
            named.sender_name = "finder"
            local notices = replayed_notices({
                message_row("task", "sent"),
                message_row("task", "received"),
                named,
            }, peer_detail)

            assert.equal("detail of c1", notices[1].detail)
            assert.equal("detail of root", notices[2].detail)
            assert.equal("finder", notices[3].detail)
        end)

        describe("a launch's reply", function()
            --- Calls `replay_messages` made to `write_folded_row` and
            --- `write_notice` for `rows`.
            --- @param rows agentic.ui.ChatHistory.Message[]
            --- @param peer_detail fun(session_id: string): string
            --- @return TestSpy folded
            --- @return TestSpy notice
            local function replay(rows, peer_detail)
                local folded = spy.new(function() end)
                local notice = spy.new(function() end)
                local writer = {
                    write_folded_row = folded,
                    write_notice = notice,
                    flush_thought_run = function() end,
                }
                SessionResume.replay_messages(
                    writer --[[@as agentic.ui.MessageWriter]],
                    rows,
                    peer_detail
                )
                return folded, notice
            end

            --- @param text string
            --- @return agentic.ui.ChatHistory.SessionMessage
            local function reply(text)
                return {
                    type = "session_message",
                    message_id = "toolu_1:reply",
                    kind = "result",
                    view = "received",
                    sender_session_id = "c1",
                    recipient_session_id = "root",
                    text = text,
                    launch_reply = true,
                }
            end

            it("replays as a folded row under the result glyph", function()
                local folded, notice = replay(
                    { reply("Found it.\nIn lib/.") },
                    function()
                        return "agentic://1/subagent/finder"
                    end
                )

                assert.equal(0, notice.call_count)
                assert.same({
                    "Found it.",
                    { "agentic://1/subagent/finder", "In lib/." },
                    Glyphs.MESSAGE.result,
                }, { unpack(folded.calls[1], 2, 4) })
            end)

            it("leaves a result without the flag a notice", function()
                local row = reply("Report: done.")
                row.launch_reply = nil
                local folded, notice = replay({ row }, no_buffer)

                assert.equal(0, folded.call_count)
                assert.equal(1, notice.call_count)
            end)
        end)

        it("titles an empty or fenced message by a placeholder", function()
            local notices = replayed_notices({
                message_row("message", "sent", " \n"),
                message_row("message", "sent", "```lua\nx = 1\n```"),
            }, no_buffer)

            assert.equal("(empty message)", notices[1].title)
            assert.same({}, notices[1].fold_body)
            assert.equal("(message)", notices[2].title)
            assert.same({ "```lua", "x = 1", "```" }, notices[2].fold_body)
        end)

        it("replays thought chunks", function()
            local write_message_spy = spy.new(function() end)
            local write_chunk_spy = spy.new(function() end)
            local write_tool_spy = spy.new(function() end)
            local flush_spy = spy.new(function() end)

            local writer = {
                write_message = write_message_spy,
                write_thought_chunk = write_chunk_spy,
                write_tool_call_block = write_tool_spy,
                flush_thought_run = flush_spy,
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    { type = "thought", text = "Thinking..." },
                },
                no_buffer
            )

            assert.equal(1, write_chunk_spy.call_count)
            -- Nothing else finalizes the replayed turn, so the run would stay
            -- buffered and surface under the next prompt.
            assert.equal(1, flush_spy.call_count)
        end)

        it("replays tool calls", function()
            local write_message_spy = spy.new(function() end)
            local write_chunk_spy = spy.new(function() end)
            local write_tool_spy = spy.new(function() end)
            local flush_spy = spy.new(function() end)

            local writer = {
                write_message = write_message_spy,
                write_thought_chunk = write_chunk_spy,
                write_tool_call_block = write_tool_spy,
                flush_thought_run = flush_spy,
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    {
                        type = "tool_call",
                        tool_call_id = "t1",
                        kind = "edit",
                        argument = "file.lua",
                        status = "completed",
                    },
                },
                no_buffer
            )

            assert.equal(1, write_tool_spy.call_count)
        end)

        -- A field the record → block projection leaves out is lost on replay
        -- alone, with the saved session still holding it.
        it("replays the SKILL.md path of a skill call", function()
            local write_tool_spy = spy.new(function() end)

            local writer = {
                write_message = spy.new(function() end),
                write_thought_chunk = spy.new(function() end),
                write_tool_call_block = write_tool_spy,
                flush_thought_run = spy.new(function() end),
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    {
                        type = "tool_call",
                        tool_call_id = "t-skill",
                        kind = "Skill",
                        argument = "coding",
                        status = "completed",
                        skill_path = "/skills/coding/SKILL.md",
                    },
                },
                no_buffer
            )

            -- Called with `:`, so the block is the second recorded argument.
            assert.equal(
                "/skills/coding/SKILL.md",
                write_tool_spy.calls[1][2].skill_path
            )
        end)

        it("replays the shell of an execute call", function()
            local write_tool_spy = spy.new(function() end)

            local writer = {
                write_message = spy.new(function() end),
                write_thought_chunk = spy.new(function() end),
                write_tool_call_block = write_tool_spy,
                flush_thought_run = spy.new(function() end),
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    {
                        type = "tool_call",
                        tool_call_id = "t-exec",
                        kind = "execute",
                        argument = "ls",
                        status = "completed",
                        shell = "zsh",
                    },
                },
                no_buffer
            )

            assert.equal("zsh", write_tool_spy.calls[1][2].shell)
        end)

        it("replays a failure reason, read range and search pattern", function()
            local write_tool_spy = spy.new(function() end)

            local writer = {
                write_message = spy.new(function() end),
                write_thought_chunk = spy.new(function() end),
                write_tool_call_block = write_tool_spy,
                flush_thought_run = spy.new(function() end),
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    {
                        type = "tool_call",
                        tool_call_id = "t-1",
                        kind = "search",
                        argument = "rg foo",
                        status = "failed",
                        search_pattern = "foo",
                        read_range = { offset = 1, limit = 2 },
                        failure_reason = { "denied" },
                    },
                },
                no_buffer
            )

            local block = write_tool_spy.calls[1][2]
            assert.equal("foo", block.search_pattern)
            assert.same({ offset = 1, limit = 2 }, block.read_range)
            assert.same({ "denied" }, block.failure_reason)
        end)

        it("replays what decided a call's permission", function()
            local write_tool_spy = spy.new(function() end)

            local writer = {
                write_message = spy.new(function() end),
                write_thought_chunk = spy.new(function() end),
                write_tool_call_block = write_tool_spy,
                flush_thought_run = spy.new(function() end),
            }

            SessionResume.replay_messages(
                writer --[[@as agentic.ui.MessageWriter]],
                {
                    {
                        type = "tool_call",
                        tool_call_id = "t-grep",
                        kind = "execute",
                        argument = "grep x f > /tmp/out",
                        status = "completed",
                        causes = { { code = "read-only" }, { code = "grant" } },
                    },
                },
                no_buffer
            )

            assert.same(
                { { code = "read-only" }, { code = "grant" } },
                write_tool_spy.calls[1][2].causes
            )
        end)

        it(
            "replays a foldable search tool call without emitting marker lines",
            function()
                -- Persisted bodies never contained markers, so a clean
                -- re-render must signal foldability via the `-fold` fence
                -- suffix rather than re-inserting markers into buffer content.
                local MessageWriter = require("agentic.ui.message_writer")
                Config = require("agentic.config")
                local original_display = vim.deepcopy(Config.tool_call_display)
                Config.tool_call_display.execute_formatter = false

                local bufnr = vim.api.nvim_create_buf(false, true)
                local writer = MessageWriter:new(bufnr)
                local schedule_stub = spy.stub(vim, "schedule")

                local body = {}
                for i = 1, Config.tool_call_display.search_max_lines + 5 do
                    table.insert(body, "match " .. i)
                end

                SessionResume.replay_messages(
                    writer --[[@as agentic.ui.MessageWriter]],
                    {
                        {
                            type = "tool_call",
                            tool_call_id = "replay-search",
                            kind = "search",
                            argument = "rg foo",
                            status = "completed",
                            body = body,
                        },
                    },
                    no_buffer
                )

                local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
                for _, line in ipairs(lines) do
                    assert.are_not.equal("{{{", line)
                    assert.are_not.equal("}}}", line)
                end

                -- Foldability is encoded in the fence info string (the `-fold`
                -- suffix the writer adds), not in buffer markers or extmarks.
                local has_fold_fence = false
                for _, line in ipairs(lines) do
                    if line:match("^`+[%w]+%-fold$") then
                        has_fold_fence = true
                        break
                    end
                end
                assert.is_true(has_fold_fence)

                schedule_stub:revert()
                Config.tool_call_display = original_display
                vim.api.nvim_buf_delete(bufnr, { force = true })
            end
        )

        it("puts stored side records at their anchors", function()
            local MessageWriter = require("agentic.ui.message_writer")
            local bufnr = vim.api.nvim_create_buf(false, true)
            local writer = MessageWriter:new(bufnr)
            local schedule_stub = spy.stub(vim, "schedule")
            MiniTest.finally(function()
                schedule_stub:revert()
                vim.api.nvim_buf_delete(bufnr, { force = true })
            end)

            --- @param path string
            --- @param anchor agentic.Anchor
            --- @return agentic.SideRecord
            local function loaded(path, anchor)
                return {
                    kind = "loaded_file",
                    loaded_file = vim.tbl_extend(
                        "force",
                        { path = path },
                        anchor
                    ),
                }
            end
            --- @param id string
            --- @param extra table|nil
            --- @return agentic.ui.ChatHistory.ToolCall
            local function tool_call(id, extra)
                return vim.tbl_extend("force", {
                    type = "tool_call",
                    tool_call_id = id,
                    kind = "execute",
                    argument = "ls",
                    status = "completed",
                    body = { "output" },
                }, extra or {}) --[[@as agentic.ui.ChatHistory.ToolCall]]
            end
            --- @param text string
            --- @return agentic.ui.ChatHistory.AgentMessage
            local function agent(text)
                return {
                    type = "agent",
                    text = text .. "\n\n",
                    provider_name = "p",
                }
            end

            SessionResume.replay_messages(writer, {
                {
                    type = "user",
                    text = "go",
                    timestamp = 0,
                    provider_name = "p",
                },
                agent("intro"),
                tool_call("t1"),
                agent("after the call"),
                tool_call("c-1", { is_compaction = true }),
                agent("resumed"),
                {
                    type = "side_records",
                    records = {
                        loaded("/r/call.md", { tool_call_id = "t1" }),
                        {
                            kind = "hook",
                            hook = {
                                group = "context",
                                body = { "hook context" },
                                tool_call_id = "t1",
                            },
                        },
                        loaded("/r/prompt.md", { after_prompt = true }),
                        loaded("/r/compact.md", { after_compaction = true }),
                        loaded("/r/end.md", {}),
                    },
                },
            }, no_buffer)

            local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            --- The row of the first line holding `text`.
            --- @param text string
            --- @return integer|nil
            local function row_of(text)
                for i, line in ipairs(lines) do
                    if line:find(text, 1, true) then
                        return i
                    end
                end
            end
            assert.is_true(row_of("go") < row_of("/r/prompt.md"))
            assert.is_true(row_of("/r/prompt.md") < row_of("intro"))
            assert.is_true(row_of("intro") < row_of("/r/call.md"))
            assert.is_true(row_of("intro") < row_of("hook context"))
            assert.is_true(row_of("/r/call.md") < row_of("after the call"))
            assert.is_true(row_of("hook context") < row_of("after the call"))
            assert.is_true(row_of("after the call") < row_of("/r/compact.md"))
            assert.is_true(row_of("/r/compact.md") < row_of("resumed"))
            assert.is_true(row_of("resumed") < row_of("/r/end.md"))
        end)
    end)
end)
