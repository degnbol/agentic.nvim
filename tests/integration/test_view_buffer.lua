local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe(":Agentic view", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua([[
_G.Pi = require("tests.mocks.pi_process_mock")
vim.cmd("Agentic")
]])
        child.flush()
        child.lua([[
_G.s = require("agentic.session_registry").current()
_G.pi = _G.Pi.last()
_G.pi:answer_setup("sid")
]])
        child.flush()
    end)

    after_each(function()
        child.stop()
    end)

    --- The messages of the prompts the last pi process has not answered.
    --- @return string[]
    local function prompts()
        return child.lua_get([[vim.iter(_G.Pi.last().requests)
    :filter(function(r) return r.command.type == "prompt" end)
    :map(function(r) return r.command.message end)
    :totable()]])
    end

    --- @return string[]
    local function view_lines()
        return child.lua_get(
            [[vim.api.nvim_buf_get_lines(_G.s._views["tool:bash"].bufnr, 0, -1, false)]]
        )
    end

    it("shows each member call from its start, updated at its end", function()
        child.lua([[vim.cmd("vert Agentic view tool:bash")]])
        assert.same({ "/view open tool:bash" }, prompts())
        child.lua([[
_G.pi:answer("prompt", { disposition = "handled" })
_G.pi:ui_request({
    id = "w1", method = "setWidget", widgetKey = "agentic-view:tool:bash",
    widgetLines = { '{"type":"reset"}' },
})
_G.pi:ui_request({
    id = "w2", method = "setWidget", widgetKey = "agentic-view:tool:bash",
    widgetLines = { '{"type":"add","toolCallId":"b1"}' },
})
_G.pi:emit({ {
    type = "tool_execution_start", toolCallId = "b1", toolName = "bash",
    args = { command = "echo first" },
} })
]])
        child.flush()
        assert.equal(
            child.lua_get([[_G.s._views["tool:bash"].bufnr]]),
            child.lua_get("vim.api.nvim_get_current_buf()")
        )
        assert.is_true(vim.list_contains(view_lines(), "echo first"))

        child.lua([[
_G.pi:emit({ {
    type = "tool_execution_end", toolCallId = "b1", toolName = "bash",
    result = { content = { { type = "text", text = "out-line" } } },
    isError = false, durationMs = 5,
} })
]])
        child.flush()
        assert.is_true(vim.list_contains(view_lines(), "out-line"))
    end)

    it("opens again in a new pi session, and closes when wiped", function()
        child.lua([[
vim.cmd("vert Agentic view tool:bash")
_G.pi:answer("prompt", { disposition = "handled" })
_G.s:new_session()
]])
        child.flush()
        child.lua([[_G.Pi.last():answer_setup("sid2")]])
        child.flush()
        assert.same({ "/view open tool:bash" }, prompts())

        child.lua([[
_G.Pi.last():answer("prompt", { disposition = "handled" })
vim.cmd("bwipeout")
]])
        assert.same({ "/view close tool:bash" }, prompts())
        assert.is_true(child.lua_get([[_G.s._views["tool:bash"] == nil]]))
    end)

    it("closes when deleted, and opens anew", function()
        child.lua([[
vim.cmd("vert Agentic view tool:bash")
_G.pi:answer("prompt", { disposition = "handled" })
vim.cmd("bdelete")
]])
        assert.same({ "/view close tool:bash" }, prompts())
        child.lua([[
_G.pi:answer("prompt", { disposition = "handled" })
vim.cmd("vert Agentic view tool:bash")
_G.pi:answer("prompt", { disposition = "handled" })
_G.pi:ui_request({
    id = "w1", method = "setWidget", widgetKey = "agentic-view:tool:bash",
    widgetLines = { '{"type":"reset"}', '{"type":"add","toolCallId":"b1"}' },
})
_G.pi:emit({ {
    type = "tool_execution_start", toolCallId = "b1", toolName = "bash",
    args = { command = "echo again" },
} })
]])
        child.flush()
        assert.is_true(vim.list_contains(view_lines(), "echo again"))
    end)
end)
