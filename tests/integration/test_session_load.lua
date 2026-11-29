local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("load", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua([[
vim.cmd("Agentic")
_G.s = require("agentic.session_registry").current()
_G.persists = 0
_G.s._persist_history = function() _G.persists = _G.persists + 1 end
_G.Pi = require("tests.mocks.pi_process_mock")
--- The sessions the pi processes resume, oldest process first. A process
--- started without `--session` adds nothing.
_G.loads = function()
    local ids = {}
    for _, p in ipairs(_G.Pi.processes) do
        table.insert(ids, p:resumed_session())
    end
    return ids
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

    it("loads a file under its name and sends its ACP id", function()
        child.lua([[
local saved = require("agentic.ui.chat_history"):new()
saved.chat_id = "chat-1"
saved.session_id = "acp-2"
saved.timestamp = 1000
saved:add_message({ type = "user", text = "q", timestamp = 0, provider_name = "p" })
assert(saved:save(vim.uv.fs_realpath("/tmp")) == nil)
_G.s:load_acp_session("chat-1")
_G.Pi.last():answer_setup("acp-2")
]])
        child.flush()

        assert.same({ "acp-2" }, child.lua_get("_G.loads()"))
        assert.equal("acp-2", child.lua_get("_G.s.session_id"))
        assert.equal("chat-1", child.lua_get("_G.s:chat_id()"))
        assert.equal(1000, child.lua_get("_G.s.chat_history.timestamp"))
        assert.equal(
            "agentic://chat-1",
            child.lua_get(
                "vim.api.nvim_buf_get_name(_G.s.widget.buf_nrs.agent)"
            )
        )
    end)

    it("sends a load deferred until the agent is ready", function()
        child.lua([[
local agent = _G.s.agent
local saved = require("agentic.ui.chat_history"):new()
saved.chat_id = "chat-1"
saved.session_id = "acp-2"
saved:add_message({ type = "user", text = "q", timestamp = 0, provider_name = "p" })
assert(saved:save(vim.uv.fs_realpath("/tmp")) == nil)
agent.state = "initializing"
vim.cmd("tabnew")
require("agentic").load_acp_session("chat-1")
_G.l = require("agentic.session_registry").session_for_key("chat-1")
_G.deferred = _G.l._pending_load ~= nil
_G.sent_early = #_G.loads() > 0
agent.state = "ready"
]])
        child.flush()

        assert.is_true(child.lua_get("_G.deferred"))
        assert.is_false(child.lua_get("_G.sent_early"))
        assert.same({ "acp-2" }, child.lua_get("_G.loads()"))
        assert.is_true(child.lua_get("_G.l._pending_load == nil"))
    end)

    it("records an edit range for a live edit after a load", function()
        child.lua([[
_G.path = vim.fn.tempname()
vim.fn.writefile({ "a", "z" }, _G.path)
_G.s:_do_load_acp_session("sid-x", "/tmp")
_G.Pi.resuming("sid-x"):answer_setup("sid-x")
]])
        child.flush()

        child.lua([[
local input = { path = _G.path, edits = { { oldText = "z", newText = "z\nw" } } }
local pi = _G.Pi.of("sid-x")
pi:emit({ {
    type = "tool_execution_start", toolCallId = "live", toolName = "edit", args = input,
} })
pi:ask_permission("u1", { agentId = "sid-x", toolCallId = "live", toolName = "edit", input = input })
]])

        assert.is_true(
            child.lua_get([[_G.s.permission_manager:has_edit_range("live")]])
        )
        child.lua([[vim.fs.rm(_G.path)]])
    end)
end)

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

describe("load from the session file", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua([[
vim.cmd("Agentic")
_G.s = require("agentic.session_registry").current()
_G.Pi = require("tests.mocks.pi_process_mock")
local ChatHistory = require("agentic.ui.chat_history")
_G.saves = 0
local save = ChatHistory.save
ChatHistory.save = function(...)
    _G.saves = _G.saves + 1
    return save(...)
end
_G.p = function(text) return { type = "user", text = text, timestamp = 1, provider_name = "p" } end
_G.a = function(text) return { type = "agent", text = text, provider_name = "p" } end
local saved = ChatHistory:new()
saved.chat_id = "sid-x"
saved.session_id = "sid-x"
saved.timestamp = 1000
saved.messages = {
    _G.p("first prompt"),
    { type = "tool_call", tool_call_id = "t1", kind = "read", status = "completed",
      argument = "a.txt", causes = { { code = "grant" } } },
    _G.a("done text"),
}
assert(saved:save(vim.uv.fs_realpath("/tmp")) == nil)
_G.saves = 0

_G.chat = function()
    return table.concat(vim.api.nvim_buf_get_lines(_G.s.widget.buf_nrs.agent, 0, -1, false), "\n")
end
]])
        child.flush()
    end)

    after_each(function()
        child.stop()
    end)

    it("renders the file before the agent answers", function()
        child.lua([[_G.s:_do_load_acp_session("sid-x", "/tmp")]])

        local chat = child.lua_get("_G.chat()")
        assert.equal(1, count(chat, "first prompt"))
        assert.equal(1, count(chat, "done text"))
        assert.same(
            { { code = "grant" } },
            child.lua_get([[_G.s.message_writer.tool_call_blocks.t1.causes]])
        )
        assert.equal("loading", child.lua_get([[_G.s:_busy_reason()]]))
        assert.equal(
            "loading session",
            child.lua_get([[_G.s.tail_lines._step]])
        )
    end)

    it("writes nothing and ends the loading state at the answer", function()
        child.lua([[_G.s:_do_load_acp_session("sid-x", "/tmp")]])
        child.flush()
        child.lua([[_G.Pi.resuming("sid-x"):answer_setup("sid-x")]])
        child.flush()

        assert.equal(0, child.lua_get("_G.saves"))
        assert.is_false(child.lua_get("_G.s._loading"))
        assert.is_true(child.lua_get([[_G.s.tail_lines._step == nil]]))
        assert.equal(1000, child.lua_get("_G.s.chat_history.timestamp"))
    end)

    it("shows the chat once after an error", function()
        child.lua([[
require("agentic.utils.logger").notify = function() end
_G.s:_do_load_acp_session("sid-x", "/tmp")
]])
        child.flush()
        child.lua([[_G.Pi.resuming("sid-x"):fail("get_state", "gone")]])
        child.flush()
        child.lua([[_G.Pi.last():answer_setup("sid-new")]])
        child.flush()

        assert.equal(1, count(child.lua_get("_G.chat()"), "first prompt"))
    end)

    it("ignores the load callback after /new", function()
        child.lua([[
_G.s:_do_load_acp_session("sid-x", "/tmp")
_G.s:new_session({ quiet_welcome = true })
_G.Pi.last():answer_setup("sid-new")
]])
        child.flush()
        child.lua([[_G.Pi.resuming("sid-x"):answer_setup("sid-x")]])
        child.flush()

        assert.equal("sid-new", child.lua_get("_G.s.session_id"))
        assert.equal(0, count(child.lua_get("_G.chat()"), "first prompt"))
        assert.equal(0, child.lua_get("#_G.s.chat_history.messages"))
    end)

    it(
        "ends the loading state when a new session supersedes the load",
        function()
            child.lua([[
_G.s:_do_load_acp_session("sid-x", "/tmp")
_G.s:new_session({ history = require("agentic.ui.chat_history"):new() })
]])

            assert.is_false(child.lua_get("_G.s._loading"))
        end
    )

    it("writes a turn after the load below the file", function()
        child.lua([[_G.s:_do_load_acp_session("sid-x", "/tmp")]])
        child.flush()
        child.lua([[
_G.Pi.resuming("sid-x"):answer_setup("sid-x")
_G.s:_send_synthetic_prompt("go on")
_G.Pi.of("sid-x"):answer("prompt", {})
_G.Pi.of("sid-x"):emit(_G.Pi.run_events({ text = "live reply" }))
]])
        child.flush()

        local chat = child.lua_get("_G.chat()")
        assert.equal(1, count(chat, "live reply"))
        assert.is_true(chat:find("done text") < chat:find("live reply"))
    end)
end)
