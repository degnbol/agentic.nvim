local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("Buffer Naming", function()
    local child = Child:new()

    before_each(function()
        child.setup()
    end)

    after_each(function()
        child.stop()
    end)

    --- Gets buffer basename for a panel in the current tabpage
    --- @param panel string Panel name (agent, input, code, files, todos)
    --- @return string basename
    local function get_panel_basename(panel)
        local bufname = child.lua_get(string.format(
            [[
(function()
    local session = require("agentic.session_registry").current()
    return vim.api.nvim_buf_get_name(session.widget.buf_nrs.%s)
end)()
]],
            panel
        ))
        return child.lua_get(
            string.format([[vim.fn.fnamemodify("%s", ":t")]], bufname)
        )
    end

    it(":w in the input before pi answers queues the prompt", function()
        child.cmd("Agentic")
        child.flush()
        child.lua([[
local s = require("agentic.session_registry").current()
vim.api.nvim_buf_set_lines(s.widget.buf_nrs.input, 0, -1, false, { "hello" })
vim.api.nvim_set_current_win(s.widget:input_win())
vim.cmd("write")
]])
        child.flush()

        assert.equal("", child.lua_get("vim.v.errmsg"))
        assert.equal(
            1,
            child.lua_get(
                [[require("agentic.session_registry").current().widget.input_dispatch:queued_block_count()]]
            )
        )
    end)

    it("the chat is named by its pi session alone", function()
        child.cmd("Agentic")
        child.flush()
        local chat_name = [[
vim.api.nvim_buf_get_name(require("agentic.session_registry").current().widget.buf_nrs.agent)
]]
        local new_id = child.lua_get(
            [[require("tests.mocks.pi_process_mock").last():arg("--session-id")]]
        )
        assert.equal("agentic://" .. new_id, child.lua_get(chat_name))

        child.lua(
            string.format(
                [[require("tests.mocks.pi_process_mock").last():answer_setup(%q)]],
                new_id
            )
        )
        child.flush()
        assert.equal("agentic://" .. new_id, child.lua_get(chat_name))

        child.lua([[
local widget = require("agentic.session_registry").current().widget
widget:set_chat_title("fix a/b")
widget:set_idle(true)
]])

        assert.equal("agentic://" .. new_id, child.lua_get(chat_name))
    end)

    it("names are unique across instances", function()
        child.open_session("sid-1")
        child.cmd("tabnew")
        child.new_session()
        child.lua(
            [[require("tests.mocks.pi_process_mock").last():answer_setup("sid-2")]]
        )
        child.flush()

        local names = child.lua_get([[
(function()
    local names = {}
    for _, session in pairs(require("agentic.session_registry").by_id) do
        for _, bufnr in pairs(session.widget.buf_nrs) do
            table.insert(names, vim.api.nvim_buf_get_name(bufnr))
        end
    end
    return names
end)()
]])

        local seen = {}
        for _, name in ipairs(names) do
            assert.is_true(vim.startswith(name, "agentic://"))
            assert.is_nil(seen[name])
            seen[name] = true
        end
        assert.equal(18, #names)
        assert.equal("", child.lua_get("vim.v.errmsg"))
    end)

    it("renames leave no buffer behind", function()
        child.open_session("sid-1")

        local unloaded = child.lua_get([[
#vim.tbl_filter(function(b)
    return not vim.api.nvim_buf_is_loaded(b)
end, vim.api.nvim_list_bufs())
]])
        assert.equal(0, unloaded)
    end)

    it("prevents buffer name collision errors", function()
        for _ = 1, 5 do
            child.new_session()
            child.cmd("tabnew")
        end

        local session_count = child.lua_get([[
            vim.tbl_count(require("agentic.session_registry").by_id)
        ]])

        assert.equal(5, session_count)
    end)

    it("panel names keep their panel as the tail", function()
        child.open_session("sid-1")

        for _, panel in ipairs({ "input", "code", "files", "todos" }) do
            assert.equal(panel, get_panel_basename(panel))
        end
    end)
end)
