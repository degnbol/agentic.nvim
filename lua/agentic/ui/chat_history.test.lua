local MiniTest = require("mini.test")
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

local TEST_CWD = "/test/project"

describe("ChatHistory", function()
    --- @type agentic.ui.ChatHistory
    local ChatHistory
    --- @type agentic.utils.FileSystem
    local FileSystem
    local original_storage_path
    --- @type TestStub|nil
    local cwd_stub
    --- @type TestStub
    local mkdirp_stub
    --- @type TestStub
    local write_file_stub
    --- @type TestStub
    local read_from_disk_stub
    --- @type table<string, string>
    local mock_files

    before_each(function()
        package.loaded["agentic.ui.chat_history"] = nil

        mock_files = {}

        FileSystem = require("agentic.utils.file_system")

        mkdirp_stub = spy.stub(FileSystem, "mkdirp")
        mkdirp_stub:returns(true)

        write_file_stub = spy.stub(FileSystem, "write_file")
        write_file_stub:invokes(function(path, content, callback)
            mock_files[path] = content
            callback(nil)
        end)

        read_from_disk_stub = spy.stub(FileSystem, "read_from_disk")
        read_from_disk_stub:invokes(function(path)
            local content = mock_files[path]
            if not content then
                return nil, "No such file: " .. path
            end
            return vim.split(content, "\n"), nil
        end)

        local Config = require("agentic.config")
        original_storage_path = Config.sessions.storage_path
        Config.sessions.storage_path = "/test/storage"

        ChatHistory = require("agentic.ui.chat_history")
    end)

    after_each(function()
        if cwd_stub then
            cwd_stub:revert()
            cwd_stub = nil
        end
        mkdirp_stub:revert()
        write_file_stub:revert()
        read_from_disk_stub:revert()
        local Config = require("agentic.config")
        Config.sessions.storage_path = original_storage_path
        package.loaded["agentic.ui.chat_history"] = nil
    end)

    --- Make the process cwd `/other`, so a case can show that no path
    --- comes from it.
    local function stub_process_cwd()
        cwd_stub = spy.stub(vim.uv, "cwd")
        cwd_stub:returns("/other")
    end

    --- Make writes and reads use the disk, in a fresh storage folder.
    local function use_disk()
        require("agentic.config").sessions.storage_path = vim.fn.tempname()
        write_file_stub:invokes(function(path, content, callback)
            vim.fn.mkdir(vim.fs.dirname(path), "p")
            vim.fn.writefile(vim.split(content, "\n"), path)
            callback(nil)
        end)
        read_from_disk_stub:revert()
    end

    --- @param chat_id string
    --- @return agentic.ui.ChatHistory
    local function history_with_id(chat_id)
        return ChatHistory:new(chat_id)
    end

    describe("get_project_folder", function()
        it("normalizes paths and appends hash suffix", function()
            local test_cases = {
                {
                    path = "/Users/me/projects/myapp",
                    pattern = "Users_me_projects_myapp",
                },
                {
                    path = "/Users/my user/my projects",
                    pattern = "my_user.*my_projects",
                },
                {
                    path = "C:\\Users\\me\\projects",
                    pattern = "C_.*Users_me_projects",
                },
            }

            for _, tc in ipairs(test_cases) do
                local folder = ChatHistory.get_project_folder(tc.path)

                assert.truthy(folder:match(tc.pattern))
                assert.is_nil(folder:match("^_"))

                local hash = folder:match("_(%x+)$")
                assert.is_not_nil(hash)
                assert.equal(8, #hash)
            end
        end)

        it("produces unique hashes for different paths", function()
            assert.are_not.equal(
                ChatHistory.get_project_folder("/path/one"),
                ChatHistory.get_project_folder("/path/two")
            )
        end)

        it("does not depend on the process cwd", function()
            local before = ChatHistory.get_project_folder(TEST_CWD)
            stub_process_cwd()
            assert.equal(before, ChatHistory.get_project_folder(TEST_CWD))
        end)
    end)

    describe("chat ids", function()
        before_each(use_disk)

        --- @type TestStub|nil
        local random_stub
        after_each(function()
            if random_stub then
                random_stub:revert()
                random_stub = nil
            end
        end)

        it("are 8 lowercase hex digits, different per history", function()
            local a, b = ChatHistory:new(), ChatHistory:new()
            assert.truthy(a.chat_id:match("^[0-9a-f]+$"))
            assert.equal(8, #a.chat_id)
            assert.are_not.equal(a.chat_id, b.chat_id)
        end)

        it("skip an id a saved file has", function()
            assert.is_nil(history_with_id("abcdef01"):save(TEST_CWD))
            local draws = { "\171\205\239\001", "\018\052\086\120" }
            random_stub = spy.stub(vim.uv, "random")
            random_stub:invokes(function()
                return table.remove(draws, 1)
            end)

            assert.equal("12345678", ChatHistory.new_chat_id())
        end)

        it("raise an error when every draw is taken", function()
            local find_stub = spy.stub(ChatHistory, "find_files")
            find_stub:returns({ "/saved/x.json" })
            local ok = pcall(ChatHistory.new_chat_id)
            find_stub:revert()

            assert.is_false(ok)
            assert.equal(10, find_stub.call_count)
        end)

        it("are kept as given", function()
            assert.equal("chat-1", ChatHistory:new("chat-1").chat_id)
        end)
    end)

    describe("get_file_path", function()
        it("combines storage_path, project_folder, and chat_id.json", function()
            local path = ChatHistory.get_file_path("session-abc", TEST_CWD)
            local project_folder = ChatHistory.get_project_folder(TEST_CWD)

            assert.truthy(path:match("^" .. vim.pesc("/test/storage")))
            assert.truthy(path:find(project_folder, 1, true))
            assert.truthy(path:match("session%-abc%.json$"))
        end)
    end)

    describe("find_files", function()
        before_each(use_disk)

        it("find_files lists every copy, newest first", function()
            assert.is_nil(history_with_id("sid-m"):save("/project/a"))
            assert.is_nil(history_with_id("sid-m"):save("/project/b"))
            assert.is_nil(history_with_id("sid-m"):save("/project/c"))
            local times = { ["/project/a"] = 2000, ["/project/b"] = 3000 }
            times["/project/c"] = 1000
            for cwd, t in pairs(times) do
                vim.uv.fs_utime(ChatHistory.get_file_path("sid-m", cwd), t, t)
            end

            assert.same(
                vim.tbl_map(function(cwd)
                    return ChatHistory.get_file_path("sid-m", cwd)
                end, { "/project/b", "/project/a", "/project/c" }),
                ChatHistory.find_files("sid-m")
            )
        end)

        it("finds the file in another project folder", function()
            assert.is_nil(history_with_id("sid-a"):save("/project/a"))

            assert.equal(
                ChatHistory.get_file_path("sid-a", "/project/a"),
                ChatHistory.find_files("sid-a")[1]
            )
        end)

        for _, aged in ipairs({ "/project/a", "/project/b" }) do
            it(
                "returns the newest file when two folders hold the id, "
                    .. aged
                    .. " older",
                function()
                    assert.is_nil(history_with_id("sid-2"):save("/project/a"))
                    assert.is_nil(history_with_id("sid-2"):save("/project/b"))
                    vim.uv.fs_utime(
                        ChatHistory.get_file_path("sid-2", aged),
                        1000,
                        1000
                    )
                    local newer = aged == "/project/a" and "/project/b"
                        or "/project/a"

                    assert.equal(
                        ChatHistory.get_file_path("sid-2", newer),
                        ChatHistory.find_files("sid-2")[1]
                    )
                end
            )
        end

        it("breaks a same-second tie by nanoseconds", function()
            assert.is_nil(history_with_id("sid-3"):save("/project/a"))
            assert.is_nil(history_with_id("sid-3"):save("/project/b"))
            vim.uv.fs_utime(
                ChatHistory.get_file_path("sid-3", "/project/a"),
                1000.2,
                1000.2
            )
            vim.uv.fs_utime(
                ChatHistory.get_file_path("sid-3", "/project/b"),
                1000.1,
                1000.1
            )

            assert.equal(
                ChatHistory.get_file_path("sid-3", "/project/a"),
                ChatHistory.find_files("sid-3")[1]
            )
        end)

        it("returns nil for an unknown id", function()
            assert.is_nil(history_with_id("sid-k"):save("/project/a"))
            assert.is_nil(ChatHistory.find_files("sid-unknown")[1])
        end)
    end)

    describe("read_saved", function()
        --- @type TestStub
        local notify_stub

        before_each(function()
            use_disk()
            notify_stub = spy.stub(require("agentic.utils.logger"), "notify")
        end)

        after_each(function()
            notify_stub:revert()
        end)

        it("gives nil and no warning without a file", function()
            assert.is_nil(ChatHistory.read_saved("sid-none"))
            assert.spy(notify_stub).was.called(0)
        end)

        it("decodes the newer of two files", function()
            local older = history_with_id("sid-r")
            older.model = "older"
            assert.is_nil(older:save("/project/a"))
            local newer = history_with_id("sid-r")
            newer.model = "newer"
            assert.is_nil(newer:save("/project/b"))
            local path_a = ChatHistory.get_file_path("sid-r", "/project/a")
            vim.uv.fs_utime(path_a, 1000, 1000)

            local data = ChatHistory.read_saved("sid-r")

            assert.equal("newer", data and data.model)
        end)

        it("gives nil and one warning for an undecodable file", function()
            assert.is_nil(history_with_id("sid-bad"):save(TEST_CWD))
            vim.fn.writefile(
                { "not json {{{" },
                ChatHistory.get_file_path("sid-bad", TEST_CWD)
            )

            assert.is_nil(ChatHistory.read_saved("sid-bad"))
            assert.spy(notify_stub).was.called(1)
            assert.equal(vim.log.levels.WARN, notify_stub.calls[1][2])
        end)
    end)

    describe("match_sessions", function()
        --- @param id string The chat id
        --- @param first_prompt string
        --- @param session_id string|nil The ACP id. Default: `id`
        --- @return agentic.ui.ChatHistory.SessionMeta
        local function meta(id, first_prompt, session_id)
            return {
                chat_id = id,
                session_id = session_id or id,
                first_prompt = first_prompt,
                timestamp = 0,
                file_path = id,
            }
        end

        local function ids(sessions)
            return vim.tbl_map(function(s)
                return s.chat_id
            end, sessions)
        end

        local sessions = {
            meta("abc-1", "Fix bug"),
            meta("abd-2", "abc"),
            meta("abc-3", "Other"),
            meta("xyz-4", "fix BUG"),
            meta("chat-5", "Switched", "acp-5"),
        }

        it("matches a prefix of the ACP id", function()
            assert.same(
                { "chat-5" },
                ids(ChatHistory.match_sessions(sessions, "acp"))
            )
        end)

        it("matches one id prefix", function()
            assert.same(
                { "abd-2" },
                ids(ChatHistory.match_sessions(sessions, "abd"))
            )
        end)

        it("matches several id prefixes in order", function()
            assert.same(
                { "abc-1", "abc-3" },
                ids(ChatHistory.match_sessions(sessions, "abc"))
            )
        end)

        it("matches no first prompt", function()
            assert.same({}, ChatHistory.match_sessions(sessions, "Fix bug"))
        end)

        it("matches nothing", function()
            assert.same({}, ChatHistory.match_sessions(sessions, "nope"))
        end)
    end)

    describe("list_all_sessions", function()
        before_each(use_disk)

        it("keeps one row per id, the file with the newer mtime", function()
            --- @param cwd string
            --- @param last_activity integer
            --- @param mtime integer
            local function write(cwd, last_activity, mtime)
                local path = ChatHistory.get_file_path("sid-d", cwd)
                vim.fn.mkdir(vim.fs.dirname(path), "p")
                vim.fn.writefile({
                    vim.json.encode({
                        session_id = "sid-d",
                        title = cwd,
                        timestamp = 0,
                        last_activity = last_activity,
                        cwd = cwd,
                        messages = {},
                    }),
                }, path)
                vim.uv.fs_utime(path, mtime, mtime)
            end
            write("/project/a", 9000, 1000)
            write("/project/b", 10, 2000)
            assert.is_nil(history_with_id("sid-other"):save("/project/a"))

            local sessions = {} --- @type agentic.ui.ChatHistory.SessionMeta[]
            ChatHistory.list_all_sessions(function(result)
                sessions = result
            end)

            local rows = vim.tbl_filter(function(s)
                return s.chat_id == "sid-d"
            end, sessions)
            assert.equal(1, #rows)
            assert.equal(
                ChatHistory.get_file_path("sid-d", "/project/b"),
                rows[1].file_path
            )
            assert.equal(2, #sessions)
        end)
    end)

    describe("overview files", function()
        --- @type TestSpy
        local read_json_spy
        --- @type TestStub
        local notify_stub

        before_each(function()
            use_disk()
            read_json_spy = spy.on(FileSystem, "read_json")
            notify_stub = spy.stub(require("agentic.utils.logger"), "notify")
        end)

        after_each(function()
            read_json_spy:revert()
            notify_stub:revert()
        end)

        --- @return agentic.ui.ChatHistory.SessionMeta[]
        local function list()
            local sessions = {} --- @type agentic.ui.ChatHistory.SessionMeta[]
            ChatHistory.list_all_sessions(function(result)
                sessions = result
            end)
            return sessions
        end

        --- The paths `FileSystem.read_json` read since the last reset.
        --- @return string[]
        local function read_paths()
            return vim.tbl_map(function(call)
                return call[1]
            end, read_json_spy.calls)
        end

        --- A saved history `sid-o` in `TEST_CWD` with one prompt.
        --- @return string file_path
        local function save_one()
            local history = history_with_id("sid-o")
            history.provider = "pi"
            history.model = "m-1"
            history:add_message({
                type = "user",
                text = "Overview",
                timestamp = 1,
                provider_name = "pi",
            })
            assert.is_nil(history:save(TEST_CWD))
            return ChatHistory.get_file_path("sid-o", TEST_CWD)
        end

        it("save writes the overview of the session file", function()
            local path = save_one()
            local stat = vim.uv.fs_stat(path) --[[@as uv.fs_stat.result]]

            local overview =
                FileSystem.read_json(ChatHistory.overview_path(path))

            assert.equal("Overview", overview.first_prompt)
            assert.is_nil(overview.title)
            assert.equal(1, overview.prompt_count)
            assert.equal("m-1", overview.model)
            assert.same({
                mtime_sec = stat.mtime.sec,
                mtime_nsec = stat.mtime.nsec,
                size = stat.size,
            }, overview.source)
        end)

        it("lists current overviews without reading a session file", function()
            local path = save_one()

            local listed = list()

            assert.same({ ChatHistory.overview_path(path) }, read_paths())
            vim.fn.delete(ChatHistory.overview_path(path))
            assert.same(list(), listed)
            assert.equal("Overview", listed[1].first_prompt)
            assert.equal(1, listed[1].prompt_count)
            assert.equal(path, listed[1].file_path)
            assert.equal("sid-o", listed[1].chat_id)
        end)

        it("rebuilds an overview whose fingerprint differs", function()
            local path = save_one()
            local data =
                vim.json.decode(table.concat(vim.fn.readfile(path), "\n"))
            data.messages[1].text = "Changed elsewhere"
            vim.fn.writefile({ vim.json.encode(data) }, path)

            assert.equal("Changed elsewhere", list()[1].first_prompt)
            read_json_spy:reset()
            assert.equal("Changed elsewhere", list()[1].first_prompt)
            assert.same({ ChatHistory.overview_path(path) }, read_paths())
        end)

        it("rebuilds an overview whose source differs only in mtime", function()
            local path = save_one()
            vim.uv.fs_utime(path, 1000.5, 1000.5)

            list()

            assert.same({ ChatHistory.overview_path(path), path }, read_paths())
        end)

        it("rebuilds an overview written without the first prompt", function()
            local path = save_one()
            local overview_path = ChatHistory.overview_path(path)
            local overview = FileSystem.read_json(overview_path)
            overview.first_prompt = nil
            overview.title = "Old title"
            vim.fn.writefile({ vim.json.encode(overview) }, overview_path)

            assert.equal("Overview", list()[1].first_prompt)
        end)

        it("rebuilds an undecodable overview without a warning", function()
            local path = save_one()
            vim.fn.writefile(
                { "not json {{{" },
                ChatHistory.overview_path(path)
            )

            assert.equal("Overview", list()[1].first_prompt)
            assert.spy(notify_stub).was.called(0)
            read_json_spy:reset()
            list()
            assert.same({ ChatHistory.overview_path(path) }, read_paths())
        end)

        it(
            "backfills a file saved without an overview, with fallbacks",
            function()
                local path = ChatHistory.get_file_path("sid-legacy", TEST_CWD)
                vim.fn.mkdir(vim.fs.dirname(path), "p")
                vim.fn.writefile({ vim.json.encode({ messages = {} }) }, path)

                local row = list()[1]

                assert.is_nil(row.first_prompt)
                assert.equal(0, row.timestamp)
                assert.equal(0, row.prompt_count)
                assert.equal("sid-legacy", row.session_id)
                assert.equal(
                    1,
                    vim.fn.filereadable(ChatHistory.overview_path(path))
                )
            end
        )

        it("remove_file removes the session file and its overview", function()
            local path = save_one()

            assert.is_true(ChatHistory.remove_file(path))

            assert.equal(0, vim.fn.filereadable(path))
            assert.equal(
                0,
                vim.fn.filereadable(ChatHistory.overview_path(path))
            )
        end)

        it("remove_file takes a missing overview as no error", function()
            local path = save_one()
            vim.fn.delete(ChatHistory.overview_path(path))

            assert.is_true(ChatHistory.remove_file(path))
            assert.equal(0, vim.fn.filereadable(path))
        end)
    end)

    --- A history holding `messages` as its main chat's.
    --- @param messages agentic.ui.ChatHistory.Message[]
    --- @return agentic.ui.ChatHistory
    local function history_of(messages)
        local history = ChatHistory:new()
        history.messages = messages
        return history
    end

    describe("prepend_history_messages", function()
        --- @param subagent agentic.ui.MessageWriter.SubagentInfo
        --- @return string text
        local function prepended(subagent)
            local prompt = {}
            history_of({
                {
                    type = "tool_call",
                    tool_call_id = "child-1",
                    kind = "SubAgent",
                    status = "completed",
                    argument = "agentic://1/subagent/map-UI-child-1",
                    body = { "Find the files." },
                    subagent = subagent,
                },
            }):prepend_history_messages(prompt)
            return prompt[1].text
        end

        it("skips a synthetic prompt and a system message", function()
            local prompt = {}
            history_of({
                {
                    type = "system_message",
                    text = "Host.",
                    update = false,
                    tools_added = {},
                    tools_removed = {},
                },
                {
                    type = "user",
                    text = "go",
                    timestamp = 0,
                    provider_name = "p",
                },
                {
                    type = "user",
                    text = "continue",
                    timestamp = 0,
                    provider_name = "p",
                    synthetic = true,
                },
            }):prepend_history_messages(prompt)
            assert.same({ { type = "text", text = "User: go" } }, prompt)
        end)

        it("writes an agent note with its kind and sender", function()
            local prompt = {}
            history_of({
                {
                    type = "agent_note",
                    customType = "agent-report",
                    from = "p-2",
                    text = "done",
                },
                {
                    type = "agent_note",
                    customType = "agent-message",
                    from = "p-1",
                    text = "hi",
                },
            }):prepend_history_messages(prompt)
            assert.same({
                { type = "text", text = "Report from agent p-2:\ndone" },
                { type = "text", text = "Message from agent p-1:\nhi" },
            }, prompt)
        end)

        it("names an authored prompt by its author", function()
            local prompt = {}
            history_of({
                {
                    type = "user",
                    text = "check this",
                    timestamp = 0,
                    provider_name = "p",
                    author = "agent",
                },
            }):prepend_history_messages(prompt)
            assert.same(
                { { type = "text", text = "Agent: check this" } },
                prompt
            )
        end)

        it("sends nothing for side records", function()
            local prompt = {}
            history_of({
                {
                    type = "side_records",
                    records = {
                        {
                            kind = "hook",
                            hook = { group = "context", body = { "ctx" } },
                        },
                    },
                },
            }):prepend_history_messages(prompt)
            assert.same({}, prompt)
        end)

        it("writes the range of a read", function()
            local prompt = {}
            history_of({
                {
                    type = "tool_call",
                    tool_call_id = "tc-read",
                    kind = "read",
                    status = "completed",
                    argument = "/tmp/f.lua",
                    read_range = { offset = 10, limit = 5 },
                },
            }):prepend_history_messages(prompt)
            assert.equal(
                "Tool call (read): /tmp/f.lua (10 - 14)",
                prompt[1].text
            )
        end)

        it("writes a rejection line in place of the body", function()
            local prompt = {}
            history_of({
                {
                    type = "tool_call",
                    tool_call_id = "tc-rm",
                    kind = "execute",
                    status = "failed",
                    argument = "rm -rf build",
                    body = { "Permission denied: no" },
                    causes = { { code = "prompt-reject" } },
                    rejection = "the user rejected it",
                },
            }):prepend_history_messages(prompt)
            assert.equal(
                "Tool call (execute): rm -rf build\nResult: the user rejected it",
                prompt[1].text
            )
        end)

        it("writes the open range of a read", function()
            local prompt = {}
            history_of({
                {
                    type = "tool_call",
                    tool_call_id = "tc-read",
                    kind = "read",
                    status = "completed",
                    argument = "/tmp/f.lua",
                    read_range = { offset = 10 },
                },
            }):prepend_history_messages(prompt)
            assert.equal(
                "Tool call (read): /tmp/f.lua (10 - …)",
                prompt[1].text
            )
        end)

        it("renders a subagent block as type, name and status", function()
            assert.equal(
                'Subagent Explore "map UI": completed',
                prepended({
                    label = "map UI",
                    agent_type = "Explore",
                    mode = "blocking",
                    confirmed = true,
                })
            )
        end)

        it("renders a subagent block without a type", function()
            assert.equal(
                'Subagent "map UI": completed',
                prepended({
                    label = "map UI",
                    mode = "background",
                    confirmed = false,
                })
            )
        end)

        it("renders both views of a message, naming the peer", function()
            local prompt = {}
            history_of({
                {
                    type = "tool_call",
                    tool_call_id = "child-1",
                    kind = "SubAgent",
                    status = "completed",
                    subagent = {
                        label = "map UI",
                        mode = "blocking",
                        confirmed = true,
                    },
                },
                {
                    type = "session_message",
                    message_id = "toolu_1",
                    kind = "task",
                    view = "sent",
                    sender_session_id = "root",
                    recipient_session_id = "child-1",
                    text = "Map the UI.",
                },
                {
                    type = "session_message",
                    message_id = "toolu_1:reply",
                    kind = "result",
                    view = "received",
                    sender_session_id = "child-1",
                    recipient_session_id = "root",
                    text = "Found it.\nIn lib/.",
                },
                { type = "subagent_end", state = "completed" },
            }):prepend_history_messages(prompt)

            assert.same(
                {
                    "Task sent to map UI:\nMap the UI.",
                    "Result received from map UI:\nFound it.\nIn lib/.",
                },
                vim.list_slice(
                    vim.tbl_map(function(p)
                        return p.text
                    end, prompt),
                    2
                )
            )
        end)

        it("names a sender outside the conversation by its name", function()
            local prompt = {}
            history_of({
                {
                    type = "session_message",
                    message_id = "m-1",
                    kind = "message",
                    view = "received",
                    sender_name = "agentic-nvim-45",
                    text = "Please rebase.",
                },
            }):prepend_history_messages(prompt)

            assert.equal(
                "Message received from agentic-nvim-45:\nPlease rebase.",
                prompt[1].text
            )
        end)
    end)

    describe("session_label", function()
        --- @return agentic.ui.ChatHistory
        local function history()
            local h = ChatHistory:new()
            for _, id in ipairs({ "child-1", "child-2" }) do
                h:add_message({
                    type = "tool_call",
                    tool_call_id = id,
                    kind = "SubAgent",
                    status = "completed",
                    subagent = {
                        label = "map " .. id,
                        mode = "blocking",
                        confirmed = true,
                    },
                })
            end
            return h
        end

        it("gives a subagent's block label", function()
            assert.equal("map child-1", history():session_label("child-1"))
            assert.equal("map child-2", history():session_label("child-2"))
        end)

        it("gives main agent for any other session", function()
            assert.equal("main agent", history():session_label("root"))
            assert.equal("main agent", history():session_label(nil))
        end)
    end)

    describe("from_data", function()
        it("drops subagent_event rows and the subagent fields", function()
            -- A file from before the row type was replaced.
            local data = vim.json.decode([[{
                "session_id": "s", "title": "", "timestamp": 0,
                "messages": [
                    { "type": "subagent_event", "kind": "sent", "title": "To x" },
                    { "type": "user", "text": "hi", "timestamp": 0, "provider_name": "p" }
                ],
                "subagent_messages": [
                    { "type": "agent", "text": "sub", "provider_name": "p", "agent_key": "t1" }
                ],
                "subagents": { "child-1": { "task_id": "t1" } }
            }]])
            local history = ChatHistory.from_data(data, "s")

            assert.same(
                { "user" },
                vim.tbl_map(function(m)
                    return m.type
                end, history.messages)
            )
            assert.is_nil(rawget(history, "subagent_messages"))
            assert.is_nil(rawget(history, "subagents"))
        end)

        it("takes the chat id given and the file's ACP id", function()
            local history = ChatHistory.from_data({
                session_id = "acp-2",
                title = "",
                timestamp = 0,
                messages = {},
            }, "chat-1")

            assert.equal("chat-1", history.chat_id)
            assert.equal("acp-2", history.session_id)
        end)

        describe("side records", function()
            local notify_stub

            before_each(function()
                local Logger = require("agentic.utils.logger")
                notify_stub = spy.stub(Logger, "notify")
            end)

            after_each(function()
                notify_stub:revert()
            end)

            --- A history read from a file holding `messages`.
            --- @param messages table[]
            --- @return agentic.ui.ChatHistory
            local function from_messages(messages)
                return ChatHistory.from_data({
                    session_id = "s",
                    title = "",
                    timestamp = 0,
                    messages = messages,
                }, "s")
            end

            it("drops unknown kinds with one notification", function()
                local hook = {
                    kind = "hook",
                    hook = { group = "context", body = { "ctx" } },
                }
                local history = from_messages({
                    {
                        type = "side_records",
                        records = { { kind = "future" }, hook },
                    },
                    {
                        type = "side_records",
                        records = { { kind = "future" }, { kind = "later" } },
                    },
                })

                assert.same({
                    { type = "side_records", records = { hook } },
                    { type = "side_records", records = {} },
                }, history.messages)
                assert.equal(1, notify_stub.call_count)
                assert.truthy(
                    notify_stub.calls[1][1]:find("future, later", 1, true)
                )
            end)

            it("notifies nothing when every kind is known", function()
                from_messages({
                    {
                        type = "side_records",
                        records = {
                            {
                                kind = "loaded_file",
                                loaded_file = { path = "/a" },
                            },
                        },
                    },
                })

                assert.equal(0, notify_stub.call_count)
            end)
        end)
    end)

    describe("truncate_from", function()
        --- @return agentic.ui.ChatHistory.UserMessage
        local function user(text)
            return {
                type = "user",
                text = text,
                timestamp = 0,
                provider_name = "p",
            }
        end

        it("removes the message and all after it", function()
            local history = ChatHistory:new()
            local first, second = user("a"), user("b")
            history:add_message(first)
            history:add_message(second)
            history:add_message({
                type = "agent",
                text = "x",
                provider_name = "p",
            })
            history.dirty = false

            assert.is_true(history:truncate_from(second))
            assert.same({ first }, history.messages)
            assert.is_true(history.dirty)
        end)

        it("returns false for a message not in the history", function()
            local history = ChatHistory:new()
            history:add_message(user("a"))

            assert.is_false(history:truncate_from(user("a")))
            assert.equal(1, #history.messages)
        end)
    end)

    describe("has_prompt", function()
        it("is false for a history of side records only", function()
            local history = ChatHistory:new()
            history:add_message({ type = "side_records", records = {} })

            assert.is_false(history:has_prompt())
        end)

        it("is false for a synthetic prompt", function()
            local history = ChatHistory:new()
            history:add_message({
                type = "user",
                text = "continue",
                timestamp = 0,
                provider_name = "p",
                synthetic = true,
            })

            assert.is_false(history:has_prompt())
        end)

        it("is true for a prompt the user sent", function()
            local history = ChatHistory:new()
            history:add_message({
                type = "user",
                text = "go",
                timestamp = 0,
                provider_name = "p",
            })

            assert.is_true(history:has_prompt())
        end)
    end)

    describe("last_agent_text", function()
        --- @param text string
        --- @return agentic.ui.ChatHistory.Message
        local function agent(text)
            return { type = "agent", text = text, provider_name = "p" }
        end

        --- @type agentic.ui.ChatHistory.Message
        local prompt =
            { type = "user", text = "go", timestamp = 0, provider_name = "p" }

        it("is the last agent message after the last prompt", function()
            assert.equal(
                "second",
                history_of({
                    agent("old"),
                    prompt,
                    agent("first"),
                    {
                        type = "tool_call",
                        tool_call_id = "t",
                        kind = "read",
                        status = "completed",
                    },
                    agent(" second\n"),
                }):last_agent_text()
            )
        end)

        it("is nil without an agent message after the last note", function()
            assert.is_nil(history_of({
                prompt,
                agent("first"),
                {
                    type = "agent_note",
                    customType = "agent-message",
                    from = "p-1",
                    text = "hi",
                },
            }):last_agent_text())
        end)
    end)

    describe("message operations", function()
        it("add_message preserves insertion order", function()
            local history = ChatHistory:new()

            history:add_message({
                type = "user",
                text = "First",
                timestamp = os.time(),
                provider_name = "test-provider",
            })
            history:add_message({
                type = "agent",
                text = "Second",
                provider_name = "test-provider",
            })

            assert.equal(2, #history.messages)
            assert.equal("user", history.messages[1].type)
            assert.equal("agent", history.messages[2].type)
        end)

        describe("append_agent_text", function()
            it("creates new or appends based on last message type", function()
                local history = ChatHistory:new()

                history:append_agent_text({
                    type = "agent",
                    text = "Hello",
                    provider_name = "test-provider",
                })
                assert.equal(1, #history.messages)
                assert.equal("Hello", history.messages[1].text)

                history:append_agent_text({
                    type = "agent",
                    text = " World",
                    provider_name = "test-provider",
                })
                assert.equal(1, #history.messages)
                assert.equal("Hello World", history.messages[1].text)

                history:add_message({
                    type = "user",
                    text = "Hi",
                    timestamp = os.time(),
                    provider_name = "test-provider",
                })
                history:append_agent_text({
                    type = "agent",
                    text = "Response",
                    provider_name = "test-provider",
                })
                assert.equal(3, #history.messages)
                assert.equal("agent", history.messages[3].type)
            end)

            it("treats agent and thought as separate types", function()
                local history = ChatHistory:new()

                history:append_agent_text({
                    type = "agent",
                    text = "Response",
                    provider_name = "test-provider",
                })
                history:append_agent_text({
                    type = "thought",
                    text = "Thinking...",
                    provider_name = "test-provider",
                })

                assert.equal(2, #history.messages)
                assert.equal("agent", history.messages[1].type)
                assert.equal("thought", history.messages[2].type)
            end)

            --- Text of one agent message built from `first` then `second`.
            --- @param first string
            --- @param second string
            --- @param starts_response boolean|nil Passed with `second`
            --- @return string
            local function merged(first, second, starts_response)
                local history = ChatHistory:new()
                history:append_agent_text({
                    type = "agent",
                    text = first,
                    provider_name = "test-provider",
                })
                history:append_agent_text({
                    type = "agent",
                    text = second,
                    provider_name = "test-provider",
                }, starts_response)
                assert.equal(1, #history.messages)
                return history.messages[1].text
            end

            it("separates a new response by a blank line", function()
                assert.equal("one.\n\nTwo", merged("one.", "Two", true))
            end)

            it("joins directly within one response", function()
                assert.equal("one.Two", merged("one.", "Two", false))
                assert.equal("one.Two", merged("one.", "Two", nil))
            end)

            it("adds nothing after a blank line", function()
                assert.equal("one.\n\nTwo", merged("one.\n\n", "Two", true))
                assert.equal("one.\n  \nTwo", merged("one.\n  \n", "Two", true))
            end)
        end)

        describe("tool_call", function()
            it("finds a record by id", function()
                local history = ChatHistory:new()
                history:add_message({
                    type = "tool_call",
                    tool_call_id = "tc-main",
                    status = "pending",
                    kind = "read",
                })

                assert.equal(history.messages[1], history:tool_call("tc-main"))
                assert.is_nil(history:tool_call("tc-none"))
            end)
        end)

        describe("update_tool_call", function()
            it("finds and merges tool_call by ID", function()
                local history = ChatHistory:new()

                history:add_message({
                    type = "tool_call",
                    tool_call_id = "tc-123",
                    status = "pending",
                    kind = "read",
                })

                history:update_tool_call("tc-123", {
                    tool_call_id = "tc-123",
                    status = "completed",
                    body = { "content" },
                    type = "tool_call",
                })

                assert.equal("completed", history.messages[1].status)
                assert.is_not_nil(history.messages[1].body)
            end)

            it("merges into the record a lookup returned", function()
                local history = ChatHistory:new()
                history:add_message({
                    type = "tool_call",
                    tool_call_id = "tc-1",
                    status = "pending",
                    kind = "read",
                })
                local record = history:tool_call("tc-1") --[[@as agentic.ui.ChatHistory.ToolCall]]

                history:update_tool_call("tc-1", {
                    tool_call_id = "tc-1",
                    status = "completed",
                    type = "tool_call",
                })

                assert.equal(record, history:tool_call("tc-1"))
                assert.equal("completed", record.status)
            end)

            it("does nothing if tool_call not found", function()
                local history = ChatHistory:new()
                history:add_message({
                    type = "user",
                    text = "Hello",
                    timestamp = os.time(),
                    provider_name = "test-provider",
                })

                history:update_tool_call(
                    "non-existent",
                    { status = "completed", type = "tool_call" }
                )

                assert.equal(1, #history.messages)
                assert.equal("user", history.messages[1].type)
            end)
        end)

        describe("update_tool_calls", function()
            it("updates each tool call", function()
                local history = ChatHistory:new()
                history:add_message({
                    type = "tool_call",
                    tool_call_id = "tc-main",
                    status = "pending",
                    kind = "read",
                })
                history:add_message({
                    type = "tool_call",
                    tool_call_id = "tc-sub",
                    status = "in_progress",
                    kind = "read",
                })

                history:update_tool_calls({
                    {
                        tool_call_id = "tc-main",
                        status = "failed",
                        ended_as = "interrupted",
                    },
                    { tool_call_id = "tc-sub", status = "failed" },
                })

                assert.equal("failed", history.messages[1].status)
                assert.equal("interrupted", history.messages[1].ended_as)
                assert.equal("read", history.messages[1].kind)
                assert.equal("failed", history.messages[2].status)
            end)
        end)
    end)

    describe("tool call records", function()
        --- @type agentic.ui.MessageWriter.ToolCallBase
        local fields = {
            tool_call_id = "tc-1",
            status = "failed",
            body = { "out" },
            diff = { old = { "a" }, new = { "b" }, all = false },
            kind = "search",
            argument = "rg foo",
            search_pattern = "foo",
            read_range = { offset = 3, limit = 4 },
            failure_reason = { "denied" },
            description = "find foo",
            shell = "zsh",
            exits_plan = true,
            file_created = false,
            hunk_ranges = { { start_line = 1, end_line = 2 } },
            skill_path = "/s/SKILL.md",
            subagent = { label = "a", mode = "blocking", confirmed = true },
            causes = { { code = "grant" } },
            rejection = "Rejected by the permission mode",
            ended_as = "interrupted",
        }

        it(
            "keeps every field of a tool call and none of its rendering",
            function()
                local block = vim.tbl_extend("force", fields, {
                    extmark_id = 1,
                    decoration_extmark_ids = { 2 },
                    cached_diff_blocks = {},
                    folds = { { anchor_id = 3, open = true } },
                }) --[[@as agentic.ui.MessageWriter.ToolCallBlock]]

                local record = ChatHistory.tool_call_record(block)

                assert.same(
                    vim.tbl_extend("force", fields, { type = "tool_call" }),
                    record
                )
            end
        )

        -- The kept fields are a hand copy of the `@class`, which nothing else
        -- ties to it.
        it("keeps every field ToolCallBase declares", function()
            local source = vim.api.nvim_get_runtime_file(
                "lua/agentic/ui/message_writer.lua",
                false
            )[1]
            local declared = {} --- @type string[]
            local in_class = false
            for line in io.lines(source) do
                if line:match("^%-%-%- @class ") then
                    in_class = line:match(
                        "^%-%-%- @class agentic%.ui%.MessageWriter%.ToolCallBase$"
                    ) ~= nil
                elseif in_class then
                    local field = line:match("^%-%-%- @field ([%w_]+)")
                    if not field then
                        break
                    end
                    table.insert(declared, field)
                end
            end
            assert.is_true(#declared > 0)

            local block = {}
            for _, field in ipairs(declared) do
                block[field] = true
            end
            local record = ChatHistory.tool_call_record(
                block --[[@as agentic.ui.MessageWriter.ToolCallBase]]
            )

            local kept = vim.tbl_filter(function(field)
                return record[field] ~= nil
            end, declared)
            assert.same(declared, kept)
        end)

        it("turns a record back into the block it was made from", function()
            local record =
                vim.tbl_extend("force", fields, { type = "tool_call" }) --[[@as agentic.ui.ChatHistory.ToolCall]]

            assert.same(fields, ChatHistory.to_tool_call_block(record))
        end)

        it("gives a record without an argument an empty one", function()
            local block = ChatHistory.to_tool_call_block({
                type = "tool_call",
                tool_call_id = "tc-1",
                kind = "execute",
                status = "pending",
            })

            assert.equal("", block.argument)
        end)
    end)

    describe("save and read", function()
        --- The history saved for `chat_id` under `TEST_CWD`.
        --- @param chat_id string
        --- @return agentic.ui.ChatHistory|nil history
        --- @return string|nil err
        local function read(chat_id)
            local data, err = FileSystem.read_json(
                ChatHistory.get_file_path(chat_id, TEST_CWD)
            )
            return data and ChatHistory.from_data(data, chat_id), err
        end

        it("names the file by the chat id and stores the ACP id", function()
            local history = history_with_id("chat-1")
            history.session_id = "acp-2"
            assert.is_nil(history:save(TEST_CWD))

            local data = vim.json.decode(
                mock_files[ChatHistory.get_file_path("chat-1", TEST_CWD)]
            )
            assert.equal("acp-2", data.session_id)
            assert.is_nil(data.chat_id)
        end)

        it("writes to the folder of cwd and records cwd", function()
            stub_process_cwd()
            assert.is_nil(history_with_id("sid-cwd"):save(TEST_CWD))

            local content =
                mock_files[ChatHistory.get_file_path("sid-cwd", TEST_CWD)]
            assert.is_not_nil(content)
            assert.equal(TEST_CWD, vim.json.decode(content).cwd)
            local other_folder = ChatHistory.get_sessions_folder("/other")
            for path in pairs(mock_files) do
                assert.is_nil(path:find(other_folder, 1, true))
            end
        end)

        it("persists and restores ChatHistory instance", function()
            local original = ChatHistory:new()
            original.chat_id = "roundtrip-test"
            original.session_id = "roundtrip-acp"
            original.provider = "pi"
            original.provider_version = "0.66.0"
            original:add_message({
                type = "user",
                text = "Test message",
                timestamp = os.time(),
                provider_name = "test-provider",
            })
            assert.is_true(original.dirty)

            assert.is_nil(original:save(TEST_CWD))
            assert.is_false(original.dirty)

            local path = ChatHistory.get_file_path(original.chat_id, TEST_CWD)
            assert.equal(1, mkdirp_stub.call_count)
            assert.equal(1, write_file_stub.call_count)

            local saved_content = mock_files[path]
            assert.is_not_nil(saved_content)

            local parsed = vim.json.decode(saved_content)
            assert.equal(original.session_id, parsed.session_id)
            assert.is_nil(parsed.title)
            assert.is_not_nil(parsed.timestamp)
            assert.equal("pi", parsed.provider)
            assert.equal("0.66.0", parsed.provider_version)

            local loaded, load_err = read(original.chat_id)

            assert.is_nil(load_err)
            assert.is_not_nil(loaded)
            --- @cast loaded agentic.ui.ChatHistory
            assert.equal(original.chat_id, loaded.chat_id)
            assert.equal(original.session_id, loaded.session_id)
            assert.equal(original.timestamp, loaded.timestamp)
            assert.equal(original.provider_version, loaded.provider_version)
            assert.equal(1, #loaded.messages)
            assert.equal("Test message", loaded.messages[1].text)
            assert.is_false(loaded.dirty)
        end)

        it("round-trips side records", function()
            local original = ChatHistory:new()
            original.chat_id = "side-records-roundtrip"
            original:add_message({
                type = "side_records",
                records = {
                    {
                        kind = "hook",
                        hook = {
                            group = "passed",
                            body = {},
                            command = "/h/a.sh",
                            tool_call_id = "toolu_1",
                        },
                    },
                    {
                        kind = "loaded_file",
                        loaded_file = { path = "/r/a.md", after_prompt = true },
                    },
                },
            })
            assert.is_nil(original:save(TEST_CWD))

            local loaded = read(original.chat_id)

            --- @cast loaded agentic.ui.ChatHistory
            assert.same(original.messages, loaded.messages)
        end)

        it("round-trips a tool call's compaction flag", function()
            local original = ChatHistory:new()
            original.chat_id = "compaction-roundtrip"
            original:add_message(ChatHistory.tool_call_record({
                tool_call_id = "c-1",
                status = "completed",
                kind = "other",
                argument = "compact",
                is_compaction = true,
            }))
            assert.is_nil(original:save(TEST_CWD))

            local loaded = read(original.chat_id)

            --- @cast loaded agentic.ui.ChatHistory
            assert.is_true(loaded.messages[1].is_compaction)
        end)

        it("writes a file read with subagent fields without them", function()
            local path = ChatHistory.get_file_path("acp-chat", TEST_CWD)
            mock_files[path] = vim.json.encode({
                session_id = "acp-chat",
                title = "",
                timestamp = 0,
                messages = {},
                subagent_messages = {
                    {
                        type = "agent",
                        text = "sub",
                        provider_name = "p",
                        agent_key = "t1",
                    },
                },
                subagents = { ["child-1"] = { task_id = "t1" } },
            })

            local loaded = read("acp-chat")
            --- @cast loaded agentic.ui.ChatHistory
            assert.is_nil(loaded:save(TEST_CWD))

            local parsed = vim.json.decode(mock_files[path])
            assert.is_nil(parsed.subagent_messages)
            assert.is_nil(parsed.subagents)
        end)

        it("returns error for missing or corrupted files", function()
            local test_cases = {
                { chat_id = "non-existent" },
                {
                    chat_id = "corrupted",
                    content = "not valid json {{{",
                },
            }

            for _, tc in ipairs(test_cases) do
                if tc.content then
                    local path = ChatHistory.get_file_path(tc.chat_id, TEST_CWD)
                    mock_files[path] = tc.content
                end

                local loaded, load_err = read(tc.chat_id)

                assert.is_nil(loaded)
                assert.is_not_nil(load_err)
            end
        end)
    end)

    describe("list_sessions", function()
        before_each(use_disk)

        --- @param cwd string
        --- @return agentic.ui.ChatHistory.SessionMeta[]
        local function list(cwd)
            local sessions = {} --- @type agentic.ui.ChatHistory.SessionMeta[]
            ChatHistory.list_sessions(cwd, function(result)
                sessions = result
            end)
            return sessions
        end

        it("returns empty array when no sessions exist", function()
            assert.equal(0, #list(TEST_CWD))
        end)

        it("returns only the sessions of the folder of cwd", function()
            assert.is_nil(history_with_id("sid-here"):save(TEST_CWD))
            assert.is_nil(history_with_id("sid-there"):save("/project/b"))

            assert.same(
                { "sid-here" },
                vim.tbl_map(function(s)
                    return s.chat_id
                end, list(TEST_CWD))
            )
        end)

        it("gives a row the file's ACP id, else its chat id", function()
            local switched = history_with_id("chat-1")
            switched.session_id = "acp-2"
            assert.is_nil(switched:save(TEST_CWD))
            local path = ChatHistory.get_file_path("sid-bare", TEST_CWD)
            vim.fn.writefile({
                vim.json.encode({ title = "", timestamp = 0, messages = {} }),
            }, path)

            local by_chat = {} --- @type table<string, string>
            for _, s in ipairs(list(TEST_CWD)) do
                by_chat[s.chat_id] = s.session_id
            end

            assert.same(
                { ["chat-1"] = "acp-2", ["sid-bare"] = "sid-bare" },
                by_chat
            )
        end)

        it("returns all saved sessions in project folder", function()
            local chat_ids = { "session-1", "session-2" }

            for _, id in ipairs(chat_ids) do
                local s = history_with_id(id)
                s:add_message({
                    type = "user",
                    text = id .. " message",
                    timestamp = os.time(),
                    provider_name = "test-provider",
                })

                assert.is_nil(s:save(TEST_CWD))
            end

            local sessions = list(TEST_CWD)

            assert.equal(2, #sessions)

            local ids = {}
            for _, s in ipairs(sessions) do
                ids[s.chat_id] = true
            end
            assert.is_true(ids["session-1"])
            assert.is_true(ids["session-2"])
        end)

        it("does not count a synthetic prompt", function()
            local s = history_with_id("sid-synthetic")
            s:add_message({
                type = "user",
                text = "typed",
                timestamp = 0,
                provider_name = "p",
            })
            s:add_message({
                type = "user",
                text = "continue",
                timestamp = 0,
                provider_name = "p",
                synthetic = true,
            })
            assert.is_nil(s:save(TEST_CWD))

            assert.equal(1, list(TEST_CWD)[1].prompt_count)
        end)

        it("skips an unreadable file with one warning naming it", function()
            assert.is_nil(history_with_id("sid-valid"):save(TEST_CWD))
            local corrupt_path = ChatHistory.get_file_path("sid-bad", TEST_CWD)
            vim.fn.writefile({ "not valid json {{{" }, corrupt_path)
            local Logger = require("agentic.utils.logger")
            local notify_stub = spy.stub(Logger, "notify")
            MiniTest.finally(function()
                notify_stub:revert()
            end)

            local sessions = list(TEST_CWD)

            assert.equal(1, #sessions)
            assert.equal("sid-valid", sessions[1].chat_id)
            assert.equal(1, notify_stub.call_count)
            assert.truthy(notify_stub.calls[1][1]:find(corrupt_path, 1, true))
            assert.equal(vim.log.levels.WARN, notify_stub.calls[1][2])
        end)
    end)

    describe("forks", function()
        --- @param text string
        --- @param synthetic boolean|nil
        --- @return agentic.ui.ChatHistory.UserMessage
        local function user(text, synthetic)
            return {
                type = "user",
                text = text,
                timestamp = 0,
                provider_name = "p",
                synthetic = synthetic,
            }
        end

        --- @param text string
        --- @return agentic.ui.ChatHistory.AgentMessage
        local function agent(text)
            return {
                type = "agent",
                text = text,
                provider_name = "p",
            }
        end

        --- @param direction "to"|"from"
        --- @param chat_id string
        --- @return agentic.ui.ChatHistory.ForkLink
        local function link(direction, chat_id)
            return {
                type = "fork_link",
                direction = direction,
                chat_id = chat_id,
                cwd = "/c",
                title = "t",
            }
        end

        describe("first_prompt", function()
            it(
                "skips synthetic prompts and what is before the last from link",
                function()
                    local messages = {
                        user("copied"),
                        link("from", "sid-src"),
                        agent("a"),
                        user("continue", true),
                        user("own"),
                        user("later"),
                    }

                    assert.equal("own", ChatHistory.first_prompt(messages))
                end
            )

            it("is nil without a prompt the chat shows", function()
                assert.is_nil(ChatHistory.first_prompt({
                    user("copied"),
                    link("from", "s"),
                }))
            end)
        end)

        describe("copy_prefix", function()
            it("copies the first messages without links", function()
                local source = history_of({
                    user("q1"),
                    link("to", "sid-other"),
                    agent("a1"),
                    user("q2"),
                })
                source.provider = "pi"
                source.model = "m"
                source.provider_version = "1.0"
                source.chat_id = "chat-src"
                source.session_id = "sid-src"
                source.file_activity = { ops = {}, last_viewed_seq = 0 }

                local copy = source:copy_prefix(3)

                assert.same({ user("q1"), agent("a1") }, copy.messages)
                assert.is_false(rawequal(source.messages[1], copy.messages[1]))
                assert.is_nil(copy.file_activity)
                assert.is_not_nil(copy.chat_id)
                assert.are_not.equal("chat-src", copy.chat_id)
                assert.is_nil(copy.session_id)
                assert.equal("pi", copy.provider)
                assert.equal("m", copy.model)
                assert.equal("1.0", copy.provider_version)
                assert.is_true(copy.dirty)
                assert.equal(4, #source.messages)
            end)

            it("of none is empty", function()
                assert.same(
                    {},
                    history_of({ user("q") }):copy_prefix(0).messages
                )
            end)
        end)

        it("next_prompt skips synthetic prompts", function()
            local typed = user("typed")
            local history = history_of({
                user("q"),
                agent("a"),
                user("continue", true),
                typed,
            })

            assert.equal(typed, history:next_prompt(1))
            assert.is_nil(history:next_prompt(4))
        end)

        it("index_of finds a message by identity", function()
            local first = user("q")
            local history = history_of({ first, agent("a") })

            assert.equal(1, history:index_of(first))
            assert.is_nil(history:index_of(user("q")))
        end)

        it("render_start is the last from link, else 1", function()
            assert.equal(1, ChatHistory.render_start({ user("q") }))
            assert.equal(
                1,
                ChatHistory.render_start({ user("q"), link("to", "x") })
            )
            assert.equal(
                3,
                ChatHistory.render_start({
                    link("from", "a"),
                    user("q"),
                    link("from", "b"),
                    user("r"),
                })
            )
        end)

        it("insert_message inserts at the index and sets dirty", function()
            local history = history_of({ user("q"), agent("a") })
            history.dirty = false

            history:insert_message(2, link("to", "x"))

            assert.equal("fork_link", history.messages[2].type)
            assert.equal("agent", history.messages[3].type)
            assert.is_true(history.dirty)
        end)

        describe("a fork link", function()
            local function linked()
                return history_of({
                    link("from", "sid-src"),
                    user("q"),
                    link("to", "sid-fork"),
                    agent("a"),
                })
            end

            it("is not in the history prefix", function()
                local prompt = {}
                linked():prepend_history_messages(prompt)

                assert.same({
                    { type = "text", text = "User: q" },
                    { type = "text", text = "Assistant: a" },
                }, prompt)
            end)

            it("is not a prompt", function()
                assert.is_false(
                    history_of({ link("from", "sid-src") }):has_prompt()
                )
            end)

            it("starts the prompt count of the session list", function()
                use_disk()
                local history = history_of({
                    user("hidden"),
                    link("from", "sid-src"),
                    user("shown"),
                })
                history.chat_id = "sid-fork"
                assert.is_nil(history:save(TEST_CWD))

                local sessions = {}
                ChatHistory.list_sessions(TEST_CWD, function(result)
                    sessions = result
                end)

                assert.equal(1, sessions[1].prompt_count)
            end)
        end)
    end)
end)
