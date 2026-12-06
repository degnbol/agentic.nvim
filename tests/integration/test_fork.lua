local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("forking a conversation", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.open_session("sid-src")
        child.lua([[
local Registry = require("agentic.session_registry")
_G.s = Registry.current()
_G.agent = _G.s.agent
_G.Pi = require("tests.mocks.pi_process_mock")
_G.base = #_G.Pi.processes
_G.notes = {}
require("agentic.utils.logger").notify = function(message, level)
    table.insert(_G.notes, { message = message, level = level })
end
--- For each pi process started since the setup, oldest first: the session
--- it resumes, or "new".
_G.started = function()
    local kinds = {}
    for i = _G.base + 1, #_G.Pi.processes do
        table.insert(kinds, _G.Pi.processes[i]:resumed_session() or "new")
    end
    return kinds
end
_G.lines = function(session)
    return vim.api.nvim_buf_get_lines(session.widget.buf_nrs.agent, 0, -1, false)
end
_G.row_of = function(session, text)
    for i, line in ipairs(_G.lines(session)) do
        if line == text then
            return i
        end
    end
end
_G.input = function(session)
    return vim.api.nvim_buf_get_lines(session.widget.buf_nrs.input, 0, -1, false)
end
_G.user = function(id, parent, text)
    return { type = "message", id = id, parentId = parent,
             message = { role = "user", content = text } }
end
_G.reply = function(id, parent, text)
    return { type = "message", id = id, parentId = parent,
             message = { role = "assistant", content = { { type = "text", text = text } } } }
end
--- The source session: two turns.
_G.src_entries = {
    _G.user("u1", nil, "first question"),
    _G.reply("a1", "u1", "first answer"),
    _G.user("u2", "a1", "second question"),
    _G.reply("a2", "u2", "second answer"),
}
_G.Pi.of("sid-src"):emit({ { type = "session_info_changed", name = "Src" } })
_G.s:_write_transcript(_G.src_entries, "a2", nil)
_G.src_process = _G.Pi.of("sid-src")
_G.src_sent = #_G.src_process.sent

--- Fork `_G.s` with the cursor on the chat row holding `text`. A new
--- session it opens at once is `_G.f`; a fork's opens at its id
--- (`_G.adopt_fork`).
_G.fork_at = function(text, mods)
    local win = vim.fn.bufwinid(_G.s.widget.buf_nrs.agent)
    vim.api.nvim_set_current_win(win)
    vim.api.nvim_win_set_cursor(win, { _G.row_of(_G.s, text), 0 })
    local before = Registry.last_active_id
    _G.s:fork_at_cursor(mods)
    if Registry.last_active_id ~= before then
        _G.f = Registry.by_id[Registry.last_active_id]
    end
end

--- Answer the fork's process up to the fork's id: its setup on the
--- source, pi's fork with the text of the left-out prompt, and the setup of
--- the fork. Its chat opens then; it is `_G.f`.
_G.adopt_fork = function(text)
    local pi = _G.Pi.resuming("sid-src")
    pi:answer_setup("sid-src")
    pi:answer("fork", { text = text, cancelled = false })
    pi:answer_setup("sid-fork")
    _G.f = Registry.session_for_acp_id("sid-fork")
end
--- Answer the fork's process, then the entries it reads.
_G.answer_fork = function(text)
    _G.adopt_fork(text)
    local entries = { _G.src_entries[1], _G.src_entries[2] }
    _G.Pi.resuming("sid-src"):answer("get_entries", { entries = entries, leafId = "a1" })
end
--- Answer the fork session's transcript read.
_G.answer_transcript = function()
    local entries = { _G.src_entries[1], _G.src_entries[2] }
    _G.Pi.of("sid-fork"):answer("get_entries", { entries = entries, leafId = "a1" })
end
]])
    end)

    after_each(function()
        child.stop()
    end)

    --- Assert that the child's Lua expression `expr` is nil.
    --- @param expr string
    local function absent(expr)
        assert.is_true(child.lua_get("(" .. expr .. ") == nil"))
    end

    --- Fork at the second answer and answer the fork's process.
    local function fork_second_turn()
        child.lua([[_G.fork_at("second answer")]])
        child.flush()
        child.lua([[_G.answer_fork("second question")]])
        child.flush()
        child.lua([[_G.answer_transcript()]])
        child.flush()
    end

    it(
        "forks the source session at the prompt in a process of its own",
        function()
            fork_second_turn()

            assert.same({ "sid-src" }, child.lua_get("_G.started()"))
            assert.same(
                { { type = "fork", entryId = "u2" } },
                child.lua_get(
                    [[vim.tbl_map(function(c) return { type = c.type, entryId = c.entryId } end,
                    _G.Pi.sent_of("fork"))]]
                )
            )
            assert.equal("sid-fork", child.lua_get("_G.f.session_id"))
            assert.equal(
                "agentic://sid-fork",
                child.lua_get(
                    "vim.api.nvim_buf_get_name(_G.f.widget.buf_nrs.agent)"
                )
            )
        end
    )

    it(
        "shows the branch under a link to the source, with the prompt as draft",
        function()
            fork_second_turn()

            local link = child.lua_get(
                [[_G.row_of(_G.f, "Forked from agentic://sid-src")]]
            )
            local first =
                child.lua_get([[_G.row_of(_G.f, "## first question")]])
            assert.is_true(link < first)
            absent([[_G.row_of(_G.f, "## second question")]])
            assert.same({ "second question" }, child.lua_get("_G.input(_G.f)"))
            assert.is_false(child.lua_get("_G.f._loading"))
        end
    )

    it("names the fork after a named source", function()
        fork_second_turn()

        assert.same(
            { "Src (fork)" },
            child.lua_get(
                [[vim.tbl_map(function(c) return c.name end, _G.Pi.sent_of("set_session_name"))]]
            )
        )
    end)

    it("leaves the source chat and its process alone", function()
        local before = child.lua_get("_G.lines(_G.s)")
        fork_second_turn()

        assert.same(before, child.lua_get("_G.lines(_G.s)"))
        assert.equal("sid-src", child.lua_get("_G.s.session_id"))
        assert.equal(
            child.lua_get("_G.src_sent"),
            child.lua_get("#_G.src_process.sent")
        )
    end)

    it("takes the source's cwd for 'path' and shown paths", function()
        child.lua([[
local dir = vim.fn.tempname()
vim.fn.mkdir(dir, "p")
_G.dir = vim.uv.fs_realpath(dir)
vim.fn.writefile({}, _G.dir .. "/a.lua")
_G.files = function(session)
    return vim.api.nvim_buf_get_lines(session.widget:panel_buf("files"), 0, -1, false)
end
_G.s.file_list:add(_G.dir .. "/a.lua")
_G.rows_before = _G.files(_G.s)
_G.s:_set_cwd(_G.dir)
]])
        fork_second_turn()
        child.lua([[_G.f.file_list:add(_G.dir .. "/a.lua")]])
        child.flush()

        local dir = child.lua_get("_G.dir")
        assert.are_not.equal(child.lua_get("vim.fn.getcwd()"), dir)
        assert.are_not.same({ "-   a.lua" }, child.lua_get("_G.rows_before"))
        assert.same({ "-   a.lua" }, child.lua_get("_G.files(_G.s)"))
        assert.equal(dir, child.lua_get("_G.f:cwd()"))
        assert.truthy(
            vim.startswith(
                child.lua_get("vim.bo[_G.f.widget.buf_nrs.agent].path"),
                dir .. ","
            )
        )
        assert.same({ "-   a.lua" }, child.lua_get("_G.files(_G.f)"))
    end)

    it("opens the fork's chat only once pi gives the fork its id", function()
        child.lua([[_G.fork_at("second answer")]])
        child.flush()

        absent("_G.f")
        assert.equal("forking session", child.lua_get("_G.s.tail_lines._step"))

        child.lua([[_G.adopt_fork("second question")]])
        child.flush()

        assert.equal(
            "agentic://sid-fork",
            child.lua_get(
                "vim.api.nvim_buf_get_name(_G.f.widget.buf_nrs.agent)"
            )
        )
        absent("_G.s.tail_lines._step")
    end)

    it("forks while a turn runs", function()
        child.lua([[
_G.s:_on_turn_state({ state = "running" })
_G.fork_at("second answer")
]])
        child.flush()

        assert.same({ "sid-src" }, child.lua_get("_G.started()"))
    end)

    it("finds the entry of a live prompt in the source's entries", function()
        child.lua([[
_G.s.message_writer:write_user_prompt("third question", nil, nil,
    { text = "third question", entry_backed = true })
_G.fork_at("## third question")
]])
        child.flush()
        child.lua([[
local entries = vim.list_extend({}, _G.src_entries)
table.insert(entries, _G.user("u3", "a2", "third question"))
_G.src_process:answer("get_entries", { entries = entries, leafId = "u3" })
]])
        child.flush()
        child.lua([[_G.Pi.resuming("sid-src"):answer_setup("sid-src")]])
        child.flush()

        assert.equal("u3", child.lua_get([[_G.Pi.sent_of("fork")[1].entryId]]))
    end)

    it("starts a plain new session above the first prompt", function()
        child.lua([[_G.fork_at(_G.lines(_G.s)[1])]])
        child.flush()

        assert.same({ "new" }, child.lua_get("_G.started()"))
        assert.same({ "" }, child.lua_get("_G.input(_G.f)"))
    end)

    it("refuses while the session is not ready", function()
        child.lua([[
_G.s.session_id = nil
_G.fork_at("second answer")
]])
        child.flush()

        absent("_G.f")
        assert.same({}, child.lua_get("_G.started()"))
        assert.equal(
            child.lua_get("vim.log.levels.WARN"),
            child.lua_get("_G.notes[1].level")
        )
    end)

    it("opens no chat when pi refuses the fork", function()
        child.lua([[_G.fork_at("second answer")]])
        child.flush()
        child.lua([[
local pi = _G.Pi.resuming("sid-src")
pi:answer_setup("sid-src")
pi:fail("fork", "Invalid entry ID for forking")
]])
        child.flush()

        absent("_G.f")
        assert.same({ "sid-src" }, child.lua_get("_G.started()"))
        absent("_G.s.tail_lines._step")
        assert.equal(
            child.lua_get("vim.log.levels.WARN"),
            child.lua_get("_G.notes[1].level")
        )
    end)

    it("drops the fork's id when its session is destroyed meanwhile", function()
        child.lua([[_G.fork_at("second answer")]])
        child.flush()
        child.lua([[
_G.adopt_fork("second question")
require("agentic.session_registry").destroy(_G.f)
_G.Pi.resuming("sid-src"):answer("get_entries", { entries = {}, leafId = nil })
]])
        child.flush()

        assert.is_true(
            child.lua_get([[_G.agent.subscribers["sid-fork"] == nil]])
        )
    end)

    it("restarts the session on the same pi session", function()
        child.lua([[_G.s:restart_session()]])
        child.flush()

        assert.same({ "sid-src" }, child.lua_get("_G.started()"))
        assert.equal("sid-src", child.lua_get("_G.s.session_id"))
    end)

    it(
        "restarts a session with no prompt as a new one under its name",
        function()
            child.lua([[
_G.s.message_writer:reset()
_G.s:restart_session()
]])
            child.flush()

            assert.same({ "new" }, child.lua_get("_G.started()"))
        end
    )

    it("binds every form of the fork key with its window variants", function()
        child.lua([[
require("agentic.config").keymaps.agent.fork =
    { { "<F5>", mode = "n" }, "<F6>" }
_G.k = require("agentic.session_registry").create()
]])
        for _, lhs in ipairs({
            "<F5>",
            "<C-w><F5>",
            "<C-w>g<F5>",
            "<F6>",
            "<C-w><F6>",
            "<C-w>g<F6>",
        }) do
            child.lua("_G.lhs = ...", { lhs })
            assert.equal(
                "Agentic: Fork before this turn",
                child.lua_get(
                    [[vim.api.nvim_buf_call(_G.k.widget.buf_nrs.agent, function()
                        return vim.fn.maparg(_G.lhs, "n", false, true).desc
                    end)]]
                )
            )
        end
    end)
end)
