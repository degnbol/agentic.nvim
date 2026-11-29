local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

--- Lua run in each child once session `one` is open: a second session `_G.s2`
--- on the same provider. A session with no prompt is replaced by the next
--- one shown in its place, so `_G.s1` gets one.
local SESSIONS = [[
_G.s1 = require("agentic.session_registry").current()
_G.s1.chat_history:add_message({
    type = "user",
    text = "earlier",
    timestamp = 0,
    provider_name = "p",
})
require("agentic").new_session({ auto_add_to_context = false })
_G.s2 = require("agentic.session_registry").current()
]]

--- Lua run in each child once the second session's pi process has started:
--- answers its setup as `two`. Turns are recorded in `_G.sent` as
--- `{ session = <session id>, provider = <provider>, text = … }` instead of
--- going to the provider.
local READY = [[
require("tests.mocks.pi_process_mock").last():answer_setup("two")
_G.sent = {}
_G.ready = function(s)
    s._dispatch_turn = function(this, prompt)
        table.insert(_G.sent, {
            session = this.session_id,
            provider = this.agent.provider_name,
            text = prompt[#prompt].text,
        })
    end
end
_G.ready(_G.s1)
_G.ready(_G.s2)
_G.limit = _G.s1.agent.usage_limit
]]

describe("usage limit", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.open_session("one")
        child.lua(SESSIONS)
        child.flush()
        child.lua(READY)
    end)

    after_each(function()
        child.stop()
    end)

    it(
        "holds every session on the provider, and its lift drains each",
        function()
            child.lua([[
_G.s1:_queue_input("first queued")
_G.s2:_queue_input("second queued")
_G.limit:hold(os.time() + 3600)
_G.drained = { _G.s1:_drain_queue(), _G.s2:_drain_queue() }
_G.reasons = {
    _G.s1:_submit_defer_reason("x"),
    _G.s2:_submit_defer_reason("x"),
}
_G.limit:_lift()
]])
            child.flush()

            assert.same({ false, false }, child.lua_get("_G.drained"))
            assert.same(
                { "usage_limited", "usage_limited" },
                child.lua_get("_G.reasons")
            )
            local sent = child.lua_get("_G.sent")
            table.sort(sent, function(a, b)
                return a.session < b.session
            end)
            local PROVIDER = "pi"
            assert.same({
                { session = "one", provider = PROVIDER, text = "first queued" },
                {
                    session = "two",
                    provider = PROVIDER,
                    text = "second queued",
                },
            }, sent)
        end
    )
end)
