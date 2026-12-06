local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")
local MiniTest = require("mini.test")

describe("agentic.ui.CodeSelection", function()
    local CodeSelection = require("agentic.ui.code_selection")

    --- @type integer
    local bufnr
    --- @type agentic.ui.CodeSelection
    local code_selection
    --- @type TestSpy
    local on_change_spy

    --- The editor cwd, which a panel buffer without an owner shows paths
    --- relative to.
    local cwd = vim.fn.getcwd()

    --- @param lines string[]
    --- @return agentic.Selection
    local function selection_of(lines)
        return {
            lines = lines,
            start_line = 10,
            end_line = 9 + #lines,
            file_path = cwd .. "/test.lua",
            file_type = "lua",
        }
    end

    before_each(function()
        bufnr = vim.api.nvim_create_buf(false, true)
        on_change_spy = spy.new(function() end)
        code_selection = CodeSelection:new(function()
            return bufnr
        end, on_change_spy --[[@as function]])
    end)

    after_each(function()
        if bufnr and vim.api.nvim_buf_is_valid(bufnr) then
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end
    end)

    describe("add", function()
        it("adds selections in order", function()
            local selection1 = selection_of({ "function a()" })
            local selection2 = selection_of({ "function b()" })

            code_selection:add(selection1)
            code_selection:add(selection2)

            assert.same({ selection1, selection2 }, code_selection:take())
        end)

        it("does not add selection with empty lines", function()
            code_selection:add(selection_of({}))

            assert.is_true(code_selection:is_empty())
            assert.spy(on_change_spy).was.called(0)
        end)
    end)

    describe("fence_rows", function()
        it("opens with the file type and location", function()
            assert.same(
                {
                    "```lua test.lua#L10-L11",
                    "local x = 1",
                    "return x",
                    "```",
                },
                CodeSelection.fence_rows(
                    selection_of({ "local x = 1", "return x" }),
                    cwd
                )
            )
        end)

        it("keeps blank lines", function()
            assert.same(
                { "```lua test.lua#L10-L12", "a", "", "b", "```" },
                CodeSelection.fence_rows(selection_of({ "a", "", "b" }), cwd)
            )
        end)

        it("fences past a ``` line in the snippet", function()
            assert.same(
                {
                    "````lua test.lua#L10-L12",
                    "```",
                    "x",
                    "```",
                    "````",
                },
                CodeSelection.fence_rows(
                    selection_of({ "```", "x", "```" }),
                    cwd
                )
            )
        end)

        it("shows the path relative to the given cwd", function()
            local selection = selection_of({ "x" })
            selection.file_path = "/project/lua/a.lua"
            assert.equal(
                "```lua lua/a.lua#L10-L10",
                CodeSelection.fence_rows(selection, "/project")[1]
            )
        end)
    end)

    describe("get_selected_text", function()
        it("keeps the absolute buffer name across a :cd", function()
            local Attachments = require("agentic.attachments")
            local BufHelpers = require("agentic.utils.buf_helpers")
            local dir = vim.fn.tempname()
            vim.fn.mkdir(dir, "p")
            local file = dir .. "/sel.lua"
            local source = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_name(source, file)
            vim.api.nvim_buf_set_lines(source, 0, -1, false, { "a", "b" })
            local previous_buf = vim.api.nvim_get_current_buf()
            local previous_cwd = vim.fn.getcwd()
            vim.api.nvim_set_current_buf(source)
            vim.cmd.cd(dir)
            local mode_stub = spy.stub(vim.fn, "mode")
            mode_stub:returns("V")
            local getpos_stub = spy.stub(vim.fn, "getpos")
            getpos_stub:invokes(function(mark)
                return { 0, mark == "v" and 1 or 2, 1, 0 }
            end)
            local esc_stub = spy.stub(BufHelpers, "feed_ESC_key")
            MiniTest.finally(function()
                mode_stub:revert()
                getpos_stub:revert()
                esc_stub:revert()
                vim.cmd.cd(previous_cwd)
                vim.api.nvim_set_current_buf(previous_buf)
                vim.api.nvim_buf_delete(source, { force = true })
                vim.fn.delete(dir, "rf")
            end)

            local selection = CodeSelection.get_selected_text() --[=[@as agentic.Selection]=]
            vim.cmd.cd(previous_cwd)

            file = vim.api.nvim_buf_get_name(source)
            assert.equal(file, selection.file_path)
            assert.truthy(
                Attachments.selection(selection)
                    :find("<path>" .. file .. "</path>", 1, true)
            )
        end)
    end)

    it(
        "renders a selection containing a fence as one removable block",
        function()
            code_selection:add(selection_of({ "```", "x", "```" }))
            code_selection:add(selection_of({ "y" }))

            code_selection:remove_rows(3, 3)

            assert.same(
                { "```lua test.lua#L10-L10", "y", "```" },
                vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            )
        end
    )
end)
