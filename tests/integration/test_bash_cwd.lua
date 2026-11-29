local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("a bash call starts in the session's cwd", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        -- The child starts clean, without the zsh parser this process has.
        local parser = vim.api.nvim_get_runtime_file("parser/zsh.so", false)[1]
        child.lua("vim.opt.rtp:append(...)", {
            vim.fn.fnamemodify(parser, ":h:h"),
        })
        child.lua([[
_G.Pi = require("tests.mocks.pi_process_mock")
-- The session's dir holds `run.sh`. The editor's dir, after a `:cd`, holds
-- nothing.
_G.session_dir = vim.fn.tempname()
vim.fn.mkdir(_G.session_dir, "p")
_G.session_dir = vim.uv.fs_realpath(_G.session_dir)
vim.fn.writefile({ "ls" }, _G.session_dir .. "/run.sh")
_G.editor_dir = vim.fn.tempname()
vim.fn.mkdir(_G.editor_dir, "p")
vim.cmd.cd(_G.session_dir)
vim.cmd("Agentic")
]])
        child.flush()
        child.lua([[
_G.s = require("agentic.session_registry").current()
_G.pi = _G.Pi.last()
_G.pi:answer_setup("sid")
vim.cmd.cd(_G.editor_dir)
]])
        child.flush()
    end)

    after_each(function()
        child.stop()
    end)

    it("reads a relative script from the session's cwd", function()
        child.lua([[
local input = { command = "zsh run.sh" }
_G.pi:emit({ {
    type = "tool_execution_start", toolCallId = "b1", toolName = "bash", args = input,
} })
-- From the event loop, as pi's request arrives: the parse waits on a
-- subprocess, which an RPC call cannot.
vim.schedule(function()
    _G.pi:ask_permission("u1", {
        agentId = "sid", toolCallId = "b1", toolName = "bash", input = input, cwd = _G.session_dir,
    })
end)
]])
        child.flush()
        assert.equal(
            child.lua_get("_G.s._cwd"),
            child.lua_get("_G.session_dir")
        )
        assert.is_false(child.lua_get("vim.fn.getcwd() == _G.session_dir"))
        assert.same(
            { value = "allow_once" },
            child.lua_get("_G.pi.ui_responses[1].response")
        )
    end)

    it("records a relative path the command deletes", function()
        child.lua([[
-- From the event loop, as pi's events arrive: the parse waits on a
-- subprocess, which an RPC call cannot.
vim.schedule(function() _G.pi:emit({
    {
        type = "tool_execution_start", toolCallId = "b1", toolName = "bash",
        args = { command = "rm x" },
    },
    {
        type = "tool_execution_end", toolCallId = "b1", toolName = "bash",
        result = { content = { { type = "text", text = "" } } },
        isError = false, durationMs = 5,
    },
}) end)
]])
        child.flush()

        assert.same(
            {
                {
                    path = child.lua_get("_G.session_dir") .. "/x",
                    op = "delete",
                },
            },
            child.lua_get([[vim.tbl_map(function(row)
    return { path = row.path, op = row.op }
end, _G.s.file_activity:rows())]])
        )
    end)
end)
