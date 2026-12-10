local MiniTest = require("mini.test")
local assert = require("tests.helpers.assert")
local NS_TITLED = require("agentic.ui.folds").NS_TITLED

describe("agentic.ui.folds", function()
    --- @type number
    local bufnr
    --- @type number
    local winid

    before_each(function()
        -- The chat buffer parses as the private `agentic` clone of markdown so
        -- queries/agentic/ applies to it alone; Bootstrap.ensure registers it
        -- for the first session, and nothing in this file starts one.
        local md = vim.api.nvim_get_runtime_file("parser/markdown.so", false)[1]
        assert.is_not_nil(md)
        vim.treesitter.language.add("agentic", {
            path = md,
            symbol_name = "markdown",
        })
        vim.treesitter.language.register("agentic", "AgenticChat")

        bufnr = vim.api.nvim_create_buf(false, true)
        winid = vim.api.nvim_open_win(bufnr, true, {
            relative = "editor",
            width = 60,
            height = 20,
            row = 0,
            col = 0,
        })
    end)

    after_each(function()
        if winid and vim.api.nvim_win_is_valid(winid) then
            vim.api.nvim_win_close(winid, true)
        end
        if bufnr and vim.api.nvim_buf_is_valid(bufnr) then
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end
    end)

    --- @param n integer
    local function fill_lines(n)
        local lines = {}
        for i = 1, n do
            lines[i] = "line " .. i
        end
        vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
    end

    --- Render `lines` as a chat buffer and return its `Folds.levels`.
    --- @param lines string[]
    --- @return string[] levels
    --- @return table<integer, integer> skip
    local function levels_of(lines)
        vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
        vim.bo[bufnr].filetype = "AgenticChat"
        vim.treesitter.start(bufnr)
        return require("agentic.ui.folds").levels(bufnr)
    end

    describe("levels", function()
        it("folds the body of a `-fold` fence, not its delimiters", function()
            local levels = levels_of({
                "### block",
                "```console-fold",
                "out 1",
                "out 2",
                "out 3",
                "```",
                "after",
            })

            assert.same({ "0", "0", ">1", "1", "1", "0", "0" }, levels)
        end)

        it("leaves an unmarked fence unfolded", function()
            local levels = levels_of({
                "```console",
                "out 1",
                "out 2",
                "```",
            })

            assert.same({ "0", "0", "0", "0" }, levels)
        end)

        it(
            "keeps a marked body's fold while dropping the injected one",
            function()
                -- The reported symptom is zsh's `heredoc_redirect` fold inside an
                -- execute block's command fence running to the end of the buffer.
                -- lua's bundled folds.scm stands in for it: a language whose own
                -- folds query matches inside the fence. `-fold` both marks the body
                -- foldable AND injects lua (injections.scm strips the suffix), so
                -- this is the production shape — the body's own fold must survive
                -- at exactly level 1 while `function_declaration` contributes
                -- nothing. Core's foldexpr surfaces the latter (it queries every
                -- injected tree); ours reads the root tree only.
                local lines = {
                    "```lua-fold",
                    "local function f()",
                    "    return 1",
                    "end",
                    "```",
                    "after",
                }
                vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
                vim.bo[bufnr].filetype = "AgenticChat"
                vim.treesitter.start(bufnr)

                -- Materialise the injection, so this asserts on absent folds rather
                -- than on an absent tree.
                local parser = vim.treesitter.get_parser(bufnr)
                local lua_folds = vim.treesitter.query.get("lua", "folds")
                assert.is_not_nil(parser)
                assert.is_not_nil(lua_folds)
                --- @cast parser -nil
                --- @cast lua_folds -nil
                parser:parse(true)
                local injected = 0
                parser:for_each_tree(function(tree, ltree)
                    if ltree:lang() ~= "lua" then
                        return
                    end
                    for _ in lua_folds:iter_captures(tree:root(), bufnr, 0, -1) do
                        injected = injected + 1
                    end
                end)
                assert.is_true(injected > 0)

                assert.same(
                    { "0", ">1", "1", "1", "0", "0" },
                    require("agentic.ui.folds").levels(bufnr)
                )
            end
        )

        it(
            "nests a `console-fold` fold in a `-foldnext` fold before it",
            function()
                local levels, skip = levels_of({
                    "### block",
                    "```zsh-foldnext",
                    "rg foo",
                    "```",
                    "```console-fold",
                    "out 1",
                    "out 2",
                    "```",
                    "after",
                })

                assert.same(
                    { "0", "0", ">1", "1", "1", ">2", "2", "0", "0" },
                    levels
                )
                assert.same({ [3] = 2 }, skip)
            end
        )

        it(
            "folds a `-foldnext` fence through a one-row `console` fence",
            function()
                local levels, skip = levels_of({
                    "```zsh-foldnext",
                    "rg foo",
                    "```",
                    "```console",
                    "out 1",
                    "```",
                })

                assert.same({ "0", ">1", "1", "1", "1", "0" }, levels)
                assert.same({ [2] = 2 }, skip)
            end
        )

        it("ends a markdown fold above an inner closing fence", function()
            local levels = levels_of({
                "### block",
                "````markdown-fold",
                "prose",
                "```lua",
                "x = 1",
                "```",
                "````",
                "after",
            })

            assert.same({ "0", "0", ">1", "1", "1", "0", "0", "0" }, levels)
        end)

        it("ends a nested markdown fold above both closing fences", function()
            local levels = levels_of({
                "`````markdown-fold",
                "prose",
                "````markdown",
                "inner prose",
                "```lua",
                "x",
                "```",
                "````",
                "`````",
            })

            assert.same(
                { "0", ">1", "1", "1", "1", "1", "0", "0", "0" },
                levels
            )
        end)

        it("forms no fold for a markdown body that ends on one row", function()
            local levels = levels_of({
                "````markdown-fold",
                "prose",
                "```lua",
                "```",
                "````",
            })

            assert.same({ "0", "0", "0", "0", "0" }, levels)
        end)

        it("forms no fold for a `-foldnext` fence alone", function()
            local levels = levels_of({
                "```zsh-foldnext",
                "git add a",
                "git commit",
                "```",
                "after",
            })

            assert.same({ "0", "0", "0", "0", "0" }, levels)
        end)

        it("does not join a `console` fence after a blank line", function()
            local levels, skip = levels_of({
                "```zsh-foldnext",
                "git add a",
                "git commit",
                "```",
                "",
                "```console",
                "out 1",
                "out 2",
                "```",
            })

            assert.same({ "0", "0", "0", "0", "0", "0", "0", "0", "0" }, levels)
            assert.same({}, skip)
        end)

        it("does not join a `-fold` fence to a `console` fence", function()
            local levels, skip = levels_of({
                "```markdown-fold",
                "thought 1",
                "thought 2",
                "```",
                "```console",
                "out 1",
                "out 2",
                "```",
            })

            assert.same({ "0", ">1", "1", "0", "0", "0", "0", "0" }, levels)
            assert.same({}, skip)
        end)

        it("skips a one-line body, which vim cannot close", function()
            local levels = levels_of({
                "```console-fold",
                "out 1",
                "```",
            })

            assert.same({ "0", "0", "0" }, levels)
        end)

        it("returns all-zero levels for a buffer with no parser", function()
            fill_lines(3)

            assert.same(
                { "0", "0", "0" },
                require("agentic.ui.folds").levels(bufnr)
            )
        end)
    end)

    describe("levels_of_ranges", function()
        local levels_of_ranges = require("agentic.ui.folds").levels_of_ranges

        it("gives disjoint ranges level 1", function()
            assert.same(
                { ">1", "1", "0", ">1", "1", "0" },
                levels_of_ranges({ { 4, 5 }, { 1, 2 } }, 6)
            )
        end)

        it("gives a range inside another one level more", function()
            assert.same(
                { "0", ">1", "1", ">2", "2", "1", "0" },
                levels_of_ranges({ { 4, 5 }, { 2, 6 } }, 7)
            )
        end)

        it("restarts a fold on the first line of an adjacent range", function()
            assert.same(
                { ">1", "1", ">1", "1" },
                levels_of_ranges({ { 1, 2 }, { 3, 4 } }, 4)
            )
        end)
    end)

    describe("foldexpr", function()
        it("recomputes after the buffer changes", function()
            local Folds = require("agentic.ui.folds")
            levels_of({
                "```console-fold",
                "out 1",
                "out 2",
                "```",
            })
            local function level_at(lnum)
                return vim.api.nvim_win_call(winid, function()
                    vim.v.lnum = lnum
                    return Folds.foldexpr()
                end)
            end

            assert.equal(">1", level_at(2))

            -- Prepending shifts the block down; a level cache keyed on the old
            -- content would report the fold at the wrong row.
            vim.api.nvim_buf_set_lines(bufnr, 0, 0, false, { "prose" })

            assert.equal("0", level_at(2))
            assert.equal(">1", level_at(3))
        end)

        --- Evaluate the foldexpr for every line of the chat window.
        --- @return string[] levels
        local function foldexpr_levels()
            local Folds = require("agentic.ui.folds")
            return vim.api.nvim_win_call(winid, function()
                local levels = {}
                for lnum = 1, vim.api.nvim_buf_line_count(bufnr) do
                    vim.v.lnum = lnum
                    levels[lnum] = Folds.foldexpr()
                end
                return levels
            end)
        end

        --- 1-indexed row of the first line equal to `text` after row `after`.
        --- @param text string
        --- @param after integer|nil
        --- @return integer
        local function row_of(text, after)
            local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            for row = (after or 0) + 1, #lines do
                if lines[row] == text then
                    return row
                end
            end
            error("no line " .. text)
        end

        it("queries only the rows of the block an edit lands in", function()
            local block = { "```console-fold", "a", "b", "c", "```" }
            local lines = { "prose" }
            for _, name in ipairs({ "one", "two", "three" }) do
                vim.list_extend(lines, { "### " .. name })
                vim.list_extend(lines, block)
            end
            levels_of(lines)
            vim.wo[winid].foldmethod = "expr"
            vim.wo[winid].foldexpr =
                'v:lua.require("agentic.ui.folds").foldexpr()'
            foldexpr_levels()

            local query = vim.treesitter.query.get("agentic", "folds")
            assert.is_not_nil(query)
            --- @cast query -nil
            --- @type [integer, integer][]
            local queried = {}
            local iter_matches = query.iter_matches
            query.iter_matches = function(self, node, source, start, stop, opts)
                table.insert(queried, { start, stop })
                return iter_matches(self, node, source, start, stop, opts)
            end
            MiniTest.finally(function()
                query.iter_matches = nil
            end)

            local fence = row_of("```console-fold", row_of("### two"))
            vim.api.nvim_buf_set_lines(bufnr, fence + 1, fence + 1, false, {
                "inserted",
            })
            foldexpr_levels()

            assert.is_true(#queried > 0)
            -- 0-indexed start and end-exclusive stop, within the fence row
            -- through the closing fence.
            local closer = row_of("```", fence)
            for _, range in ipairs(queried) do
                assert.is_true(range[1] >= fence - 1)
                assert.is_true(range[2] <= closer)
            end
        end)

        describe("after each edit", function()
            --- Assert the foldexpr and fold state equal a full recompute.
            local function assert_matches_full()
                local Folds = require("agentic.ui.folds")
                local line_count = vim.api.nvim_buf_line_count(bufnr)
                local got = foldexpr_levels()
                local levels, skip = Folds.levels(bufnr)
                local state = Folds._state(bufnr)
                assert.is_not_nil(state)
                --- @cast state -nil

                assert.same(levels, got)
                assert.same(skip, state.skip)
                assert.equal(line_count, #state.levels)
            end

            --- @param lines string[]
            local function append(lines)
                vim.api.nvim_buf_set_lines(bufnr, -1, -1, false, lines)
                assert_matches_full()
            end

            --- Insert `lines` after 1-indexed row `row`.
            --- @param row integer
            --- @param lines string[]
            local function insert_after(row, lines)
                vim.api.nvim_buf_set_lines(bufnr, row, row, false, lines)
                assert_matches_full()
            end

            --- @param row integer 1-indexed
            local function delete(row)
                vim.api.nvim_buf_set_lines(bufnr, row - 1, row, false, {})
                assert_matches_full()
            end

            --- Replace the text of 1-indexed row `row` from byte `col`
            --- through `end_col` (0-indexed, exclusive).
            --- @param row integer
            --- @param col integer
            --- @param end_col integer
            --- @param text string
            local function set_text(row, col, end_col, text)
                vim.api.nvim_buf_set_text(
                    bufnr,
                    row - 1,
                    col,
                    row - 1,
                    end_col,
                    { text }
                )
                assert_matches_full()
            end

            before_each(function()
                levels_of({ "# header", "", "prose" })
                vim.wo[winid].foldmethod = "expr"
                vim.wo[winid].foldexpr =
                    'v:lua.require("agentic.ui.folds").foldexpr()'
                assert_matches_full()
            end)

            it("streams tool calls, prose and fences", function()
                append({
                    "### read",
                    "```console-fold",
                    "a",
                    "b",
                    "c",
                    "```",
                    "footer",
                    "###",
                })
                append({
                    "### run",
                    "```zsh-foldnext",
                    "rg foo",
                    "```",
                    "```console-fold",
                    "o1",
                    "o2",
                    "```",
                    "###",
                })
                insert_after(row_of("o1"), { "o1b" })
                insert_after(row_of("rg foo"), { "rg bar" })
                append({ "", "more prose" })
                insert_after(row_of("a"), { "a2" })
                set_text(row_of("footer"), 0, 0, "✔ ")
                append({ "```console-fold" })
                append({ "x1", "x2" })
                append({ "```" })
                delete(row_of("```console-fold"))
            end)

            it("follows a cleared and rewritten buffer", function()
                append({ "```console-fold", "a", "b", "```" })
                vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, {
                    "```text-fold",
                    "x",
                    "y",
                    "```",
                })
                assert_matches_full()
                vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, {})
                assert_matches_full()
                append({ "```console-fold", "a", "b", "```" })
            end)

            it(
                "replaces the outer of two rows a markdown fold left out",
                function()
                    append({
                        "`````markdown-fold",
                        "prose",
                        "````markdown",
                        "inner prose",
                        "```lua",
                        "x",
                        "```",
                        "````",
                        "`````",
                    })
                    local outer = row_of("````")
                    vim.api.nvim_buf_set_lines(bufnr, outer - 1, outer, false, {
                        "z",
                    })
                    assert_matches_full()
                    assert.equal("1", foldexpr_levels()[outer])
                end
            )

            describe("of an execute transcript", function()
                before_each(function()
                    vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, {
                        "## prompt one",
                        "### run",
                        "```zsh-foldnext",
                        "rg foo",
                        "```",
                        "```console-fold",
                        "o1",
                        "o2",
                        "```",
                        "###",
                        "### plain",
                        "```console",
                        "p1",
                        "p2",
                        "```",
                        "###",
                        "## prompt two",
                        "### run2",
                        "```zsh-foldnext",
                        "ls",
                        "```",
                        "```console-fold",
                        "q1",
                        "q2",
                        "```",
                        "###",
                    })
                    assert_matches_full()
                end)

                it("rewrites fold markers in info strings", function()
                    local output = row_of("```console-fold")
                    set_text(output, 10, 15, "")
                    set_text(row_of("```zsh-foldnext"), 6, 15, "")
                    set_text(
                        row_of("```console", row_of("### plain")),
                        10,
                        10,
                        "-fold"
                    )
                end)

                it("splits and rejoins a command and its output", function()
                    local closer = row_of("```", row_of("ls"))
                    insert_after(closer, { "" })
                    delete(closer + 1)
                end)

                it("edits beside a heading", function()
                    local heading = row_of("## prompt two")
                    insert_after(heading - 1, { "text" })
                    set_text(heading + 1, 2, 2, " ")
                end)

                it("collects edits made while no fold is computed", function()
                    -- Under `manual` nothing evaluates the foldexpr during an
                    -- edit, so the dirty rows of all four edits add up.
                    vim.wo[winid].foldmethod = "manual"
                    local q1 = row_of("q1")
                    vim.api.nvim_buf_set_lines(bufnr, q1, q1, false, { "q1b" })
                    local plain = row_of("```console", row_of("### plain"))
                    vim.api.nvim_buf_set_text(
                        bufnr,
                        plain - 1,
                        10,
                        plain + 1,
                        0,
                        { "-fold", "p1b", "" }
                    )
                    local o2 = row_of("o2")
                    vim.api.nvim_buf_set_lines(bufnr, o2 - 1, o2, false, {})
                    -- Moves the earlier dirty rows further than any fold is
                    -- long, so an unmoved dirty range misses them.
                    local top = {}
                    for i = 1, 20 do
                        top[i] = "top " .. i
                    end
                    vim.api.nvim_buf_set_lines(bufnr, 0, 0, false, top)

                    assert_matches_full()
                end)

                it("loses an output fence's closer", function()
                    delete(row_of("```", row_of("q2")))
                end)
            end)
        end)

        it("keeps levels per buffer", function()
            local Folds = require("agentic.ui.folds")
            levels_of({
                "```console-fold",
                "out 1",
                "out 2",
                "```",
            })

            local other = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_lines(other, 0, -1, false, {
                "plain",
                "```console",
                "out 1",
                "out 2",
                "```",
            })
            vim.bo[other].filetype = "AgenticChat"
            vim.treesitter.start(other)

            --- @param buf integer
            --- @param lnum integer
            local function level_at(buf, lnum)
                return vim.api.nvim_buf_call(buf, function()
                    vim.v.lnum = lnum
                    return Folds.foldexpr()
                end)
            end

            -- Interleaved so a single shared level array would leak across.
            assert.equal(">1", level_at(bufnr, 2))
            assert.equal("0", level_at(other, 2))
            assert.equal(">1", level_at(bufnr, 2))

            vim.api.nvim_buf_delete(other, { force = true })
        end)

        it("returns a level for a line past the computed range", function()
            local Folds = require("agentic.ui.folds")
            levels_of({ "prose", "more prose" })

            local level = vim.api.nvim_win_call(winid, function()
                vim.v.lnum = 99
                return Folds.foldexpr()
            end)

            assert.equal("0", level)
        end)
    end)

    describe("foldtext", function()
        it("summarises the inclusive line count of a closed fold", function()
            -- foldtext reads vim.v.foldstart/foldend, which vim only sets while
            -- rendering a closed fold. foldtextresult() evaluates the window's
            -- 'foldtext' with those set, so it exercises the real arithmetic
            -- (a direct call leaves the v: vars unset). The fold source is
            -- irrelevant — a manual fold stands in for the runtime treesitter
            -- fold. 5,11fold spans 7 inclusive lines (foldend - foldstart + 1),
            -- matching the body-only treesitter fold's inclusive count.
            fill_lines(20)
            vim.wo[winid].foldmethod = "manual"
            vim.wo[winid].foldenable = true
            vim.wo[winid].foldtext =
                'v:lua.require("agentic.ui.folds").foldtext()'
            vim.api.nvim_win_call(winid, function()
                vim.cmd("5,11fold")
            end)

            local text = vim.api.nvim_win_call(winid, function()
                return vim.fn.foldtextresult(5)
            end)
            assert.is_not_nil(text:match("··· 7 lines ···"))

            -- The highlight group is fixed regardless of the v: vars, so a
            -- direct call covers it.
            local chunks = require("agentic.ui.folds").foldtext()
            assert.equal("Comment", chunks[1][2])
        end)

        --- Fold rows `first` to `last` (1-indexed, inclusive) and return the
        --- rendered foldtext.
        --- @param first integer
        --- @param last integer
        --- @return string
        local function foldtext_of(first, last)
            vim.wo[winid].foldmethod = "manual"
            vim.wo[winid].foldenable = true
            vim.wo[winid].foldtext =
                'v:lua.require("agentic.ui.folds").foldtext()'
            return vim.api.nvim_win_call(winid, function()
                vim.cmd(string.format("%d,%dfold", first, last))
                return vim.fn.foldtextresult(first)
            end)
        end

        describe("of a fold titled by its first row", function()
            before_each(function()
                vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, {
                    "above",
                    "```markdown-fold",
                    "`guard.sh` · 30 ms",
                    "context",
                    "```",
                })
            end)

            it("leads with the first row when the fence is marked", function()
                vim.api.nvim_buf_set_extmark(bufnr, NS_TITLED, 1, 0, {})

                assert.equal(
                    "    ··· `guard.sh` · 30 ms · 2 lines ···",
                    foldtext_of(3, 4)
                )
            end)

            it("cuts the first row to the window's text width", function()
                vim.api.nvim_buf_set_lines(bufnr, 2, 3, false, {
                    string.rep("x", 40),
                })
                vim.api.nvim_buf_set_extmark(bufnr, NS_TITLED, 1, 0, {})
                vim.api.nvim_win_resize(winid, 30, -1)
                local text = foldtext_of(3, 4)

                assert.equal(30, vim.fn.strdisplaywidth(text))
                assert.is_not_nil(text:match("x… · 2 lines ···$"))
            end)

            it("leads with the line count when unmarked", function()
                assert.equal("    ··· 2 lines ···", foldtext_of(3, 4))
            end)

            it("shortens a leading path span to its filename", function()
                vim.api.nvim_buf_set_lines(bufnr, 2, 3, false, {
                    "`~/hooks/guard.sh` · blocked",
                })
                vim.api.nvim_buf_set_extmark(bufnr, NS_TITLED, 1, 0, {})

                assert.equal(
                    "    ··· `guard.sh` · blocked · 2 lines ···",
                    foldtext_of(3, 4)
                )
            end)

            it("shortens a path span with a double-backtick run", function()
                vim.api.nvim_buf_set_lines(bufnr, 2, 3, false, {
                    "`` /h/a`b.sh `` · 30 ms",
                })
                vim.api.nvim_buf_set_extmark(bufnr, NS_TITLED, 1, 0, {})

                assert.equal(
                    "    ··· `` a`b.sh `` · 30 ms · 2 lines ···",
                    foldtext_of(3, 4)
                )
            end)

            it("leaves a leading span without a slash whole", function()
                vim.api.nvim_buf_set_lines(bufnr, 2, 3, false, {
                    "`python3 x.py` · 30 ms",
                })
                vim.api.nvim_buf_set_extmark(bufnr, NS_TITLED, 1, 0, {})

                assert.equal(
                    "    ··· `python3 x.py` · 30 ms · 2 lines ···",
                    foldtext_of(3, 4)
                )
            end)

            it("leads a titled `console-fold` with its first row", function()
                vim.api.nvim_buf_set_lines(bufnr, 1, 2, false, {
                    "```console-fold",
                })
                vim.api.nvim_buf_set_extmark(bufnr, NS_TITLED, 1, 0, {})

                assert.equal(
                    "    ··· `guard.sh` · 30 ms · 2 lines ···",
                    foldtext_of(3, 4)
                )
            end)
        end)

        it(
            "leads a `-foldnext` fold with the row under a titled fence in it",
            function()
                levels_of({
                    "### block",
                    "```zsh-foldnext",
                    "rm -rf build",
                    "```",
                    "```console-fold",
                    "rejected by user",
                    "agent text",
                    "```",
                    "after",
                })
                vim.api.nvim_buf_set_extmark(bufnr, NS_TITLED, 4, 0, {})
                vim.wo[winid].foldmethod = "expr"
                vim.wo[winid].foldexpr =
                    'v:lua.require("agentic.ui.folds").foldexpr()'
                vim.wo[winid].foldtext =
                    'v:lua.require("agentic.ui.folds").foldtext()'
                local text = vim.api.nvim_win_call(winid, function()
                    return vim.fn.foldtextresult(3)
                end)

                assert.equal(
                    "    ··· rejected by user · 3 lines ···",
                    text
                )
            end
        )

        describe("of a joined fold", function()
            --- Render an execute block with `command` as the chat buffer
            --- under its own foldexpr, and return the foldtext of its fold.
            --- @param command string
            --- @return string
            local function joined_foldtext(command)
                levels_of({
                    "### block",
                    "```zsh-foldnext",
                    command,
                    "```",
                    "```console",
                    "out 1",
                    "out 2",
                    "```",
                })
                vim.wo[winid].foldmethod = "expr"
                vim.wo[winid].foldexpr =
                    'v:lua.require("agentic.ui.folds").foldexpr()'
                vim.wo[winid].foldtext =
                    'v:lua.require("agentic.ui.folds").foldtext()'
                return vim.api.nvim_win_call(winid, function()
                    return vim.fn.foldtextresult(3)
                end)
            end

            it("leads with the first row and counts content rows", function()
                assert.equal(
                    "    ··· rg foo · 3 lines ···",
                    joined_foldtext("rg foo")
                )
            end)

            it("keeps a command led by a path span whole", function()
                assert.equal(
                    "    ··· `/usr/bin/x` foo · 3 lines ···",
                    joined_foldtext("`/usr/bin/x` foo")
                )
            end)

            it("cuts the first row to the window's text width", function()
                vim.api.nvim_win_resize(winid, 30, -1)
                local text = joined_foldtext(string.rep("x", 40))

                assert.equal(30, vim.fn.strdisplaywidth(text))
                assert.is_not_nil(text:match("x… · 3 lines ···$"))
            end)
        end)
    end)

    describe("under native scrolling", function()
        --- Rows of a prose block whose body ends with a code block.
        local BLOCK = {
            "prose",
            "````markdown-fold",
            "a",
            "b",
            "```lua",
            "x",
            "```",
            "````",
        }

        before_each(function()
            local lines = {}
            for _ = 1, 15 do
                vim.list_extend(lines, BLOCK)
            end
            table.insert(lines, "end")
            levels_of(lines)
            require("agentic.ui.fence_rows"):new(bufnr):sync()
            vim.api.nvim_win_resize(winid, -1, 22)
            vim.wo[winid].scrolloff = 4
            vim.wo[winid].wrap = false
            vim.wo[winid].conceallevel = 2
            -- The cursor line drawn: a cursor on a zero-height row stalls
            -- `<C-y>` by itself, which `MessageWriter:cursor_onto_drawn_row`
            -- handles and tests.
            vim.wo[winid].concealcursor = ""
            vim.wo[winid].foldminlines = 1
            -- Unfocused, as a chat beside the input window.
            vim.cmd("wincmd p")
        end)

        --- `<C-y>` steps from the last line that did not move the topline up
        --- from below the first line.
        --- @return integer
        local function stalls()
            vim.api.nvim_win_call(winid, function()
                vim.cmd("normal! G")
            end)
            vim.cmd("redraw")
            local count = 0
            for _ = 1, 10 do
                local before = vim.fn.line("w0", winid)
                vim.api.nvim_win_call(winid, function()
                    vim.cmd("normal! \25")
                end)
                vim.cmd("redraw")
                if before > 1 and vim.fn.line("w0", winid) >= before then
                    count = count + 1
                end
            end
            return count
        end

        it("scrolls by line past closed folds of prose", function()
            -- The same folds through the inner closing fence stall.
            vim.wo[winid].foldmethod = "manual"
            vim.api.nvim_win_call(winid, function()
                for first = 3, 15 * #BLOCK, #BLOCK do
                    vim.cmd(string.format("%d,%dfold", first, first + 4))
                end
            end)
            assert.is_true(stalls() > 0)

            vim.wo[winid].foldmethod = "expr"
            vim.wo[winid].foldexpr =
                'v:lua.require("agentic.ui.folds").foldexpr()'
            vim.wo[winid].foldlevel = 0
            vim.cmd("redraw")
            assert.equal(
                6,
                vim.api.nvim_win_call(winid, function()
                    return vim.fn.foldclosedend(3)
                end)
            )
            assert.equal(0, stalls())
        end)
    end)
end)
