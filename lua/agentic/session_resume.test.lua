--- @diagnostic disable: assign-type-mismatch
local assert = require("tests.helpers.assert")
local MiniTest = require("mini.test")
local spy = require("tests.helpers.spy")

describe("SessionResume", function()
    --- @type agentic.SessionResume
    local SessionResume
    local PiSessions
    local SessionRegistry
    local Logger
    local Config

    --- @type TestStub
    local pi_list_stub
    --- @type TestStub
    local session_registry_stub
    --- @type TestStub
    local logger_notify_stub
    --- @type TestStub
    local target_win_stub
    --- @type TestStub
    local open_session_stub
    --- What `SessionRegistry.target_win()` returns in every case.
    local TARGET_WIN = 4242

    --- @type agentic.pi.PiSessions.Info[]
    local test_sessions = {
        {
            id = "session-1",
            path = "/pi/p/session-1.jsonl",
            cwd = "/p",
            first_message = "First chat",
            modified = 1704067200,
            agent_task = false,
        },
        {
            id = "session-2",
            path = "/pi/p/session-2.jsonl",
            cwd = "/p",
            name = "Named",
            first_message = "Second chat",
            modified = 1704153600,
            agent_task = false,
        },
    }

    local function create_mock_session(opts)
        opts = opts or {}
        return {
            session_id = opts.session_id or "current-session",
            widget = {
                show = spy.new(function() end),
                show_in = spy.new(function() end),
            },
            load_acp_session = spy.new(function() end),
        }
    end

    local function setup_list_stub(sessions)
        pi_list_stub:invokes(function(_cwd, callback)
            callback(sessions or test_sessions, nil)
        end)
    end

    local original_loaded = {}
    local niled_modules = {
        "agentic.session_resume",
        "agentic.session_resume_builtin",
        "agentic.session_resume_fzf",
        "agentic.session_resume_snacks",
        "agentic.pi.pi_sessions",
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
        PiSessions = require("agentic.pi.pi_sessions")
        SessionRegistry = require("agentic.session_registry")
        Logger = require("agentic.utils.logger")
        Config = require("agentic.config")

        Config.sessions =
            { picker = "quickfix", cd_on_load = false, trash_size = 10 }

        pi_list_stub = spy.stub(PiSessions, "list")
        session_registry_stub = spy.stub(SessionRegistry, "create")
        target_win_stub = spy.stub(SessionRegistry, "target_win")
        target_win_stub:returns(TARGET_WIN)
        open_session_stub = spy.stub(SessionRegistry, "session_for_acp_id")
        open_session_stub:returns(nil)
        logger_notify_stub = spy.stub(Logger, "notify")
    end)

    after_each(function()
        pi_list_stub:revert()
        session_registry_stub:revert()
        target_win_stub:revert()
        open_session_stub:revert()
        logger_notify_stub:revert()

        for _, mod in ipairs(niled_modules) do
            package.loaded[mod] = original_loaded[mod]
        end
    end)

    describe("build_items", function()
        it("formats as date │ name, else first message", function()
            local items = SessionResume.build_items(test_sessions)
            assert.equal(2, #items)
            assert.truthy(items[1].display:match("│ First chat$"))
            assert.truthy(items[1].display:match("^%d%d%d%d%-%d%d%-%d%d"))
            assert.truthy(items[2].display:match("│ Named$"))
            assert.equal("session-1", items[1].id)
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
                    vim.tbl_extend(
                        "force",
                        test_sessions[1],
                        { cwd = case[1] }
                    ),
                }, { show_cwd = true })
                assert.truthy(
                    vim.endswith(items[1].display, "[" .. case[2] .. "]"),
                    items[1].display
                )
            end
        end)

        it("uses (no prompt) without a first message", function()
            local items = SessionResume.build_items({
                vim.tbl_extend(
                    "force",
                    test_sessions[1],
                    { first_message = "" }
                ),
            })
            assert.truthy(items[1].display:match("%(no prompt%)"))
        end)

        it("shows the first line of a multi-line message", function()
            local items = SessionResume.build_items({
                vim.tbl_extend(
                    "force",
                    test_sessions[1],
                    { first_message = "First line\nSecond line\nThird" }
                ),
            })
            assert.is_nil(items[1].display:find("\n"))
            assert.truthy(items[1].display:match("│ First line$"))
        end)

        it("appends the matched line", function()
            local items = SessionResume.build_items({
                vim.tbl_extend("force", test_sessions[1], { line = "a hit" }),
            })
            assert.truthy(items[1].display:match("│ First chat │ a hit$"))
        end)
    end)

    describe("search_item", function()
        --- A `session-summary search` row.
        --- @param fields table Overrides of the row's fields
        --- @return string
        local function row(fields)
            return vim.json.encode(vim.tbl_extend("force", {
                id = "s",
                path = "/pi/p/s.jsonl",
                cwd = "/p",
                firstMessage = "Prompt",
                modified = 1704067200,
                agentTask = false,
                line = "the hit",
            }, fields))
        end

        it("gives the item of a row, with its line", function()
            local item = SessionResume.search_item(row({}))
            --- @cast item agentic.SessionResume.PickerItem
            assert.equal("s", item.id)
            assert.equal("the hit", item.line)
            assert.truthy(item.display:match("│ Prompt │ the hit$"))
        end)

        it("shows the cwd when asked", function()
            local item = SessionResume.search_item(row({}), { show_cwd = true })
            --- @cast item agentic.SessionResume.PickerItem
            assert.truthy(item.display:match("%[/p%]$"))
        end)

        it("gives nil for a child agent's session and a bad row", function()
            assert.is_nil(SessionResume.search_item(row({ agentTask = true })))
            assert.is_nil(SessionResume.search_item("not json"))
        end)
    end)

    describe("show_picker", function()
        --- @type TestStub
        local builtin_show_stub
        --- @type TestStub
        local fzf_show_stub
        --- @type TestStub
        local snacks_show_stub
        --- @type TestStub
        local resume_stub

        before_each(function()
            builtin_show_stub =
                spy.stub(require("agentic.session_resume_builtin"), "show")
            fzf_show_stub =
                spy.stub(require("agentic.session_resume_fzf"), "show")
            snacks_show_stub =
                spy.stub(require("agentic.session_resume_snacks"), "show")
            resume_stub = spy.stub(SessionResume, "resume")
        end)

        after_each(function()
            builtin_show_stub:revert()
            fzf_show_stub:revert()
            snacks_show_stub:revert()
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
                Config.sessions.picker = "snacks"
                setup_list_stub()
                local mods = { tab = 1 }
                snacks_show_stub:invokes(function(items, on_select)
                    on_select(items[1])
                    return true
                end)

                SessionResume.show_picker({
                    mods = mods,
                    marked_id = "session-2",
                })

                local opts = snacks_show_stub.calls[1][3]
                assert.equal("session-2", opts.marked_id)
                assert.equal("local", opts.scope)
                assert.is_nil(opts.live)
                assert.equal("session-1", resume_stub.calls[1][1].id)
                assert.same({ mods = mods }, resume_stub.calls[1][2])
            end
        )

        it("passes the search mode and query to the backend", function()
            Config.sessions.picker = "snacks"
            snacks_show_stub:returns(true)

            SessionResume.show_picker({
                sessions = {},
                live = true,
                query = "needle",
            })

            local opts = snacks_show_stub.calls[1][3]
            assert.is_true(opts.live)
            assert.equal("needle", opts.query)
        end)

        it("warns and opens quickfix for a backend not installed", function()
            for _, case in ipairs({
                { "snacks", snacks_show_stub },
                { "fzf-lua", fzf_show_stub },
            }) do
                Config.sessions.picker = case[1]
                case[2]:returns(false)
                logger_notify_stub:reset()
                builtin_show_stub:reset()

                SessionResume.show_picker({ sessions = {} })

                assert.spy(case[2]).was.called(1)
                assert.equal(
                    vim.log.levels.WARN,
                    logger_notify_stub.calls[1][2]
                )
                assert.spy(builtin_show_stub).was.called(1)
            end
        end)

        it("auto takes snacks, else fzf-lua, else quickfix", function()
            -- Which backends are installed, and the calls each gets.
            local cases = {
                {
                    snacks = true,
                    fzf = true,
                    want = { snacks = 1, fzf = 0, quickfix = 0 },
                },
                {
                    snacks = false,
                    fzf = true,
                    want = { snacks = 1, fzf = 1, quickfix = 0 },
                },
                {
                    snacks = false,
                    fzf = false,
                    want = { snacks = 1, fzf = 1, quickfix = 1 },
                },
            }
            -- false stands for an unset option.
            for _, picker in ipairs({ "auto", false }) do
                for _, case in ipairs(cases) do
                    Config.sessions.picker = picker or nil
                    snacks_show_stub:returns(case.snacks)
                    fzf_show_stub:returns(case.fzf)
                    for _, stub in ipairs({
                        snacks_show_stub,
                        fzf_show_stub,
                        builtin_show_stub,
                    }) do
                        stub:reset()
                    end

                    SessionResume.show_picker({ sessions = {} })

                    local shown = {
                        snacks = snacks_show_stub.call_count,
                        fzf = fzf_show_stub.call_count,
                        quickfix = builtin_show_stub.call_count,
                    }
                    assert.same(case.want, shown)
                end
            end
            assert.spy(logger_notify_stub).was.called(0)
        end)
    end)

    describe("delete", function()
        local Trash = require("agentic.utils.trash")
        local original_dir = Trash.DIR
        --- @type string
        local root

        before_each(function()
            root = vim.fn.tempname()
            vim.fn.mkdir(root, "p")
            Trash.DIR = root .. "/trash"
        end)

        after_each(function()
            Trash.DIR = original_dir
            vim.fs.rm(root, { recursive = true, force = true })
        end)

        --- A picker item of a session saved at a new file.
        --- @return agentic.SessionResume.PickerItem
        local function saved_item()
            local path = root .. "/s.jsonl"
            vim.fn.writefile({ "{}" }, path)
            return SessionResume.build_items({
                vim.tbl_extend("force", test_sessions[1], { path = path }),
            })[1]
        end

        it("moves a closed session's file to the trash", function()
            local item = saved_item()

            local ok, err = SessionResume.delete(item)

            assert.is_true(ok)
            assert.is_nil(err)
            assert.is_nil(vim.uv.fs_stat(item.path))
            assert.equal(item.path, Trash.list()[1].original)
            assert.spy(logger_notify_stub).was.called(0)
        end)

        it("refuses a session that a chat holds", function()
            local item = saved_item()
            open_session_stub:returns(create_mock_session())

            local ok, err = SessionResume.delete(item)

            assert.is_false(ok)
            assert.equal(SessionResume.OPEN_DELETE_ERROR, err)
            assert.is_not_nil(vim.uv.fs_stat(item.path))
        end)
    end)

    describe("recover", function()
        local Trash = require("agentic.utils.trash")
        local original_dir = Trash.DIR
        --- @type string
        local root

        --- Trash a new session file of `id`, and give its path.
        --- @param id string
        --- @return string
        local function trash_session(id)
            local path = string.format("%s/2026-01-01T00_%s.jsonl", root, id)
            vim.fn.writefile({ "{}" }, path)
            Trash.put(path, 10)
            return path
        end

        before_each(function()
            root = vim.fn.tempname()
            vim.fn.mkdir(root, "p")
            Trash.DIR = root .. "/trash"
        end)

        after_each(function()
            Trash.DIR = original_dir
            vim.fs.rm(root, { recursive = true, force = true })
        end)

        it("restores the newest trashed session", function()
            local older = trash_session("aaa")
            local newer = trash_session("bbb")

            SessionResume.recover(nil)

            assert.is_not_nil(vim.uv.fs_stat(newer))
            assert.is_nil(vim.uv.fs_stat(older))
            assert.truthy(logger_notify_stub.calls[1][1]:find("bbb", 1, true))
        end)

        it("restores the session an id prefix matches", function()
            local older = trash_session("aaa-1")
            trash_session("bbb-1")

            SessionResume.recover("aa")

            assert.is_not_nil(vim.uv.fs_stat(older))
            assert.equal(1, #Trash.list())
        end)

        it("notifies an error when nothing matches", function()
            trash_session("aaa")

            SessionResume.recover("zz")

            assert.equal(vim.log.levels.ERROR, logger_notify_stub.calls[1][2])
            assert.equal(1, #Trash.list())
        end)

        it("gives the ids in the trash, newest first", function()
            trash_session("aaa")
            trash_session("bbb")

            assert.same({ "bbb", "aaa" }, SessionResume.trashed_ids())
        end)
    end)

    describe("resume", function()
        it("shows an open session and creates nothing", function()
            local open_session = create_mock_session()
            open_session_stub:returns(open_session)
            local mods = { tab = 1 }

            local shown = SessionResume.resume(
                { id = "sid-x" },
                { mods = mods }
            )

            local call = open_session.widget.show.calls[1]
            assert.equal(open_session.widget, call[1])
            assert.equal("function", type(call[2]))
            assert.equal(TARGET_WIN, call[3])
            assert.spy(session_registry_stub).was.called(0)
            assert.equal(open_session, shown)
        end)

        it("shows the chat in the given window, ignoring mods", function()
            local open_session = create_mock_session()
            open_session_stub:returns(open_session)
            local winid = vim.api.nvim_get_current_win()

            SessionResume.resume(
                { id = "sid-x" },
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

            local shown = SessionResume.resume(
                { id = "sid-x", cwd = "/p", path = "/pi/p/sid-x.jsonl" },
                { mods = mods }
            )

            assert.equal(session, shown)
            assert.spy(session_registry_stub).was.called(1)
            assert.same(
                { session, "sid-x", "/p", "/pi/p/sid-x.jsonl", n = 4 },
                session.load_acp_session.calls[1]
            )
            assert.equal("function", type(session.widget.show.calls[1][2]))
            assert.equal(TARGET_WIN, session.widget.show.calls[1][3])
        end)

        it("changes directory to the session cwd with cd_on_load", function()
            Config.sessions.cd_on_load = true
            session_registry_stub:returns(create_mock_session())
            local before = vim.fn.getcwd()
            local dir = vim.fn.tempname()
            vim.fn.mkdir(dir, "p")
            MiniTest.finally(function()
                vim.api.nvim_set_current_dir(before)
            end)

            SessionResume.resume({ id = "sid-x", cwd = dir })

            assert.equal(
                vim.uv.fs_realpath(dir),
                vim.uv.fs_realpath(vim.fn.getcwd())
            )
        end)
    end)

    describe("resume_id", function()
        --- @type TestStub
        local resume_stub

        before_each(function()
            resume_stub = spy.stub(SessionResume, "resume")
        end)

        after_each(function()
            resume_stub:revert()
        end)

        it("resumes the saved session in its cwd, from its file", function()
            setup_list_stub()
            local opts = { mods = { tab = 1 } }

            SessionResume.resume_id("session-2", opts)

            assert.is_nil(pi_list_stub.calls[1][1])
            assert.same({
                {
                    id = "session-2",
                    cwd = "/p",
                    path = "/pi/p/session-2.jsonl",
                },
                opts,
                n = 2,
            }, resume_stub.calls[1])
        end)

        it("shows an open session without listing", function()
            open_session_stub:returns(create_mock_session())

            SessionResume.resume_id("sid-open")

            assert.spy(pi_list_stub).was.called(0)
            assert.same({ id = "sid-open" }, resume_stub.calls[1][1])
        end)

        it("notifies an error for an id no saved session has", function()
            setup_list_stub()

            SessionResume.resume_id("session")

            assert.spy(resume_stub).was.called(0)
            assert.equal(vim.log.levels.ERROR, logger_notify_stub.calls[1][2])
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

            assert.same({
                {
                    id = "session-1",
                    cwd = "/p",
                    path = "/pi/p/session-1.jsonl",
                },
                { mods = mods },
                n = 2,
            }, resume_stub.calls[1])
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
        it("lists the sessions of the editor cwd, or of all", function()
            setup_list_stub()

            SessionResume.list("local", function() end)
            SessionResume.list("all", function() end)

            assert.equal(vim.fn.getcwd(), pi_list_stub.calls[1][1])
            assert.is_nil(pi_list_stub.calls[2][1])
        end)

        it("warns and gives none when pi cannot list", function()
            pi_list_stub:invokes(function(_cwd, callback)
                callback(nil, "boom")
            end)
            local listed

            SessionResume.list("local", function(sessions)
                listed = sessions
            end)

            assert.same({}, listed)
            assert.spy(logger_notify_stub).was.called(1)
        end)

        it("leaves out the chats of child agents", function()
            local child = vim.tbl_extend(
                "force",
                test_sessions[1],
                { id = "child", agent_task = true }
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
        it("matches the session of a child agent by id prefix", function()
            local child = vim.tbl_extend(
                "force",
                test_sessions[1],
                { id = "child", agent_task = true }
            )
            setup_list_stub({ child, test_sessions[1] })
            local matches

            SessionResume.find("chi", function(found)
                matches = found
            end)

            assert.same({ child }, matches)
            assert.is_nil(pi_list_stub.calls[1][1])
        end)
    end)
end)
