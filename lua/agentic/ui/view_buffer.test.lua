local assert = require("tests.helpers.assert")
local Renderer = require("agentic.ui.tool_call_renderer")
local ViewBuffer = require("agentic.ui.view_buffer")

describe("agentic.ui.ViewBuffer", function()
    --- @type table<string, agentic.ui.MessageWriter.ToolCallBlock>
    local blocks
    --- @type agentic.ui.ViewBuffer
    local view

    before_each(function()
        blocks = {}
        view = ViewBuffer:new("agentic-view://test", function(id)
            return blocks[id]
        end)
    end)

    after_each(function()
        view:destroy()
    end)

    --- A pending shell call that runs `command`.
    --- @param id string
    --- @param command string
    local function call(id, command)
        blocks[id] = {
            tool_call_id = id,
            kind = "execute",
            argument = command,
            status = "pending",
        }
    end

    --- @return string[]
    local function lines()
        return vim.api.nvim_buf_get_lines(view.bufnr, 0, -1, false)
    end

    --- The commands of the drawn blocks, in buffer order.
    --- @return string[]
    local function commands()
        return vim.tbl_filter(function(line)
            return line:match("^cmd%-") ~= nil
        end, lines())
    end

    --- @param ids string[]
    --- @return agentic.pi.PiViews.Delta[]
    local function adds(ids)
        return vim.tbl_map(function(id)
            return { type = "add", toolCallId = id }
        end, ids)
    end

    it("draws its members in add order", function()
        call("a", "cmd-a")
        call("b", "cmd-b")
        call("c", "cmd-c")
        view:apply(adds({ "b", "a", "c" }))
        assert.same({ "cmd-b", "cmd-a", "cmd-c" }, commands())
    end)

    it("erases a removed member", function()
        call("a", "cmd-a")
        call("b", "cmd-b")
        call("c", "cmd-c")
        view:apply(adds({ "a", "b", "c" }))
        view:apply({ { type = "remove", toolCallId = "b" } })
        assert.same({ "cmd-a", "cmd-c" }, commands())
    end)

    it("empties on reset, then takes new members", function()
        call("a", "cmd-a")
        call("b", "cmd-b")
        view:apply(adds({ "a" }))
        view:apply({ { type = "reset" }, { type = "add", toolCallId = "b" } })
        assert.same({ "cmd-b" }, commands())
    end)

    it("ignores rows and adds of a member it holds", function()
        call("a", "cmd-a")
        view:apply(adds({ "a" }))
        view:apply({
            { type = "add", toolCallId = "a" },
            { type = "row", key = "k", value = 1 },
        })
        assert.same({ "cmd-a" }, commands())
    end)

    it("draws a member whose block appears later in member order", function()
        call("b", "cmd-b")
        view:apply(adds({ "a", "b" }))
        assert.same({ "cmd-b" }, commands())

        call("a", "cmd-a")
        view:refresh("a")
        assert.same({ "cmd-a", "cmd-b" }, commands())
    end)

    it("draws a member's block again on refresh", function()
        call("a", "cmd-a")
        call("b", "cmd-b")
        view:apply(adds({ "a", "b" }))
        blocks.a.status = "completed"
        blocks.a.body = { "out-1", "out-2" }
        view:refresh("a")

        local all = lines()
        assert.is_true(vim.list_contains(all, "out-1"))
        assert.same({ "cmd-a", "cmd-b" }, commands())
    end)

    it("keeps one set of region signs per drawn block", function()
        call("a", "cmd-a")
        call("b", "cmd-b")
        view:apply(adds({ "a", "b" }))
        local function sign_count()
            return #vim.api.nvim_buf_get_extmarks(
                view.bufnr,
                Renderer.NS_DECORATIONS,
                0,
                -1,
                {}
            )
        end
        local drawn = sign_count()

        blocks.a.status = "completed"
        view:refresh("a")
        view:refresh("b")
        assert.equal(drawn, sign_count())
    end)

    it("ignores a refresh of a call it does not hold", function()
        call("a", "cmd-a")
        view:refresh("a")
        assert.same({}, commands())
    end)
end)
