local assert = require("tests.helpers.assert")
local AgentConfigOptions = require("agentic.agent_config_options")
local AgentView = require("agentic.ui.agent_view")
local ChatBuffer = require("agentic.ui.chat_buffer")

describe("agentic.ui.AgentView", function()
    --- @type integer
    local bufnr
    --- @type agentic.ui.AgentView
    local view

    before_each(function()
        bufnr = vim.api.nvim_create_buf(false, true)
        ChatBuffer.setup(bufnr)
        view = AgentView:new(bufnr)
    end)

    after_each(function()
        vim.api.nvim_buf_delete(bufnr, { force = true })
    end)

    --- @return string[]
    local function lines()
        return vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
    end

    --- Options offering `models`, running `current` at an `Effort: High`
    --- thought level.
    --- @param models agentic.ConfigOption.Option[]
    --- @param current string|nil
    --- @return agentic.AgentConfigOptions
    local function offering(models, current)
        local noop = function() end
        local options = AgentConfigOptions:new(noop, noop)
        options:set_options({
            {
                id = "model",
                category = "model",
                currentValue = current or "",
                description = "",
                name = "Model",
                options = models,
            },
            {
                id = "effort",
                category = "thought_level",
                currentValue = "high",
                description = "",
                name = "Effort",
                options = { { value = "high", name = "High" } },
            },
        })
        return options
    end

    describe("announce_model", function()
        it("writes bold name · id and the description", function()
            local options = offering({
                { value = "m", name = "M", description = "M's description" },
            })

            view:announce_model(options, "m")

            assert.truthy(vim.tbl_contains(lines(), "**Loaded M** · m"))
            assert.truthy(vim.tbl_contains(lines(), "M's description"))
        end)

        it("adds the thought level of the current model", function()
            local options =
                offering({ { value = "m", name = "M", description = "" } }, "m")

            view:announce_model(options, "m")

            assert.truthy(
                vim.tbl_contains(lines(), "**Loaded M** · m · Effort: High")
            )
        end)

        it("writes nothing for a nil model", function()
            local before = lines()

            view:announce_model(offering({}), nil)

            assert.same(before, lines())
        end)
    end)

    describe("tool calls", function()
        --- @type agentic.PermissionCause[]
        local causes = { { code = "kind", subject = "read" } }

        --- Write call `t1` without a status.
        --- @param kind string
        --- @param argument string
        --- @param call_causes agentic.PermissionCause[]|nil
        --- @return agentic.ui.MessageWriter.ToolCallBlock written
        local function write(kind, argument, call_causes)
            local call = {
                tool_call_id = "t1",
                kind = kind,
                argument = argument,
                causes = call_causes,
            }
            return view:write_tool_call(
                call --[[@as agentic.ui.MessageWriter.ToolCallBlock]]
            )
        end

        it("writes a call as pending, with its causes", function()
            local written = write("read", "/a.lua", causes)

            assert.equal("pending", written.status)
            assert.equal("pending", view.writer.tool_call_blocks.t1.status)
            assert.same(causes, view.writer.tool_call_blocks.t1.causes)
        end)

        it("normalises a read's line range out of its argument", function()
            local written = write("read", "/a.lua (1 - 10)", nil)

            assert.equal("/a.lua", written.argument)
        end)

        it("normalises an update with the block's kind", function()
            write("execute", "ls", nil)

            local applied = view:update_tool_call({
                tool_call_id = "t1",
                status = "completed",
                body = { "```", "out", "```" },
            })

            assert.same({ "out" }, applied.body)
        end)

        it("keeps the block's first rejection line", function()
            write("execute", "ls", nil)
            view:update_tool_call({
                tool_call_id = "t1",
                status = "failed",
                rejection = "first",
            })

            local applied = view:update_tool_call({
                tool_call_id = "t1",
                status = "failed",
                rejection = "second",
            })

            assert.is_nil(applied.rejection)
            assert.equal("first", view.writer.tool_call_blocks.t1.rejection)
        end)
    end)
end)
