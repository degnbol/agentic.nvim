local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("opening agentic:// names", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua([[
vim.cmd("Agentic")
_G.Registry = require("agentic.session_registry")
_G.s = _G.Registry.current()
_G.agent = _G.s.agent
_G.Pi = require("tests.mocks.pi_process_mock")
_G.notes = {}
require("agentic.utils.logger").notify = function(message, level)
    table.insert(_G.notes, { message = message, level = level })
end

require("tests.mocks.pi_sessions_mock").sessions = {
    { id = "sid-saved", path = "/x/0_sid-saved.jsonl", cwd = vim.uv.fs_realpath("/tmp"),
      first_message = "saved prompt", modified = 0, agent_task = false },
}
--- Answer the load of the saved session: its setup and its one prompt.
_G.answer_saved = function()
    local pi = _G.Pi.resuming("sid-saved")
    pi:answer_setup("sid-saved")
    pi:answer("get_entries", { leafId = "u1", entries = {
        { type = "message", id = "u1", message = { role = "user", content = "saved prompt" } },
    } })
end

_G.name = function(bufnr)
    return vim.api.nvim_buf_get_name(bufnr)
end
_G.has_row = function(bufnr, text)
    return vim.tbl_contains(vim.api.nvim_buf_get_lines(bufnr, 0, -1, false), text)
end
_G.loaded = function()
    return _G.Registry.session_for_acp_id("sid-saved")
end
]])
        child.flush()
        child.lua([[
_G.s:new_session()
_G.Pi.last():answer_setup("sid-live")
_G.live = "agentic://sid-live"
]])
        child.flush()
        -- A used session: an unused one closes when its chat leaves the
        -- window. Away from the chat, so `:e` does not replace it.
        child.lua([[
_G.s.message_writer:write_user_prompt("go", nil, nil, { text = "go" })
_G.notes = {}
vim.cmd("tabnew")
]])
    end)

    after_each(function()
        child.stop()
    end)

    it("names a session's buffers after its pi session id", function()
        assert.is_true(
            child.lua_get("_G.name(_G.s.widget.buf_nrs.agent) == _G.live")
        )
        assert.is_true(
            child.lua_get(
                [[_G.name(_G.s.widget.buf_nrs.input) == _G.live .. "/input"]]
            )
        )
    end)

    for cmd, opened in pairs({
        edit = { wins = 0, tabs = 0 },
        split = { wins = 1, tabs = 0 },
        tabedit = { wins = 1, tabs = 1 },
    }) do
        it(":" .. cmd .. " on a saved chat loads it there", function()
            child.lua([[
_G.wins = #vim.api.nvim_list_wins()
_G.tabs = #vim.api.nvim_list_tabpages()
]])
            child.cmd(cmd .. " agentic://sid-saved")
            child.lua([[_G.shown = vim.api.nvim_get_current_win()]])
            child.flush()
            child.lua([[_G.answer_saved()]])
            child.flush()

            assert.is_true(child.lua_get("_G.loaded() ~= _G.s"))
            assert.is_true(
                child.lua_get(
                    "vim.api.nvim_win_get_buf(_G.shown) == _G.loaded().widget.buf_nrs.agent"
                )
            )
            assert.equal(
                "agentic://sid-saved",
                child.lua_get("_G.name(_G.loaded().widget.buf_nrs.agent)")
            )
            assert.is_true(
                child.lua_get(
                    [[_G.has_row(_G.loaded().widget.buf_nrs.agent, "## saved prompt")]]
                )
            )
            assert.equal(
                opened.wins,
                child.lua_get("#vim.api.nvim_list_wins() - _G.wins")
            )
            assert.equal(
                opened.tabs,
                child.lua_get("#vim.api.nvim_list_tabpages() - _G.tabs")
            )
        end)
    end

    it("a second :e during a load shows the same chat", function()
        child.lua([[
vim.cmd("edit agentic://sid-saved")
_G.first = vim.api.nvim_get_current_win()
vim.cmd("tabedit agentic://sid-saved")
_G.second = vim.api.nvim_get_current_win()
]])
        child.flush()

        assert.equal(2, child.lua_get("vim.tbl_count(_G.Registry.by_id)"))
        for _, win in ipairs({ "_G.first", "_G.second" }) do
            assert.is_true(
                child.lua_get(
                    "vim.api.nvim_win_get_buf("
                        .. win
                        .. ") == _G.loaded().widget.buf_nrs.agent"
                )
            )
        end
    end)

    it("reads nothing into a buffer loaded in no window", function()
        child.lua([[vim.fn.bufload(vim.fn.bufadd("agentic://sid-saved"))]])
        child.flush()

        assert.equal(1, child.lua_get("vim.tbl_count(_G.Registry.by_id)"))
        assert.same({}, child.lua_get("_G.notes"))
    end)

    it("notifies an error for an unknown id", function()
        child.cmd("edit agentic://sid-unknown")
        child.flush()

        assert.equal(1, child.lua_get("vim.tbl_count(_G.Registry.by_id)"))
        assert.equal(
            child.lua_get("vim.log.levels.ERROR"),
            child.lua_get("_G.notes[1].level")
        )
    end)

    it("names a new session's buffers by the id pi gets", function()
        child.new_session()

        assert.equal(
            "agentic://" .. child.lua_get([[_G.Pi.last():arg("--session-id")]]),
            child.lua_get("_G.name(_G.Registry.current().widget.buf_nrs.agent)")
        )
    end)

    it("makes a live session's wiped panel again", function()
        child.lua([[
vim.cmd.bwipeout(_G.s.widget.buf_nrs.files)
vim.cmd("tabnew")
vim.cmd("edit " .. _G.live .. "/files")
]])

        assert.is_true(
            child.lua_get(
                "vim.api.nvim_get_current_buf() == _G.s.widget.buf_nrs.files"
            )
        )
        assert.equal(
            "AgenticFiles",
            child.lua_get("vim.bo[_G.s.widget.buf_nrs.files].filetype")
        )
        assert.same({}, child.lua_get("_G.notes"))
    end)

    it("renames the buffers on /new by the new session's id", function()
        child.lua([[_G.s:new_session()]])
        local new_id = child.lua_get([[_G.Pi.last():arg("--session-id")]])

        assert.equal(
            "agentic://" .. new_id .. "/files",
            child.lua_get("_G.name(_G.s.widget.buf_nrs.files)")
        )
        assert.are_not.equal(child.lua_get("_G.live"), "agentic://" .. new_id)
    end)
end)
