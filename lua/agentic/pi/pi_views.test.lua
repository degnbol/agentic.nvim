local PiViews = require("agentic.pi.pi_views")
local assert = require("tests.helpers.assert")

--- A setWidget request of the view `id`.
--- @param id string
--- @param lines string[]|nil
--- @return table request
local function set_widget(id, lines)
    return {
        type = "extension_ui_request",
        id = "u1",
        method = "setWidget",
        widgetKey = "agentic-view:" .. id,
        widgetLines = lines,
    }
end

describe("agentic.pi.PiViews", function()
    describe("parse", function()
        it("reads one delta per line of a push", function()
            local push = PiViews.parse(set_widget("tool:bash", {
                '{"type":"reset"}',
                '{"type":"add","toolCallId":"a"}',
                '{"type":"remove","toolCallId":"b"}',
                '{"type":"row","key":"f","value":2}',
            }))
            assert.same({
                id = "tool:bash",
                deltas = {
                    { type = "reset" },
                    { type = "add", toolCallId = "a" },
                    { type = "remove", toolCallId = "b" },
                    { type = "row", key = "f", value = 2 },
                },
            }, push)
        end)

        it("has no deltas for a close", function()
            assert.same({ id = "failed" }, PiViews.parse(set_widget("failed")))
        end)

        it("reports a line that is not a valid delta", function()
            for _, line in ipairs({ "{", '{"type":"fly"}', '{"type":"add"}' }) do
                local push = PiViews.parse(set_widget("failed", { line }))
                assert.equal("failed", push.id)
                assert.is_nil(push.deltas)
                assert.is_true(push.error:find(line, 1, true) ~= nil)
            end
        end)

        it("is nil for other requests", function()
            assert.is_nil(PiViews.parse({
                method = "setWidget",
                widgetKey = "status",
                widgetLines = { '{"type":"reset"}' },
            }))
            assert.is_nil(PiViews.parse({
                method = "notify",
                widgetKey = "agentic-view:failed",
            }))
        end)
    end)
end)
