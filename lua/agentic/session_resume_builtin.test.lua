local assert = require("tests.helpers.assert")
local Deferred = require("tests.helpers.deferred")
local MiniTest = require("mini.test")
local spy = require("tests.helpers.spy")

describe("agentic.SessionResumeBuiltin", function()
    local Logger = require("agentic.utils.logger")
    local SessionResume = require("agentic.session_resume")
    local SessionResumeBuiltin = require("agentic.session_resume_builtin")
    local Trash = require("agentic.utils.trash")
    local original_dir = Trash.DIR

    --- A temp directory holding the session files and the trash.
    --- @type string
    local root
    --- @type agentic.pi.PiSessions.Info[]
    local sessions
    --- @type TestStub
    local notify_stub
    --- @type TestStub
    local list_stub

    --- @param id string
    --- @param modified integer
    --- @return agentic.pi.PiSessions.Info
    local function saved_session(id, modified)
        local path =
            string.format("%s/2026-01-0%dT00_%s.jsonl", root, modified, id)
        vim.fn.writefile({ "{}" }, path)
        --- @type agentic.pi.PiSessions.Info
        local session = {
            id = id,
            path = path,
            cwd = root,
            first_message = "prompt of " .. id,
            modified = modified,
            agent_task = false,
        }
        return session
    end

    --- Show the picker on the sessions on disk.
    local function show()
        SessionResumeBuiltin.show(
            SessionResume.build_items(vim.tbl_filter(function(s)
                return vim.uv.fs_stat(s.path) ~= nil
            end, sessions)),
            { scope = "local" }
        )
    end

    --- The texts of the current quickfix list.
    --- @return string[]
    local function rows()
        return vim.tbl_map(function(entry)
            return entry.text
        end, vim.fn.getqflist())
    end

    --- The buffer-local map of `lhs` in `mode` of the current buffer.
    --- @param lhs string
    --- @param mode string
    --- @return table|nil
    local function buffer_map(lhs, mode)
        local map = vim.fn.maparg(lhs, mode, false, true)
        return map.buffer == 1 and map or nil
    end

    before_each(function()
        root = vim.fn.tempname()
        vim.fn.mkdir(root, "p")
        Trash.DIR = root .. "/trash"
        sessions = { saved_session("s-new", 2), saved_session("s-old", 1) }
        notify_stub = spy.stub(Logger, "notify")
        list_stub = spy.stub(SessionResume, "list")
        list_stub:invokes(function(_scope, callback)
            callback(vim.tbl_filter(function(s)
                return vim.uv.fs_stat(s.path) ~= nil
            end, sessions))
        end)
        vim.fn.setqflist({}, "f")
        show()
    end)

    after_each(function()
        vim.cmd("cclose")
        notify_stub:revert()
        list_stub:revert()
        Trash.DIR = original_dir
        vim.fs.rm(root, { recursive = true, force = true })
    end)

    it("maps D and not q", function()
        assert.is_not_nil(buffer_map("D", "n"))
        assert.is_nil(buffer_map("q", "n"))
    end)

    it("trashes with dd and drops the row in the same list", function()
        local list_id = vim.fn.getqflist({ id = 0 }).id
        local depth = vim.fn.getqflist({ nr = "$" }).nr

        vim.cmd.normal("dd")

        assert.same({ "prompt of s-old" }, rows())
        assert.is_nil(vim.uv.fs_stat(sessions[1].path))
        assert.equal(sessions[1].path, Trash.list()[1].original)
        assert.equal(list_id, vim.fn.getqflist({ id = 0 }).id)
        assert.equal(depth, vim.fn.getqflist({ nr = "$" }).nr)
    end)

    it("trashes the row under the cursor with D", function()
        vim.api.nvim_win_set_cursor(0, { 2, 0 })

        vim.cmd.normal("D")

        assert.same({ "prompt of s-new" }, rows())
        assert.is_nil(vim.uv.fs_stat(sessions[2].path))
    end)

    it("restores the newest trashed session with u", function()
        vim.cmd.normal("dd")
        vim.cmd.normal("dd")
        assert.same({}, rows())

        vim.cmd.normal("u")

        assert.is_not_nil(vim.uv.fs_stat(sessions[2].path))
        assert.is_nil(vim.uv.fs_stat(sessions[1].path))
        assert.same({ "prompt of s-old" }, rows())
    end)

    it("restores with u in a later picker", function()
        vim.cmd.normal("dd")
        vim.cmd("cclose")
        show()

        vim.cmd.normal("u")

        assert.same({ "prompt of s-new", "prompt of s-old" }, rows())
    end)

    it("leaves no maps after :cclose of a second picker", function()
        show()
        local qf_buf = vim.api.nvim_get_current_buf()

        vim.cmd("cclose")

        vim.api.nvim_buf_call(qf_buf, function()
            for _, map in ipairs({
                { "dd", "n" },
                { "D", "n" },
                { "u", "n" },
                { "<Tab>", "n" },
                { "d", "x" },
            }) do
                assert.is_nil(buffer_map(map[1], map[2]))
            end
        end)
    end)

    it("gives back a prior buffer map and leaves a global one", function()
        vim.cmd("cclose")
        local qf_buf = vim.fn.getqflist({ qfbufnr = 0 }).qfbufnr --[[@as integer]]
        vim.keymap.set("n", "u", "<Nop>", { buffer = qf_buf, desc = "prior" })
        vim.keymap.set("n", "D", "<Nop>", { desc = "global" })
        show()
        assert.are_not.equal("prior", buffer_map("u", "n").desc)

        vim.cmd("cclose")

        vim.api.nvim_buf_call(qf_buf, function()
            assert.equal("prior", buffer_map("u", "n").desc)
            assert.is_nil(buffer_map("D", "n"))
            assert.equal("global", vim.fn.maparg("D", "n", false, true).desc)
        end)
        vim.keymap.del("n", "u", { buffer = qf_buf })
        vim.keymap.del("n", "D")
    end)

    it("keeps the current entry when a wiped chat name refreshes it", function()
        vim.cmd("cclose")
        SessionResumeBuiltin.show(
            SessionResume.build_items(sessions),
            { scope = "local", marked_id = "s-new" }
        )
        local qf_id = vim.fn.getqflist({ id = 0 }).id
        vim.fn.setqflist({}, "a", { id = qf_id, idx = 2 })
        local deferred = Deferred.capture()
        MiniTest.finally(deferred.revert)

        vim.api.nvim_buf_delete(vim.fn.bufadd("agentic://s-old"), {})
        deferred.drain()

        assert.equal(2, vim.fn.getqflist({ id = qf_id, idx = 0 }).idx)
    end)

    it("removes its maps once another list is current", function()
        local qf_buf = vim.api.nvim_get_current_buf()
        vim.fn.setqflist(
            {},
            " ",
            { title = "other", items = { { text = "x" } } }
        )

        -- The stock dd runs, which the quickfix buffer refuses.
        local ok, err = pcall(vim.cmd.normal, "dd")

        assert.is_false(ok)
        assert.truthy(tostring(err):find("E21", 1, true))
        assert.same({ "x" }, rows())
        assert.is_not_nil(vim.uv.fs_stat(sessions[1].path))
        vim.api.nvim_buf_call(qf_buf, function()
            assert.is_nil(buffer_map("dd", "n"))
        end)
    end)
end)
