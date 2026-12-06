local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

--- A `/compact` and a prose block behind it, both submitted at once: the
--- compaction runs as a turn, and the block goes out only at its normal end.
describe("a submitted /compact", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.open_session("one")
        child.lua([[
_G.Pi = require("tests.mocks.pi_process_mock")
_G.s = require("agentic.session_registry").current()
vim.api.nvim_buf_set_lines(_G.s.widget.buf_nrs.input, 0, -1, false, { "/compact", "next" })
_G.s.widget.input_dispatch:submit()
]])
        child.flush()
    end)

    after_each(function()
        child.stop()
    end)

    --- The last line of each prompt the pi process got: the first prose
    --- block goes after the environment info.
    --- @return string[]
    local function prompts()
        return child.lua_get([[vim.tbl_map(function(command)
            return command.message:match("[^\n]*$")
        end, _G.Pi.sent_of("prompt"))]])
    end

    it("holds the queue when the compaction is cancelled", function()
        assert.equal(1, child.lua_get([[#_G.Pi.sent_of("compact")]]))
        child.lua([[
_G.s:stop_generation()
local process = _G.Pi.of("one")
process:answer("clear_queue")
process:answer("abort")
process:emit({
    { type = "compaction_start", reason = "manual" },
    { type = "compaction_end", reason = "manual", aborted = true },
})
process:fail("compact", "Compaction cancelled")
]])
        child.flush()

        assert.same({}, prompts())
        assert.equal(
            1,
            child.lua_get("_G.s.widget.input_dispatch:queued_block_count()")
        )
        assert.same(
            { "next" },
            child.lua_get(
                "vim.api.nvim_buf_get_lines(_G.s.widget.buf_nrs.input, 0, -1, false)"
            )
        )
    end)

    it("sends the next block after the compaction ends", function()
        child.lua([[
_G.Pi.of("one"):emit({
    { type = "compaction_start", reason = "manual" },
    {
        type = "compaction_end",
        reason = "manual",
        aborted = false,
        result = { summary = "S" },
    },
})
]])
        child.flush()
        assert.same({}, prompts())

        child.lua([[_G.Pi.of("one"):answer("compact", { summary = "S" })]])
        child.flush()

        assert.same({ "next" }, prompts())
    end)
end)
