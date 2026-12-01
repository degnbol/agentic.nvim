local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("a chat moved to a new agent session", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua([[
vim.cmd("Agentic")
_G.Registry = require("agentic.session_registry")
_G.ChatHistory = require("agentic.ui.chat_history")
_G.s = _G.Registry.current()
_G.first_cid = _G.s.chat_history.chat_id
_G.Pi = require("tests.mocks.pi_process_mock")
_G.name = function(bufnr)
    return vim.api.nvim_buf_get_name(bufnr)
end
]])
        child.flush()
        child.lua([[
_G.s:new_session()
_G.cid = _G.s.chat_history.chat_id
_G.name_before_new = _G.name(_G.s.widget.buf_nrs.agent)
_G.Pi.last():answer_setup("sid-first")
]])
        child.flush()
        child.lua([[
_G.s.chat_history.timestamp = 1000
_G.s.chat_history:add_message({
    type = "user", text = "go", timestamp = 0, provider_name = "p",
})
vim.cmd("tabnew")
]])
    end)

    after_each(function()
        child.stop()
    end)

    --- Assert the chat runs as `sid-next` under its chat id: same chat id,
    --- creation time, buffer names and one session file holding `sid-next`.
    local function assert_same_chat()
        assert.equal("sid-next", child.lua_get("_G.s.session_id"))
        assert.is_true(child.lua_get("_G.s:chat_id() == _G.cid"))
        assert.equal(1000, child.lua_get("_G.s.chat_history.timestamp"))
        assert.is_true(
            child.lua_get(
                [[_G.name(_G.s.widget.buf_nrs.agent) == "agentic://" .. _G.cid]]
            )
        )
        child.lua("_G.s:_write_session()")
        assert.equal(
            "sid-next",
            child.lua_get([[_G.ChatHistory.read_saved(_G.cid).session_id]])
        )
        assert.same(
            {},
            child.lua_get([[_G.ChatHistory.find_files("sid-next")]])
        )
    end

    it(
        "names the buffers after the chat id before session/new returns",
        function()
            assert.truthy(child.lua_get("_G.cid"):match("^%x+$"))
            assert.is_true(
                child.lua_get([[_G.name_before_new == "agentic://" .. _G.cid]])
            )
            assert.is_true(
                child.lua_get(
                    [[_G.name(_G.s.widget.buf_nrs.agent) == "agentic://" .. _G.cid]]
                )
            )
        end
    )

    it("keeps the chat across a renewal", function()
        child.lua([[require("agentic.session_recovery").renew_session(_G.s)]])
        child.flush()
        child.lua([[_G.Pi.last():answer_setup("sid-next")]])
        child.flush()

        assert_same_chat()
    end)

    it("is found by its chat id", function()
        child.lua([[require("agentic.session_recovery").renew_session(_G.s)]])
        child.flush()
        child.lua([[_G.Pi.last():answer_setup("sid-next")]])
        child.flush()

        assert.is_true(
            child.lua_get([[_G.Registry.session_for_key(_G.cid) == _G.s]])
        )
    end)

    it("keeps the id it got at creation once the agent is ready", function()
        assert.is_true(child.lua_get("_G.first_cid == _G.cid"))
    end)

    it("/delete while the new session is created removes the file", function()
        child.lua([[
require("agentic.config").sessions.confirm_delete = false
_G.s:_write_session()
require("agentic.session_recovery").renew_session(_G.s)
_G.s:_delete_session()
]])

        assert.same({}, child.lua_get([[_G.ChatHistory.find_files(_G.cid)]]))
    end)
end)
