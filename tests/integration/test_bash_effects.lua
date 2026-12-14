local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("a bash call's file effects", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua([[
_G.Pi = require("tests.mocks.pi_process_mock")
_G.session_dir = vim.fn.tempname()
vim.fn.mkdir(_G.session_dir, "p")
_G.session_dir = vim.uv.fs_realpath(_G.session_dir)
vim.cmd.cd(_G.session_dir)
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

    it("records the known paths of its decision record, once it ran", function()
        child.lua([[
_G.pi:emit({ {
    type = "tool_execution_start", toolCallId = "b1", toolName = "bash",
    args = { command = "rm x; rm y" },
} })
_G.pi:decide({
    toolCallId = "b1",
    input = { command = "rm x; rm y" },
    effects = {
        { kind = "write", mode = "delete", path = _G.session_dir .. "/x" },
        { kind = "write", mode = "delete", path = "y" },
        { kind = "write", mode = "modify" },
    },
})
_G.pi:emit({ {
    type = "tool_execution_end", toolCallId = "b1", toolName = "bash",
    result = { content = { { type = "text", text = "" } } },
    isError = false, durationMs = 5,
} })
]])
        child.flush()

        assert.same(
            {
                {
                    path = child.lua_get("_G.session_dir") .. "/x",
                    op = "delete",
                },
                {
                    path = child.lua_get("_G.session_dir") .. "/y",
                    op = "delete",
                },
            },
            child.lua_get([[vim.tbl_map(function(row)
    return { path = row.path, op = row.op }
end, _G.s.file_activity:rows())]])
        )
    end)
end)
