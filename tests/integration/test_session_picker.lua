local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("the quickfix session picker", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.cmd("Agentic")
        child.flush()
        child.lua([[
require("tests.mocks.pi_process_mock").last():answer_setup("sid-open")
_G.notes = {}
require("agentic.utils.logger").notify = function(message, level)
    table.insert(_G.notes, { message = message, level = level })
end
_G.open_file = vim.fn.tempname()
_G.closed_file = vim.fn.tempname()
vim.fn.writefile({ "{}" }, _G.open_file)
vim.fn.writefile({ "{}" }, _G.closed_file)
local cwd = vim.fn.getcwd()
require("tests.mocks.pi_sessions_mock").sessions = {
    { id = "sid-open", path = _G.open_file, cwd = cwd,
      first_message = "open prompt", modified = 2, agent_task = false },
    { id = "sid-closed", path = _G.closed_file, cwd = cwd,
      first_message = "closed prompt", modified = 1, agent_task = false },
}
require("agentic.config").sessions.picker = "quickfix"
require("agentic.session_resume").show_picker({ scope = "local" })
]])
        child.flush()
    end)

    after_each(function()
        child.stop()
    end)

    --- Run `dd` on the picker row whose text holds `text`, then close the
    --- picker.
    --- @param text string
    local function delete_row(text)
        child.lua(string.format(
            [[
for i, entry in ipairs(vim.fn.getqflist()) do
    if entry.text:find(%q, 1, true) then
        vim.api.nvim_win_set_cursor(0, { i, 0 })
    end
end
]],
            text
        ))
        child.type_keys("dd")
        child.flush()
        -- The picker deletes when its buffer unloads, which `:cclose` does
        -- not do with 'hidden' set.
        child.lua([[
local qf = vim.fn.getqflist({ qfbufnr = 0 }).qfbufnr
vim.cmd("cclose")
vim.cmd.bunload(qf)
]])
        child.flush()
    end

    it("refuses to delete a session that a chat holds", function()
        delete_row("open prompt")

        assert.equal(1, child.lua_get("vim.fn.filereadable(_G.open_file)"))
        assert.equal(
            child.lua_get("vim.log.levels.ERROR"),
            child.lua_get("_G.notes[1].level")
        )
    end)

    it("deletes a session that no chat holds", function()
        delete_row("closed prompt")

        assert.equal(0, child.lua_get("vim.fn.filereadable(_G.closed_file)"))
    end)
end)
