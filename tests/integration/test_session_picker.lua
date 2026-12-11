local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("the quickfix session picker", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.cmd("Agentic")
        child.flush()
        child.lua([[
_G.Pi = require("tests.mocks.pi_process_mock")
_G.Pi.last():answer_setup("sid-open")
_G.Registry = require("agentic.session_registry")
_G.notes = {}
require("agentic.utils.logger").notify = function(message, level)
    table.insert(_G.notes, { message = message, level = level })
end
_G.root = vim.fn.tempname()
vim.fn.mkdir(_G.root, "p")
require("agentic.utils.trash").DIR = _G.root .. "/trash"
_G.open_file = _G.root .. "/1_sid-open.jsonl"
_G.closed_file = _G.root .. "/0_sid-closed.jsonl"
vim.fn.writefile({ "{}" }, _G.open_file)
vim.fn.writefile({ "{}" }, _G.closed_file)
local cwd = vim.fn.getcwd()
require("tests.mocks.pi_sessions_mock").sessions = {
    { id = "sid-open", path = _G.open_file, cwd = cwd,
      first_message = "open prompt", modified = 2, agent_task = false },
    { id = "sid-closed", path = _G.closed_file, cwd = cwd,
      first_message = "closed prompt", modified = 1, agent_task = false },
}
--- Put the cursor of the picker on the row whose text holds `text`.
_G.goto_row = function(text)
    for i, entry in ipairs(vim.fn.getqflist()) do
        if entry.text:find(text, 1, true) then
            vim.api.nvim_win_set_cursor(0, { i, 0 })
        end
    end
end
--- Answer the load of the closed session: its setup and its one prompt.
_G.answer_closed = function()
    local pi = _G.Pi.resuming("sid-closed")
    pi:answer_setup("sid-closed")
    pi:answer("get_entries", { leafId = "u1", entries = {
        { type = "message", id = "u1", message = { role = "user", content = "closed prompt" } },
    } })
end
require("agentic.config").sessions.picker = "quickfix"
require("agentic.session_resume").show_picker({ scope = "local" })
]])
        child.flush()
        child.lua([[_G.picker_win = vim.api.nvim_get_current_win()]])
    end)

    after_each(function()
        child.lua([[vim.fs.rm(_G.root, { recursive = true, force = true })]])
        child.stop()
    end)

    --- Run `keys` on the picker row whose text holds `text`.
    --- @param text string
    --- @param keys string
    local function on_row(text, keys)
        child.lua([[_G.goto_row(...)]], { text })
        child.type_keys(keys)
        child.flush()
    end

    it("refuses to delete a session that a chat holds", function()
        on_row("open prompt", "dd")

        assert.equal(1, child.lua_get("vim.fn.filereadable(_G.open_file)"))
        assert.equal(
            child.lua_get("vim.log.levels.ERROR"),
            child.lua_get("_G.notes[1].level")
        )
    end)

    it("trashes a session that no chat holds at once", function()
        on_row("closed prompt", "dd")

        assert.equal(0, child.lua_get("vim.fn.filereadable(_G.closed_file)"))
        assert.equal(
            child.lua_get("_G.closed_file"),
            child.lua_get([[require("agentic.utils.trash").list()[1].original]])
        )
    end)

    it("resumes a row with <CR>, twice, and stays open", function()
        on_row("closed prompt", "<CR>")
        child.lua([[_G.answer_closed()]])
        child.flush()

        local loaded = [[_G.Registry.session_for_acp_id("sid-closed")]]
        assert.is_true(child.lua_get(loaded .. " ~= nil"))
        assert.is_true(
            child.lua_get("vim.api.nvim_win_is_valid(_G.picker_win)")
        )

        child.lua([[vim.api.nvim_set_current_win(_G.picker_win)]])
        on_row("closed prompt", "<CR>")

        assert.same(
            {},
            child.lua_get("vim.v.errmsg ~= '' and { vim.v.errmsg } or {}")
        )
        assert.is_true(
            child.lua_get(
                "vim.api.nvim_get_current_buf() == "
                    .. loaded
                    .. ".widget.buf_nrs.agent"
            )
        )
    end)

    --- @return string title The title of the current quickfix list
    local function qf_title()
        return child.lua_get([[vim.fn.getqflist({ title = 0 }).title]])
    end

    it("toggles the scope with <C-g>", function()
        child.type_keys("<C-g>")
        child.flush()

        assert.truthy(qf_title():find("all projects", 1, true))
        assert.truthy(qf_title():find("<C-g>:scope", 1, true))
    end)

    it("toggles the scope with keymaps.listing.toggle_scope", function()
        child.lua([[
require("agentic.config").keymaps.listing.toggle_scope = "<F5>"
require("agentic.session_resume").show_picker({ scope = "local" })
]])
        child.flush()
        child.type_keys("<F5>")
        child.flush()

        assert.truthy(qf_title():find("all projects", 1, true))
        assert.truthy(qf_title():find("<F5>:scope", 1, true))
        assert.equal(
            0,
            child.lua_get(
                [[vim.fn.maparg("<C-g>", "n", false, true).buffer or 0]]
            )
        )
    end)

    for _, case in ipairs({
        { "after :cclose", [[vim.cmd("cclose")]] },
        {
            "once another list is current",
            [[vim.fn.setqflist({}, " ", { items = { { text = "x" } } })]],
        },
    }) do
        it("leaves dd and u stock " .. case[1], function()
            child.lua([[_G.qf_buf = vim.fn.getqflist({ qfbufnr = 0 }).qfbufnr]])
            child.lua(case[2])
            -- The stock u, which the quickfix buffer refuses.
            child.lua([[
vim.cmd("copen")
_G.u_ok, _G.u_err = pcall(vim.cmd.normal, "u")
]])
            child.flush()

            assert.truthy(child.lua_get([[tostring(_G.u_err):find("E21")]]))
            assert.same(
                {},
                child.lua_get([[vim.api.nvim_buf_call(_G.qf_buf, function()
    return vim.tbl_filter(function(lhs)
        return vim.fn.maparg(lhs, "n", false, true).buffer == 1
    end, { "dd", "D", "u", "<C-g>" })
end)]])
            )
        end)
    end
end)
