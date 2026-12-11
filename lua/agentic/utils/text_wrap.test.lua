local MarkdownConceal = require("tests.helpers.markdown_conceal")
local MathInjections = require("tests.helpers.math_injections")
local TextWrap = require("agentic.utils.text_wrap")
local assert = require("tests.helpers.assert")

local strwidth = vim.api.nvim_strwidth

describe("agentic.utils.TextWrap", function()
    local restore

    before_each(function()
        restore = MarkdownConceal.pin()
    end)

    after_each(function()
        restore()
    end)

    describe("wrap_prose", function()
        it("leaves short lines unchanged", function()
            local lines = { "hello world" }
            local result = TextWrap.wrap_prose(lines, 80, strwidth)
            assert.same({ "hello world" }, result)
        end)

        it("wraps long prose lines at word boundaries", function()
            local line =
                "the quick brown fox jumps over the lazy dog and keeps running"
            local result = TextWrap.wrap_prose({ line }, 30, strwidth)
            for _, l in ipairs(result) do
                assert.is_true(#l <= 30, "line too long: " .. l)
            end
            -- Recombined text should match original
            local joined = table.concat(result, " "):gsub("%s+", " ")
            assert.equal(line, joined)
        end)

        it("preserves blank lines", function()
            local lines = { "first paragraph", "", "second paragraph" }
            local result = TextWrap.wrap_prose(lines, 80, strwidth)
            assert.same(lines, result)
        end)

        it("does not wrap fenced code blocks", function()
            local lines = {
                "some prose",
                "```lua",
                "local very_long_variable_name = some_very_long_function_call(argument_one, argument_two, argument_three)",
                "```",
                "more prose",
            }
            local result = TextWrap.wrap_prose(lines, 40, strwidth)
            -- Code line must be untouched
            assert.equal(
                "local very_long_variable_name = some_very_long_function_call(argument_one, argument_two, argument_three)",
                result[3]
            )
            -- Fence markers preserved
            assert.equal("```lua", result[2])
            assert.equal("```", result[4])
        end)

        it("preserves list marker indentation on continuation", function()
            local lines = {
                "- this is a very long list item that should wrap at some point around here",
            }
            local result = TextWrap.wrap_prose(lines, 40, strwidth)
            assert.is_true(#result > 1)
            -- Continuation lines should be indented to align with list text
            for i = 2, #result do
                assert.is_true(
                    result[i]:match("^  ") ~= nil,
                    "continuation should be indented: " .. result[i]
                )
            end
        end)

        it("keeps an over-wide line's leading whitespace", function()
            local result = TextWrap.wrap_prose({
                "  - a nested list item long enough to wrap at forty columns",
            }, 40, strwidth)
            assert.is_true(#result > 1)
            assert.equal("  - a", result[1]:sub(1, 5))
            for i = 2, #result do
                assert.is_true(
                    result[i]:match("^    %S") ~= nil,
                    "continuation should align after the marker: " .. result[i]
                )
            end
        end)

        it("handles multiple code blocks", function()
            local lines = {
                "intro text that is fairly short",
                "```",
                "code block one with a really long line that should not be wrapped at all ever",
                "```",
                "middle prose",
                "```python",
                "another_long_code_line = True",
                "```",
                "ending prose",
            }
            local result = TextWrap.wrap_prose(lines, 30, strwidth)
            -- Find the code lines and verify they're untouched
            local found_code1 = false
            local found_code2 = false
            for _, l in ipairs(result) do
                if
                    l
                    == "code block one with a really long line that should not be wrapped at all ever"
                then
                    found_code1 = true
                end
                if l == "another_long_code_line = True" then
                    found_code2 = true
                end
            end
            assert.is_true(found_code1, "first code block should be preserved")
            assert.is_true(found_code2, "second code block should be preserved")
        end)

        it("handles zero width gracefully", function()
            local lines = { "hello world" }
            local result = TextWrap.wrap_prose(lines, 0, strwidth)
            assert.same(lines, result)
        end)

        it("handles single long word exceeding width", function()
            local lines = { "supercalifragilisticexpialidocious" }
            local result = TextWrap.wrap_prose(lines, 10, strwidth)
            -- Single word cannot be broken, so it stays as one line
            assert.equal(1, #result)
            assert.equal("supercalifragilisticexpialidocious", result[1])
        end)

        it("never wraps inside an inline code span", function()
            local line =
                "run the `git commit -m msg` command and then push it upstream"
            local result = TextWrap.wrap_prose({ line }, 30, strwidth)
            -- The whole span stays on one output line.
            local has_span = false
            for _, l in ipairs(result) do
                if l:match("`git commit %-m msg`") then
                    has_span = true
                end
            end
            assert.is_true(has_span, "code span was broken up")
        end)

        it(
            "keeps an oversized code span whole rather than splitting it",
            function()
                local line = "prefix `one two three four five six seven` suffix"
                local result = TextWrap.wrap_prose({ line }, 20, strwidth)
                local joined = table.concat(result, " "):gsub("%s+", " ")
                assert.equal(line, joined)
                local has_span = false
                for _, l in ipairs(result) do
                    if l:match("`one two three four five six seven`") then
                        has_span = true
                    end
                end
                assert.is_true(has_span, "oversized span was broken up")
            end
        )

        it("formats markdown tables with aligned columns", function()
            local lines = {
                "| Name | Value |",
                "|---|---|",
                "| short | x |",
                "| longer name | longer value |",
            }
            local result = TextWrap.wrap_prose(lines, 40, strwidth)
            assert.same({
                "| Name        | Value        |",
                "| ----------- | ------------ |",
                "| short       | x            |",
                "| longer name | longer value |",
            }, result)
        end)

        it("does not wrap table lines", function()
            local lines = {
                "| Column A | Column B | Column C | Column D | Column E |",
                "|---|---|---|---|---|",
                "| val1 | val2 | val3 | val4 | val5 |",
            }
            local result = TextWrap.wrap_prose(lines, 20, strwidth)
            -- Table lines must not be word-wrapped even if wider than target
            assert.equal(3, #result)
            for _, l in ipairs(result) do
                assert.is_true(
                    l:match("^|") ~= nil,
                    "should be a table row: " .. l
                )
            end
        end)

        it("preserves table alignment markers", function()
            local lines = {
                "| Left | Centre | Right |",
                "|:---|:---:|---:|",
                "| a | b | c |",
            }
            local result = TextWrap.wrap_prose(lines, 80, strwidth)
            -- Separator row should preserve alignment colons
            assert.equal("| :--- | :----: | ----: |", result[2])
        end)

        it("formats tables surrounded by prose", function()
            local lines = {
                "Here is a table:",
                "",
                "| A | B |",
                "|---|---|",
                "| 1 | 2 |",
                "",
                "And more prose after the table.",
            }
            local result = TextWrap.wrap_prose(lines, 80, strwidth)
            assert.equal("Here is a table:", result[1])
            assert.equal("", result[2])
            assert.is_true(result[3]:match("^| A") ~= nil)
            assert.equal("", result[6])
            assert.equal("And more prose after the table.", result[7])
        end)

        it("handles table with missing trailing pipe", function()
            local lines = {
                "| A | B",
                "|---|---",
                "| 1 | 2",
            }
            local result = TextWrap.wrap_prose(lines, 80, strwidth)
            -- Should still format as a table
            assert.equal(3, #result)
            for _, l in ipairs(result) do
                assert.is_true(l:match("^|") ~= nil)
                assert.is_true(
                    l:match("|$") ~= nil,
                    "should have trailing pipe: " .. l
                )
            end
        end)

        --- Strip concealed markdown delimiters to compute visual width,
        --- mirroring cell_visual_width logic.
        local function visual_width(s)
            s = s:gsub("`([^`]+)`", "%1")
            s = s:gsub("%*%*%*(.-)%*%*%*", "%1")
            s = s:gsub("%*%*(.-)%*%*", "%1")
            s = s:gsub("%*(.-)%*", "%1")
            s = s:gsub("~~(.-)~~", "%1")
            return #s
        end

        it("accounts for concealed backticks in table column widths", function()
            local lines = {
                "| Name | Type |",
                "|---|---|",
                "| `foo` | string |",
                "| longname | `int` |",
            }
            local result = TextWrap.wrap_prose(lines, 80, MarkdownConceal.width)
            assert.equal(4, #result)
            local vw1 = visual_width(result[1])
            for i = 2, #result do
                assert.equal(vw1, visual_width(result[i]))
            end
            -- Rows with backticks have more bytes than rows without
            assert.is_true(#result[3] > #result[1])
        end)

        it(
            "accounts for concealed bold markers in table column widths",
            function()
                local lines = {
                    "| Name | Type |",
                    "|---|---|",
                    "| **foo** | string |",
                    "| longname | **int** |",
                }
                local result =
                    TextWrap.wrap_prose(lines, 80, MarkdownConceal.width)
                assert.equal(4, #result)
                local vw1 = visual_width(result[1])
                for i = 2, #result do
                    assert.equal(vw1, visual_width(result[i]))
                end
                -- Rows with bold markers have more bytes than rows without
                assert.is_true(#result[3] > #result[1])
            end
        )

        it(
            "accounts for concealed italic markers in table column widths",
            function()
                local lines = {
                    "| Name | Type |",
                    "|---|---|",
                    "| *foo* | string |",
                    "| longname | *int* |",
                }
                local result =
                    TextWrap.wrap_prose(lines, 80, MarkdownConceal.width)
                assert.equal(4, #result)
                local vw1 = visual_width(result[1])
                for i = 2, #result do
                    assert.equal(vw1, visual_width(result[i]))
                end
            end
        )

        it(
            "accounts for concealed strikethrough markers in table column widths",
            function()
                local lines = {
                    "| Name | Status |",
                    "|---|---|",
                    "| ~~removed~~ | old |",
                    "| longername | current |",
                }
                local result =
                    TextWrap.wrap_prose(lines, 80, MarkdownConceal.width)
                assert.equal(4, #result)
                local vw1 = visual_width(result[1])
                for i = 2, #result do
                    assert.equal(vw1, visual_width(result[i]))
                end
            end
        )

        it("handles mixed concealed markers in table cells", function()
            local lines = {
                "| Name | Type | Note |",
                "|---|---|---|",
                "| **`foo`** | *string* | ~~old~~ |",
                "| plain | plain | plain |",
            }
            local result = TextWrap.wrap_prose(lines, 80, MarkdownConceal.width)
            assert.equal(4, #result)
            local vw1 = visual_width(result[1])
            for i = 2, #result do
                assert.equal(vw1, visual_width(result[i]))
            end
        end)

        it("preserves escaped pipe characters in table cells", function()
            local lines = {
                "| Command | Description |",
                "|---|---|",
                "| echo foo \\| grep bar | filter output |",
            }
            local result = TextWrap.wrap_prose(lines, 80, MarkdownConceal.width)
            assert.equal(3, #result)
            -- Escaped pipe must stay inside the cell, not split it
            assert.is_true(
                result[3]:match("echo foo \\| grep bar") ~= nil,
                "escaped pipe lost: " .. result[3]
            )
            -- Should still have exactly 2 data columns
            -- Count unescaped pipes (leading + separator + trailing = 3)
            local pipe_count = 0
            local i = 1
            while i <= #result[3] do
                if
                    result[3]:sub(i, i) == "\\"
                    and result[3]:sub(i + 1, i + 1) == "|"
                then
                    i = i + 2
                elseif result[3]:sub(i, i) == "|" then
                    pipe_count = pipe_count + 1
                    i = i + 1
                else
                    i = i + 1
                end
            end
            assert.equal(3, pipe_count)
        end)

        it(
            "treats double backslash before pipe as literal backslash + delimiter",
            function()
                local lines = {
                    "| A | B | C |",
                    "|---|---|---|",
                    "| foo\\\\ | bar | baz |",
                }
                local result =
                    TextWrap.wrap_prose(lines, 80, MarkdownConceal.width)
                assert.equal(3, #result)
                -- foo\\ is a literal backslash — pipe after it is a real delimiter
                -- so we should still have 3 data columns
                assert.is_true(result[3]:match("foo\\\\") ~= nil)
                assert.is_true(result[3]:match("bar") ~= nil)
                assert.is_true(result[3]:match("baz") ~= nil)
            end
        )

        it("preserves empty cells in table rows", function()
            local lines = {
                "|       | birth | pers | death |",
                "| ----- | ----- | ---- | ----- |",
                "| 3 A25 | 0.30  | 1.19 | 1.49  |",
                "| 2 A42 | 2.32  | 2.50 | 4.82  |",
            }
            local result = TextWrap.wrap_prose(lines, 80, strwidth)
            -- Header must keep the empty first cell — 4 columns, not 3
            assert.equal("|       | birth | pers | death |", result[1])
            assert.equal(4, #result)
        end)

        it("aligns a link cell by its shown width", function()
            local lines = {
                "| Name | Note |",
                "|---|---|",
                "| [docs](https://example.com) | x |",
                "| plain | y |",
            }
            assert.same({
                "| Name  | Note |",
                "| ----- | ---- |",
                "| [docs](https://example.com)  | x    |",
                "| plain | y    |",
            }, TextWrap.wrap_prose(lines, 80, MarkdownConceal.width))
        end)

        describe("table_row_ends", function()
            local wide_table = {
                "| Name | Description |",
                "|---|---|",
                "| a | one two three four five six |",
                "| b | short |",
                "| c | x |",
            }

            it("offsets row ends by the lines before each table", function()
                local lines = { "intro", "" }
                vim.list_extend(lines, wide_table)
                vim.list_extend(lines, { "", "between" })
                vim.list_extend(lines, wide_table)
                lines[#lines + 1] = "after"
                local result, row_ends =
                    TextWrap.wrap_prose(lines, 20, strwidth)
                assert.same({ 7, 8, 9, 16, 17, 18 }, row_ends)
                assert.equal("|      | five six    |", result[7])
                assert.equal("after", result[#result])
            end)

            it("counts a pipe block that is no table as lines", function()
                local lines = { "| a | b |", "| c |", "" }
                vim.list_extend(lines, wide_table)
                local _, row_ends = TextWrap.wrap_prose(lines, 20, strwidth)
                assert.same({ 8, 9, 10 }, row_ends)
            end)

            it("is empty when the width is not positive", function()
                local result, row_ends =
                    TextWrap.wrap_prose(wide_table, 0, strwidth)
                assert.same(wide_table, result)
                assert.same({}, row_ends)
            end)
        end)

        it(
            "leaves a pipe-led block without a delimiter row unchanged",
            function()
                local lines = {
                    "| a | b |",
                    "| c |",
                    "|---|---|",
                }
                assert.same(lines, TextWrap.wrap_prose(lines, 80, strwidth))
            end
        )

        it("handles table with uneven column counts", function()
            local lines = {
                "| A | B | C |",
                "|---|---|---|",
                "| 1 | 2 |",
            }
            local result = TextWrap.wrap_prose(lines, 80, strwidth)
            -- Row with fewer columns should be padded
            assert.equal(3, #result)
            -- All rows should have same structure
            assert.is_true(result[3]:match("| 1") ~= nil)
        end)

        it("never wraps inside an inline math span", function()
            local line =
                "the identity $x + y = z + w$ holds for all reals here yes"
            local result = TextWrap.wrap_prose({ line }, 30, strwidth)
            local has_span = false
            for _, l in ipairs(result) do
                if l:match("%$x %+ y = z %+ w%$") then
                    has_span = true
                end
            end
            assert.is_true(has_span, "math span was broken up")
        end)

        it("wraps before an oversized inline math span", function()
            local line = "prefix $a + b + c + d + e + f + g$ suffix"
            local result = TextWrap.wrap_prose({ line }, 20, strwidth)
            local joined = table.concat(result, " "):gsub("%s+", " ")
            assert.equal(line, joined)
            local has_span = false
            for _, l in ipairs(result) do
                if l:match("^%$a %+ b %+ c %+ d %+ e %+ f %+ g%$") then
                    has_span = true
                end
            end
            assert.is_true(has_span, "span should start a fresh line")
        end)

        it("treats an unclosed dollar as literal and wraps normally", function()
            local line =
                "the cost is $5 for the first widget and rises steeply after that"
            local result = TextWrap.wrap_prose({ line }, 30, strwidth)
            for _, l in ipairs(result) do
                assert.is_true(#l <= 30, "line too long: " .. l)
            end
            local joined = table.concat(result, " "):gsub("%s+", " ")
            assert.equal(line, joined)
        end)

        it("keeps a single-line display-math span atomic", function()
            local line = "before $$x = \\sum_i a_i b_i$$ after the equation ok"
            local result = TextWrap.wrap_prose({ line }, 25, strwidth)
            local has_span = false
            for _, l in ipairs(result) do
                if l:match("%$%$x = \\sum_i a_i b_i%$%$") then
                    has_span = true
                end
            end
            assert.is_true(has_span, "display-math span was broken up")
        end)

        it(
            "leaves a bare currency amount shorter than width untouched",
            function()
                local lines = { "it costs $5 total" }
                assert.same(lines, TextWrap.wrap_prose(lines, 80, strwidth))
            end
        )

        it("passes multi-line display-math blocks through untouched", function()
            local lines = {
                "Consider the sum:",
                "$$",
                "\\sum_{i=1}^{n} a_i b_i = a_1 b_1 + a_2 b_2 + \\cdots + a_n b_n",
                "$$",
                "which converges.",
            }
            local result = TextWrap.wrap_prose(lines, 30, strwidth)
            assert.same(lines, result)
        end)

        it(
            "does not let a $$ line inside a code fence enter math mode",
            function()
                local lines = {
                    "```",
                    "$$",
                    "this is code not math and it is quite long so would wrap as prose",
                    "```",
                    "after the fence this prose line is long enough that it must wrap",
                }
                local result = TextWrap.wrap_prose(lines, 30, strwidth)
                assert.equal("```", result[1])
                assert.equal("$$", result[2])
                assert.equal(
                    "this is code not math and it is quite long so would wrap as prose",
                    result[3]
                )
                assert.equal("```", result[4])
                -- Prose after the closed fence must still wrap.
                assert.is_true(#result > 5)
            end
        )

        describe("code blocks", function()
            local long = "the quick brown fox jumps over the lazy dog again"

            it("keeps a shorter inner fence inside its block", function()
                local lines = {
                    "````markdown",
                    "```",
                    "inside " .. long,
                    "```",
                    "still inside " .. long,
                    "````",
                    "after " .. long,
                }
                local result = TextWrap.wrap_prose(lines, 40, strwidth)
                assert.same(
                    vim.list_slice(lines, 1, 6),
                    vim.list_slice(result, 1, 6)
                )
                assert.is_true(#result > #lines)
            end)

            it("wraps prose after an odd count of inner fence rows", function()
                local lines = {
                    "````text",
                    "```",
                    "x",
                    "````",
                    "after " .. long,
                }
                local result = TextWrap.wrap_prose(lines, 40, strwidth)
                assert.is_true(#result > #lines)
            end)

            it("leaves a tilde block's content", function()
                local lines = { "~~~", "code " .. long, "~~~" }
                assert.same(lines, TextWrap.wrap_prose(lines, 40, strwidth))
            end)

            it("leaves a fence under a list item indented 4", function()
                local lines = {
                    "- a",
                    "",
                    "  - b",
                    "",
                    "    ```lua",
                    "    code " .. long,
                    "    ```",
                }
                assert.same(lines, TextWrap.wrap_prose(lines, 40, strwidth))
            end)

            it("takes the code rows it is passed over a parse", function()
                local lines = { "prose " .. long, "code " .. long }
                local result =
                    TextWrap.wrap_prose(lines, 40, strwidth, { [1] = true })
                assert.equal(lines[1], result[1])
                assert.is_true(#result > #lines)
            end)

            it("opens a block at a fence inside display math", function()
                local lines = { "$$", "```", "x", "$$", "prose " .. long }
                assert.same(lines, TextWrap.wrap_prose(lines, 40, strwidth))
            end)
        end)

        it("never wraps headings", function()
            local heading =
                "## the quick brown fox jumps over the lazy dog and keeps running"
            assert.same(
                { heading },
                TextWrap.wrap_prose({ heading }, 30, strwidth)
            )
            -- 7+ hashes is not a heading and may wrap like prose
            local non_heading =
                "####### not a heading but still long enough to wrap around"
            assert.is_true(
                #TextWrap.wrap_prose({ non_heading }, 30, strwidth) > 1
            )
        end)
    end)

    describe("wrap_single_line", function()
        it("wraps a long prose line", function()
            local line = "the quick brown fox jumps over the lazy dog"
            local result = TextWrap.wrap_single_line(line, 20)
            assert.is_true(#result > 1)
            for _, l in ipairs(result) do
                assert.is_true(#l <= 20, "line too long: " .. l)
            end
        end)

        it("leaves short lines unchanged", function()
            local result = TextWrap.wrap_single_line("hello", 80)
            assert.same({ "hello" }, result)
        end)

        it("skips blank lines", function()
            local result = TextWrap.wrap_single_line("", 20)
            assert.same({ "" }, result)
        end)

        it("skips table rows", function()
            local result = TextWrap.wrap_single_line(
                "| column one content | column two content | column three |",
                20
            )
            assert.equal(1, #result)
        end)

        it("returns original when width is 0", function()
            local result = TextWrap.wrap_single_line("hello world", 0)
            assert.same({ "hello world" }, result)
        end)

        it("keeps an inline math span on one sub-line", function()
            local sub_lines = TextWrap.wrap_single_line(
                "start $a + b$ and then more trailing text to wrap here",
                20
            )
            assert.is_true(#sub_lines > 1)
            local has_span = false
            for _, l in ipairs(sub_lines) do
                if l:match("%$a %+ b%$") then
                    has_span = true
                end
            end
            assert.is_true(has_span, "math span was broken across sub-lines")
        end)

        it(
            "pairs dollars and backticks as the markdown grammar does",
            function()
                for _, case in ipairs({
                    {
                        "costs \\$5 and \\$10",
                        { "costs", "\\$5", "and", "\\$10" },
                    },
                    { "x $a \\$ b$ y", { "x", "$a \\$ b$", "y" } },
                    { "x \\\\$a b$ y", { "x", "\\\\$a b$", "y" } },
                    { "x `a \\` b` y", { "x", "`a \\`", "b`", "y" } },
                    { "*a `b c` d*", { "*a", "`b c`", "d*" } },
                }) do
                    assert.same(case[2], TextWrap.wrap_single_line(case[1], 1))
                end
            end
        )

        describe("with math the injections query skips", function()
            local restore_injections

            before_each(function()
                restore_injections = MathInjections.skip_uppercase_math()
            end)

            after_each(function()
                restore_injections()
            end)

            it("breaks only outside injected math", function()
                for _, case in ipairs({
                    { "$HOME or $PATH", { "$HOME", "or", "$PATH" } },
                    { "the $n$th", { "the", "$n$th" } },
                    { "x $a b$ y", { "x", "$a b$", "y" } },
                    { "**$HOME or $PATH**", { "**$HOME", "or", "$PATH**" } },
                    {
                        "$HOME or $PATH and $x$ z",
                        { "$HOME", "or", "$PATH", "and", "$x$", "z" },
                    },
                }) do
                    assert.same(case[2], TextWrap.wrap_single_line(case[1], 1))
                end
            end)
        end)
    end)

    describe("closes_fence", function()
        it("closes on an equal or longer run", function()
            assert.is_true(TextWrap.closes_fence("```", "```"))
            assert.is_true(TextWrap.closes_fence("```", "````  "))
            assert.is_true(TextWrap.closes_fence("~~~", "   ~~~"))
        end)

        it("does not close on a shorter run", function()
            assert.is_false(TextWrap.closes_fence("````", "```"))
        end)

        it("does not close on the other character", function()
            assert.is_false(TextWrap.closes_fence("```", "~~~"))
            assert.is_false(TextWrap.closes_fence("```", "```~"))
        end)

        it("does not close on an info string", function()
            assert.is_false(TextWrap.closes_fence("```", "```zsh"))
        end)

        it("does not close indented 4", function()
            assert.is_false(TextWrap.closes_fence("```", "    ```"))
        end)
    end)

    describe("unclosed_fence", function()
        it("returns nil for a balanced pair", function()
            assert.is_nil(
                TextWrap.unclosed_fence({ "text", "```lua", "x = 1", "```" })
            )
        end)

        it("returns the closing delimiter when never closed", function()
            assert.equal("```", TextWrap.unclosed_fence({ "```lua", "x = 1" }))
        end)

        it("reports the opener index", function()
            local _, index = TextWrap.unclosed_fence({ "a", "b", "```", "c" })
            assert.equal(3, index)
        end)

        it("does not close a wide opener with a shorter fence", function()
            assert.equal(
                "````",
                TextWrap.unclosed_fence({ "````", "```", "body" })
            )
        end)

        it("handles tilde fences", function()
            assert.equal("~~~", TextWrap.unclosed_fence({ "~~~lua", "x = 1" }))
            assert.is_nil(TextWrap.unclosed_fence({ "~~~lua", "x = 1", "~~~" }))
        end)

        it("does not close a fence with the other delimiter", function()
            assert.equal(
                "~~~",
                TextWrap.unclosed_fence({ "~~~lua", "```", "x = 1" })
            )
        end)

        it("closes a wide opener with an equally wide fence", function()
            assert.is_nil(
                TextWrap.unclosed_fence({ "````", "```", "````", "after" })
            )
        end)

        it("does not close on a fence carrying an info string", function()
            assert.equal(
                "```",
                TextWrap.unclosed_fence({ "```bash", "x", "```zsh", "y" })
            )
        end)

        it("treats a fence inside a fence as one open fence", function()
            assert.equal(
                "````",
                TextWrap.unclosed_fence({ "````md", "```lua", "x", "```" })
            )
        end)

        it("ignores backticks embedded in prose", function()
            assert.is_nil(
                TextWrap.unclosed_fence({ "see ``` and ``` in one line" })
            )
        end)

        it("ignores an info string containing a backtick", function()
            assert.is_nil(TextWrap.unclosed_fence({ "```foo`bar", "x" }))
        end)

        it("ignores a fence indented past an indented code block", function()
            assert.equal("```", TextWrap.unclosed_fence({ "   ```lua", "x" }))
            assert.is_nil(TextWrap.unclosed_fence({ "    ```lua", "x" }))
        end)
    end)

    describe("safe_fence", function()
        it("is three backticks for content without a run", function()
            assert.equal("```", TextWrap.safe_fence({ "a", "b" }))
        end)

        it("outlasts the longest run in the content", function()
            assert.equal("````", TextWrap.safe_fence({ "```lua", "x", "```" }))
        end)
    end)

    describe("fenced_inner", function()
        it("returns the rows of one fenced block", function()
            assert.same(
                { "line 01", "line 02" },
                TextWrap.fenced_inner({
                    "```console",
                    "line 01",
                    "line 02",
                    "```",
                })
            )
        end)

        it("accepts any language word", function()
            assert.same(
                { "x" },
                TextWrap.fenced_inner({ "```text", "x", "```" })
            )
            assert.same({ "x" }, TextWrap.fenced_inner({ "```", "x", "```" }))
        end)

        it("accepts a four-backtick fence", function()
            assert.same(
                { "```", "x" },
                TextWrap.fenced_inner({ "````console", "```", "x", "````" })
            )
        end)

        it("rejects a closer shorter than the opener", function()
            assert.is_nil(TextWrap.fenced_inner({ "````", "x", "```" }))
        end)

        it("rejects two blocks", function()
            assert.is_nil(
                TextWrap.fenced_inner({ "```", "a", "```", "```", "b", "```" })
            )
        end)

        it("rejects an unfenced body", function()
            assert.is_nil(TextWrap.fenced_inner({ "plain", "text" }))
        end)

        it("rejects fewer than two rows", function()
            assert.is_nil(TextWrap.fenced_inner({}))
            assert.is_nil(TextWrap.fenced_inner({ "```console" }))
        end)
    end)

    describe("truncate_to_width", function()
        it("leaves a string that already fits", function()
            assert.equal("short", TextWrap.truncate_to_width("short", 10))
            assert.equal("exact", TextWrap.truncate_to_width("exact", 5))
        end)

        it("cuts to the budget with the ellipsis in the last cell", function()
            local out = TextWrap.truncate_to_width("abcdefghij", 6)
            assert.equal("abcde…", out)
            assert.equal(6, vim.fn.strdisplaywidth(out))
        end)

        it("keeps double-width characters inside the budget", function()
            local out = TextWrap.truncate_to_width(string.rep("世", 10), 7)
            assert.equal(7, vim.fn.strdisplaywidth(out))
        end)

        it("gives up under four columns rather than say nothing", function()
            assert.equal("abcdef", TextWrap.truncate_to_width("abcdef", 3))
        end)
    end)

    describe("abbreviate_count", function()
        it("spells out a count below a thousand", function()
            assert.equal("0", TextWrap.abbreviate_count(0))
            assert.equal("420", TextWrap.abbreviate_count(420))
            assert.equal("999", TextWrap.abbreviate_count(999))
        end)

        it("suffixes a thousand and above", function()
            assert.equal("1.0k", TextWrap.abbreviate_count(1000))
            assert.equal("1.2k", TextWrap.abbreviate_count(1234))
            assert.equal("12.3k", TextWrap.abbreviate_count(12345))
        end)
    end)

    describe("paragraph_break", function()
        it("prepends a blank line after an open line", function()
            assert.equal("\n\nfoo", TextWrap.paragraph_break("foo", 0))
        end)

        it("completes a blank line after one newline", function()
            assert.equal("\nfoo", TextWrap.paragraph_break("foo", 1))
        end)

        it("adds nothing after a blank line", function()
            assert.equal("foo", TextWrap.paragraph_break("foo", 2))
            assert.equal("foo", TextWrap.paragraph_break("foo", 3))
        end)
    end)

    describe("split_sentence", function()
        --- @param line string
        --- @return (string|nil)[]
        local function split(line)
            return { TextWrap.split_sentence(line) }
        end

        it(
            "splits at the first sentence end followed by a new sentence",
            function()
                assert.same(
                    { "Do it.", "Then check." },
                    split("Do it. Then check.")
                )
                assert.same({ "Why?!", "Because." }, split("Why?! Because."))
            end
        )

        it("does not split a line with one sentence", function()
            assert.same({ "Done." }, split("Done."))
            assert.same({ "Done. " }, split("Done. "))
        end)

        it("ends no sentence before a lowercase word", function()
            assert.same({ "Fix e.g. the bug" }, split("Fix e.g. the bug"))
        end)

        it("ends no sentence inside parentheses or inline code", function()
            assert.same(
                { "Done (see a. B.) now.", "Later." },
                split("Done (see a. B.) now. Later.")
            )
            assert.same(
                { "Run `a. B` now.", "Later." },
                split("Run `a. B` now. Later.")
            )
            assert.same(
                { "Open (unbalanced.", "Then x." },
                split("Open (unbalanced. Then x.")
            )
        end)

        it(
            "splits off a parenthetical that ends a line with no sentence end",
            function()
                assert.same(
                    { "Launched", "(never quote it)" },
                    split("Launched (never quote it)")
                )
                assert.same({ "(a) foo", "(b)" }, split("(a) foo (b)"))
                assert.same(
                    { "Run all (unit) and report" },
                    split("Run all (unit) and report")
                )
                assert.same({ "(aside)" }, split("(aside)"))
                assert.same({ "foo(bar)" }, split("foo(bar)"))
            end
        )
    end)

    describe("head_and_rest", function()
        it(
            "splits off the first non-blank line and trims blank edges",
            function()
                local head, rest = TextWrap.head_and_rest(
                    "\n  \nTitle\n\nbody 1\n\nbody 2\n\n"
                )
                assert.equal("Title", head)
                assert.same({ "body 1", "", "body 2" }, rest)
            end
        )

        it("gives an empty rest for one line", function()
            local head, rest = TextWrap.head_and_rest("Only")
            assert.equal("Only", head)
            assert.same({}, rest)
        end)

        it("gives nil for a blank text", function()
            local head, rest = TextWrap.head_and_rest(" \n\n")
            assert.is_nil(head)
            assert.same({}, rest)
        end)
    end)
end)
