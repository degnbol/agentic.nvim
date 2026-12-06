local assert = require("tests.helpers.assert")
local Attachments = require("agentic.attachments")

describe("agentic.Attachments", function()
    --- @param lines string[]
    --- @return agentic.Selection
    local function selection_of(lines)
        return {
            lines = lines,
            start_line = 10,
            end_line = 9 + #lines,
            file_path = "/tmp/a.lua",
            file_type = "lua",
        }
    end

    describe("selection", function()
        it("prefixes every snippet row with its line number", function()
            local text = Attachments.selection(selection_of({ "a", "", "b" }))
            local rows = vim.split(text, "\n")
            assert.truthy(vim.list_contains(rows, "Line 10: a"))
            assert.truthy(vim.list_contains(rows, "Line 11: "))
            assert.truthy(vim.list_contains(rows, "Line 12: b"))
        end)
    end)

    describe("parse", function()
        it("reads back a selection", function()
            local parsed = Attachments.parse(
                Attachments.selection(selection_of({ "local x = 1", "" }))
            )
            assert.same({
                {
                    kind = "selection",
                    path = "/tmp/a.lua",
                    line_start = 10,
                    line_end = 11,
                    lines = { "local x = 1", "" },
                },
            }, parsed.items)
            assert.equal("", parsed.input)
        end)

        it("reads a snippet that holds its close tags and fences", function()
            local lines = { "</snippet>", "</selected_code>", "```", "x" }
            local text = Attachments.selection(selection_of(lines))
                .. "\n\nafter"
            local parsed = Attachments.parse(text)
            assert.same(lines, parsed.items[1].lines)
            assert.equal("after", parsed.input)
        end)

        it("reads back a file", function()
            assert.same(
                { { kind = "file", path = "/tmp/b c.png" } },
                Attachments.parse(Attachments.file("/tmp/b c.png")).items
            )
        end)

        it("reads back a diagnostic, unescaped", function()
            local message = "Use <tag> & \"q\" 'a'\n</diagnostic>"
            local text = Attachments.diagnostic({
                bufnr = 1,
                lnum = 9,
                col = 4,
                severity = vim.diagnostic.severity.WARN,
                message = message,
                source = "lua_ls",
                code = 42,
                file_path = "/tmp/a.lua",
            })
            assert.same({
                {
                    kind = "diagnostic",
                    severity = "WARN",
                    source = "lua_ls",
                    code = "42",
                    path = "/tmp/a.lua",
                    line = 10,
                    column = 5,
                    message = message,
                },
            }, Attachments.parse(text).items)
        end)

        it("names a diagnostic without a file the unnamed buffer", function()
            local item = Attachments.parse(Attachments.diagnostic({
                bufnr = 1,
                lnum = 0,
                col = 0,
                severity = vim.diagnostic.severity.ERROR,
                message = "m",
                file_path = "",
            })).items[1]
            assert.equal("<unnamed buffer>", item.path)
            assert.is_nil(item.source)
            assert.is_nil(item.code)
        end)

        it("keeps elements after the first input text as input", function()
            local input = "see\n<file>/tmp/x</file>\n\nend"
            local parsed =
                Attachments.parse(Attachments.file("/tmp/a") .. "\n\n" .. input)
            assert.equal(1, #parsed.items)
            assert.equal(input, parsed.input)
        end)

        it("takes an input that starts with an element as one", function()
            local parsed = Attachments.parse("<file>/tmp/x</file>\nhello")
            assert.same({ { kind = "file", path = "/tmp/x" } }, parsed.items)
            assert.equal("hello", parsed.input)
        end)

        it("takes an element without its close tag as input", function()
            local text = "<selected_code>\n<path>/a</path>\nhello"
            local parsed = Attachments.parse(text)
            assert.same({}, parsed.items)
            assert.equal(text, parsed.input)
        end)
    end)
end)
