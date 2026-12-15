local MiniTest = require("mini.test")
local PermissionHighlight = require("agentic.ui.permission_highlight")
local Renderer = require("agentic.ui.tool_call_renderer")
local ShellFormat = require("agentic.utils.shell_format")
local ToolCallLayout = require("agentic.ui.tool_call_layout")
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

describe("agentic.ui.PermissionHighlight", function()
    local ns = vim.api.nvim_create_namespace("permission_highlight_test")
    local SPLIT = "cd /tmp/some/long/dir && ls -la"
        .. " && rm -rf /tmp/some/long/dir/build-output && echo finished"
    local IF = "if x; then rm -rf /tmp/a; fi"
    --- `shfmt -i 2` layouts of the commands the tests show.
    local FORMATTED = {
        [SPLIT] = "cd /tmp/some/long/dir &&\n  ls -la &&\n"
            .. "  rm -rf /tmp/some/long/dir/build-output &&\n  echo finished",
        [IF] = "if x; then\n  rm -rf /tmp/a\nfi",
    }
    local bufnr
    local format_stub

    before_each(function()
        bufnr = vim.api.nvim_create_buf(false, true)
        format_stub = spy.stub(ShellFormat, "format")
        format_stub:invokes(function(command)
            return FORMATTED[command] or command
        end)
    end)

    after_each(function()
        format_stub:revert()
        vim.api.nvim_buf_delete(bufnr, { force = true })
    end)

    --- Write the layout of `block` with a pending footer, as painted, and
    --- apply the highlight.
    --- @param block agentic.ui.MessageWriter.ToolCallBlock
    --- @param command string|nil
    --- @param ranges integer[][]
    --- @return integer[][] marks `{ srow, scol, erow, ecol }` of each highlight
    --- @return integer footer_row
    local function highlights(block, command, ranges)
        local layout = ToolCallLayout.build(block, 80, vim.fn.strwidth, "/")
        local lines = layout.lines
        lines[#lines] = " pending "
        vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
        block.extmark_id = vim.api.nvim_buf_set_extmark(
            bufnr,
            Renderer.NS_TOOL_BLOCKS,
            0,
            0,
            { end_row = #lines - 1 }
        )
        block.command_offset = layout.command_offset
        PermissionHighlight.apply(bufnr, ns, block, command, ranges)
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
        return marks, #lines - 1
    end

    --- @param command string
    --- @return agentic.ui.MessageWriter.ToolCallBlock
    local function execute(command)
        --- @type agentic.ui.MessageWriter.ToolCallBlock
        local block = {
            tool_call_id = "tc",
            status = "pending",
            kind = "execute",
            argument = command,
        }
        return block
    end

    --- The `{ start, end }` byte range of the first `part` in `text`.
    --- @param text string
    --- @param part string
    --- @return integer[]
    local function range_of(text, part)
        local start = text:find(part, 1, true)
        return { start - 1, start - 1 + #part }
    end

    it("highlights a part of a split command on its row", function()
        local rm = "rm -rf /tmp/some/long/dir/build-output"
        local marks, footer =
            highlights(execute(SPLIT), SPLIT, { range_of(SPLIT, rm) })

        assert.same({ { 4, 2, 4, 40 }, { footer, 0, footer, 9 } }, marks)
    end)

    it("highlights a part of an indented command that lost its `;`", function()
        local marks, footer =
            highlights(execute(IF), IF, { range_of(IF, "rm -rf /tmp/a;") })

        assert.same({ { 3, 2, 3, 15 }, { footer, 0, footer, 9 } }, marks)
    end)

    it("highlights only the footer without ranges", function()
        local marks, footer = highlights(execute(IF), IF, {})

        assert.same({ { footer, 0, footer, 9 } }, marks)
    end)

    it(
        "highlights only the footer when the rows show another command",
        function()
            local marks, footer = highlights(
                execute("rm -rf /tmp/y"),
                "rm -rf /tmp/x",
                { { 0, 2 } }
            )

            assert.same({ { footer, 0, footer, 9 } }, marks)
        end
    )

    it("highlights the footer of an edit block", function()
        --- @type agentic.ui.MessageWriter.ToolCallBlock
        local block = {
            tool_call_id = "tc-edit",
            status = "pending",
            kind = "edit",
            argument = "/tmp/a.txt",
        }
        local marks, footer = highlights(block, nil, {})

        assert.same({ { footer, 0, footer, 9 } }, marks)
    end)

    it("keeps the footer highlighted over a rewritten status", function()
        local _, footer = highlights(execute(IF), IF, {})

        vim.api.nvim_buf_set_text(
            bufnr,
            footer,
            0,
            footer,
            9,
            { " pending · 6s " }
        )

        local mark = vim.api.nvim_buf_get_extmarks(
            bufnr,
            ns,
            0,
            -1,
            { details = true }
        )[1]
        assert.same(
            { footer, 0, footer, #" pending · 6s " },
            { mark[2], mark[3], mark[4].end_row, mark[4].end_col }
        )
    end)

    it("draws the footer highlight over the status word", function()
        local Theme = require("agentic.theme")
        vim.api.nvim_set_hl(
            0,
            Theme.HL_GROUPS.UNAPPROVED_COMMAND,
            { bg = 0x123456 }
        )
        vim.api.nvim_set_hl(
            0,
            Theme.get_status_hl_group("pending"),
            { bg = 0x654321 }
        )
        local _, footer = highlights(execute(IF), IF, {})
        Renderer.apply_status_footer(bufnr, footer, "pending", nil)
        local winid = vim.api.nvim_get_current_win()
        local saved_buf = vim.api.nvim_win_get_buf(winid)
        MiniTest.finally(function()
            vim.api.nvim_win_set_buf(winid, saved_buf)
        end)
        vim.api.nvim_win_set_buf(winid, bufnr)
        vim.cmd.redraw()

        local status_col = vim.api
            .nvim_buf_get_lines(bufnr, footer, footer + 1, false)[1]
            :find("pending", 1, true) --[[@as integer]]
        local pos = vim.fn.screenpos(winid, footer + 1, status_col)
        local cell = vim.api.nvim__inspect_cell(1, pos.row - 1, pos.col - 1)

        assert.equal("p", cell[1])
        assert.equal(0x123456, cell[2].background)
    end)
end)
