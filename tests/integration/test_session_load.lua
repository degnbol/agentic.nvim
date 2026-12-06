local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

--- Occurrences of plain `needle` in `text`.
--- @param text string
--- @param needle string
--- @return integer
local function count(text, needle)
    local n, init = 0, 1
    while true do
        local i = text:find(needle, init, true)
        if not i then
            return n
        end
        n, init = n + 1, i + #needle
    end
end

describe("load", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua([[
vim.cmd("Agentic")
_G.s = require("agentic.session_registry").current()
_G.Pi = require("tests.mocks.pi_process_mock")
_G.Sessions = require("tests.mocks.pi_sessions_mock")
--- The sessions the pi processes resume, oldest process first. A process
--- started without `--session` adds nothing.
_G.loads = function()
    local ids = {}
    for _, p in ipairs(_G.Pi.processes) do
        table.insert(ids, p:resumed_session())
    end
    return ids
end
--- A session branch: a prompt, a read with a permission decision, a reply.
_G.entries = {
    { type = "message", id = "u1", parentId = nil,
      message = { role = "user", content = "first prompt" } },
    { type = "message", id = "a1", parentId = "u1",
      message = { role = "assistant", content = {
          { type = "toolCall", id = "t1", name = "read", arguments = { path = "a.txt" } },
      } } },
    { type = "custom", id = "d1", parentId = "a1", customType = "agentic-permission",
      data = { toolCallId = "t1", allow = true, causes = { { code = "grant" } },
               input = {}, readOnly = true, leaves = {}, effects = {} } },
    { type = "message", id = "r1", parentId = "d1",
      message = { role = "toolResult", toolCallId = "t1", toolName = "read",
                  content = { { type = "text", text = "body" } }, isError = false, durationMs = 3 } },
    { type = "message", id = "a2", parentId = "r1",
      message = { role = "assistant", content = { { type = "text", text = "done text" } } } },
}
--- Answer the load's setup and its `get_entries` with `_G.entries`.
_G.answer_load = function(id)
    local pi = _G.Pi.resuming(id)
    pi:answer_setup(id)
    pi:answer("get_entries", { entries = _G.entries, leafId = "a2" })
end
_G.chat = function()
    return table.concat(vim.api.nvim_buf_get_lines(_G.s.widget.buf_nrs.agent, 0, -1, false), "\n")
end
]])
        child.flush()
    end)

    after_each(function()
        child.stop()
    end)

    it(
        "load_acp_session shows an open session instead of loading it",
        function()
            child.lua([[_G.s.session_id = "sid-open"]])
            child.cmd("tabnew")

            child.lua([[require("agentic").load_acp_session("sid-open")]])
            child.flush()

            assert.equal(
                1,
                child.lua_get(
                    [[vim.tbl_count(require("agentic.session_registry").by_id)]]
                )
            )
            assert.equal(
                child.lua_get("_G.s.widget.buf_nrs.agent"),
                child.api.nvim_get_current_buf()
            )
            assert.same({}, child.lua_get("_G.loads()"))
        end
    )

    it("names the chat after the pi session at once", function()
        child.lua([[_G.s:load_acp_session("sid-x", "/tmp")]])

        assert.same({ "sid-x" }, child.lua_get("_G.loads()"))
        assert.equal("sid-x", child.lua_get("_G.s.session_id"))
        assert.equal(
            "agentic://sid-x",
            child.lua_get(
                "vim.api.nvim_buf_get_name(_G.s.widget.buf_nrs.agent)"
            )
        )
    end)

    it("renders the branch once pi answers, not before", function()
        child.lua([[_G.s:_do_load_acp_session("sid-x", "/tmp")]])
        child.flush()
        child.lua([[_G.Pi.resuming("sid-x"):answer_setup("sid-x")]])
        child.flush()

        assert.equal(0, count(child.lua_get("_G.chat()"), "first prompt"))
        assert.equal("loading", child.lua_get([[_G.s:_busy_reason()]]))

        child.lua(
            [[_G.Pi.of("sid-x"):answer("get_entries", { entries = _G.entries, leafId = "a2" })]]
        )
        child.flush()

        local chat = child.lua_get("_G.chat()")
        assert.equal(1, count(chat, "first prompt"))
        assert.equal(1, count(chat, "done text"))
        assert.same(
            { { code = "grant" } },
            child.lua_get([[_G.s.message_writer.tool_call_blocks.t1.causes]])
        )
        assert.is_false(child.lua_get("_G.s._loading"))
        assert.is_true(child.lua_get([[_G.s.tail_lines._step == nil]]))
    end)

    it("links a forked session to its source above the branch", function()
        child.lua([[
_G.Sessions.parents["sid-x"] = "sid-source-12345678"
_G.s:_do_load_acp_session("sid-x", "/tmp")
]])
        child.flush()
        child.lua([[_G.answer_load("sid-x")]])
        child.flush()

        local chat = child.lua_get("_G.chat()")
        assert.truthy(chat:find("agentic://sid-source-12345678", 1, true))
        assert.is_true(
            chat:find("sid-source", 1, true)
                < chat:find("first prompt", 1, true)
        )
    end)

    it("starts an empty session in the same cwd after an error", function()
        child.lua([[
require("agentic.utils.logger").notify = function() end
_G.s:_do_load_acp_session("sid-x", "/tmp")
]])
        child.flush()
        child.lua([[_G.Pi.resuming("sid-x"):fail("get_state", "gone")]])
        child.flush()
        child.lua([[_G.Pi.last():answer_setup("sid-new")]])
        child.flush()

        assert.equal("sid-new", child.lua_get("_G.s.session_id"))
        assert.equal(
            vim.uv.fs_realpath("/tmp"),
            child.lua_get("vim.uv.fs_realpath(_G.s:cwd())")
        )
    end)

    it("ignores the load callback after /new", function()
        child.lua([[
_G.s:_do_load_acp_session("sid-x", "/tmp")
_G.s:new_session()
_G.Pi.last():answer_setup("sid-new")
]])
        child.flush()
        child.lua([[_G.Pi.resuming("sid-x"):answer_setup("sid-x")]])
        child.flush()

        assert.equal("sid-new", child.lua_get("_G.s.session_id"))
        assert.equal(0, count(child.lua_get("_G.chat()"), "first prompt"))
        assert.is_false(child.lua_get("_G.s._loading"))
    end)

    it("keeps a loading chat that no window shows", function()
        child.lua([[_G.s:_do_load_acp_session("sid-x", "/tmp")]])
        child.flush()
        child.lua([[
_G.Pi.resuming("sid-x"):answer_setup("sid-x")
local win = vim.fn.bufwinid(_G.s.widget.buf_nrs.agent)
vim.api.nvim_win_set_buf(win, vim.api.nvim_create_buf(true, true))
]])
        child.flush()

        assert.is_false(child.lua_get("_G.s.destroyed"))
        child.lua(
            [[_G.Pi.of("sid-x"):answer("get_entries", { entries = _G.entries, leafId = "a2" })]]
        )
        child.flush()
        assert.equal(1, count(child.lua_get("_G.chat()"), "first prompt"))
    end)

    it("writes a turn after the load below the branch", function()
        child.lua([[_G.s:_do_load_acp_session("sid-x", "/tmp")]])
        child.flush()
        child.lua([[_G.answer_load("sid-x")]])
        child.flush()
        child.lua([[
_G.s:_handle_input_submit("go on")
_G.Pi.of("sid-x"):answer("prompt", {})
_G.Pi.of("sid-x"):emit(_G.Pi.run_events({ text = "live reply" }))
]])
        child.flush()

        local chat = child.lua_get("_G.chat()")
        assert.equal(1, count(chat, "live reply"))
        assert.is_true(chat:find("done text") < chat:find("live reply"))
    end)

    it("prompts for a live edit after a load", function()
        child.lua([[
_G.path = vim.fn.tempname()
vim.fn.writefile({ "a", "z" }, _G.path)
_G.s:_do_load_acp_session("sid-x", "/tmp")
]])
        child.flush()
        child.lua([[_G.answer_load("sid-x")]])
        child.flush()

        child.lua([[
local input = { path = _G.path, edits = { { oldText = "z", newText = "z\nw" } } }
local pi = _G.Pi.of("sid-x")
pi:emit({ {
    type = "tool_execution_start", toolCallId = "live", toolName = "edit", args = input,
} })
pi:ask_permission("u1", { toolCallId = "live", toolName = "edit", input = input, cwd = "/tmp" })
]])

        assert.equal(
            "live",
            child.lua_get(
                [[_G.s.permission_manager.current_request.toolCallId]]
            )
        )
        child.lua([[vim.fs.rm(_G.path)]])
    end)

    it(":e renders the chat again from pi's entries", function()
        child.lua([[_G.s:_do_load_acp_session("sid-x", "/tmp")]])
        child.flush()
        child.lua([[_G.answer_load("sid-x")]])
        child.flush()

        child.lua([[
vim.api.nvim_set_current_buf(_G.s.widget.buf_nrs.agent)
vim.cmd("edit")
]])
        child.flush()
        child.lua(
            [[_G.Pi.of("sid-x"):answer("get_entries", { entries = _G.entries, leafId = "a2" })]]
        )
        child.flush()

        assert.equal(1, count(child.lua_get("_G.chat()"), "first prompt"))
    end)
end)
