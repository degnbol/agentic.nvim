local assert = require("tests.helpers.assert")
local BufferNames = require("agentic.utils.buffer_names")

describe("agentic.utils.BufferNames", function()
    it("reads back every name it formats", function()
        --- @type agentic.BufferNames.Parts[]
        local cases = {
            { key = "8e1f-uuid" },
            { key = "3" },
            { key = "8e1f-uuid", part = "files" },
        }
        for _, parts in ipairs(cases) do
            local name = BufferNames.format(parts)
            assert.same(parts, BufferNames.parse(name))
            assert.equal(name, BufferNames.format(BufferNames.parse(name)))
        end
    end)

    it("formats the chat as the key alone", function()
        assert.equal("agentic://abc", BufferNames.format({ key = "abc" }))
    end)

    it("reads each panel as a part", function()
        for _, panel in ipairs(BufferNames.PANELS) do
            assert.same(
                { key = "k", part = panel },
                BufferNames.parse("agentic://k/" .. panel)
            )
        end
    end)

    it("refuses malformed names", function()
        for _, name in ipairs({
            "agentic://",
            "agentic:///files",
            "agentic://k/",
            "agentic://k//input",
            "agentic://k/s",
            "agentic://k/agent",
            "agentic://k/s/input",
            "agentic://k/subagent",
            "agentic://k/subagent/s/files",
            "agentic://k/subagent/s/input",
            "agentic://k/subagent/s",
            "agentic://k/other/s",
            "agentic://k/files/input",
            "other://k",
            "/tmp/agentic://k",
        }) do
            assert.is_nil(BufferNames.parse(name))
        end
    end)
end)
