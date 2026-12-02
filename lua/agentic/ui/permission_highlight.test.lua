local PermissionHighlight = require("agentic.ui.permission_highlight")
local Renderer = require("agentic.ui.tool_call_renderer")
local assert = require("tests.helpers.assert")

describe("agentic.ui.PermissionHighlight", function()
    local ns = vim.api.nvim_create_namespace("permission_highlight_test")
    local bufnr

    before_each(function()
        bufnr = vim.api.nvim_create_buf(false, true)
    end)

    after_each(function()
        vim.api.nvim_buf_delete(bufnr, { force = true })
    end)

    --- Write `lines` as one tool call block and apply the highlight.
    --- @param lines string[]
    --- @param command string
    --- @param ranges (integer[]|false)[]
    --- @return integer[][] marks `{ srow, scol, erow, ecol }` of each wash
    local function washes(lines, command, ranges)
        vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
        local extmark_id = vim.api.nvim_buf_set_extmark(
            bufnr,
            Renderer.NS_TOOL_BLOCKS,
            0,
            0,
            { end_row = #lines - 1 }
        )
        PermissionHighlight.apply(
            bufnr,
            ns,
            --- @diagnostic disable-next-line: missing-fields
            { extmark_id = extmark_id },
            command,
            ranges
        )
        local marks = {}
        for _, mark in
            ipairs(
                vim.api.nvim_buf_get_extmarks(
                    bufnr,
                    ns,
                    0,
                    -1,
                    { details = true }
                )
            )
        do
            table.insert(
                marks,
                { mark[2], mark[3], mark[4].end_row, mark[4].end_col }
            )
        end
        return marks
    end

    it("washes each range at its rows and columns", function()
        local marks = washes({
            "### cmd",
            "```bash",
            "ls &&",
            "rm -rf x",
            "```",
        }, "ls &&\nrm -rf x", { { 6, 14 } })

        assert.same({ { 3, 0, 3, 8 } }, marks)
    end)

    it("reaches past a fence row inside the command", function()
        local command = 'echo "\n```\n"; rm -rf /tmp/x'
        local marks = washes({
            "### echo",
            "````bash",
            'echo "',
            "```",
            '"; rm -rf /tmp/x',
            "````",
        }, command, { { #command - 13, #command } })

        assert.same({ { 4, 3, 4, 16 } }, marks)
    end)

    it("washes the whole command for a part with no range", function()
        local marks = washes({
            "### rm",
            "```bash",
            "rm -rf /tmp/x",
            "```",
        }, "rm -rf /tmp/x", { false })

        assert.same({ { 2, 0, 2, 13 } }, marks)
    end)

    it("washes the whole command when the fence shows other text", function()
        local marks = washes({
            "### rm",
            "```bash",
            "rm -rf /tmp/y",
            "```",
        }, "rm -rf /tmp/x", { { 0, 2 } })

        assert.same({ { 2, 0, 2, 13 } }, marks)
    end)
end)
