local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")
local MiniTest = require("mini.test")

describe("BufHelpers", function()
    --- @type agentic.utils.BufHelpers
    local BufHelpers

    before_each(function()
        BufHelpers = require("agentic.utils.buf_helpers")
    end)

    describe("open_split and open_tab", function()
        --- @type integer
        local bufnr

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
        end)

        after_each(function()
            vim.cmd.tabonly()
            vim.cmd.only()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it(
            "open_split opens above the current window without 'splitbelow'",
            function()
                local before = vim.api.nvim_get_current_win()

                local winid = BufHelpers.open_split(bufnr)

                assert.equal(vim.api.nvim_get_current_win(), winid)
                assert.equal(bufnr, vim.api.nvim_win_get_buf(winid))
                assert.equal("col", vim.fn.winlayout()[1])
                assert.equal(1, vim.fn.win_id2win(winid))
                assert.equal(2, vim.fn.win_id2win(before))
            end
        )

        it("open_tab opens a tabpage after the current one", function()
            vim.cmd("tabnew")
            vim.cmd("tabnew")
            vim.cmd("tabprevious")
            local current = vim.api.nvim_tabpage_get_number(0)
            local n_bufs = #vim.api.nvim_list_bufs()

            local winid = BufHelpers.open_tab(bufnr)

            assert.equal(vim.api.nvim_get_current_win(), winid)
            assert.equal(bufnr, vim.api.nvim_win_get_buf(winid))
            assert.equal(current + 1, vim.api.nvim_tabpage_get_number(0))
            assert.is_true(current + 1 < #vim.api.nvim_list_tabpages())
            assert.equal(n_bufs, #vim.api.nvim_list_bufs())
        end)
    end)

    describe("mods_opener", function()
        it("gives none for modifiers that open no window", function()
            assert.is_nil(BufHelpers.mods_opener(nil))
            assert.is_nil(BufHelpers.mods_opener({ tab = -1, split = "" }))
        end)

        it("opens the buffer as :sbuffer with the modifiers", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            local before = vim.api.nvim_get_current_win()

            local winid = BufHelpers.mods_opener({ vertical = true })(bufnr)

            assert.equal(vim.api.nvim_get_current_win(), winid)
            assert.equal(bufnr, vim.api.nvim_win_get_buf(winid))
            assert.equal("row", vim.fn.winlayout()[1])
            vim.api.nvim_win_close(winid, true)
            vim.api.nvim_set_current_win(before)
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)
    end)

    describe("set_search_dir", function()
        it("makes findfile search dir first, then the global path", function()
            local root = vim.fn.tempname()
            local dir = root .. "/with space,comma"
            local global_dir = root .. "/global"
            vim.fn.mkdir(dir, "p")
            vim.fn.mkdir(global_dir, "p")
            vim.fn.writefile({}, dir .. "/both.lua")
            vim.fn.writefile({}, global_dir .. "/both.lua")
            vim.fn.writefile({}, global_dir .. "/global_only.lua")
            local global_path = vim.go.path
            vim.go.path = global_dir
            local bufnr = vim.api.nvim_create_buf(false, true)
            local previous = vim.api.nvim_get_current_buf()
            MiniTest.finally(function()
                vim.api.nvim_set_current_buf(previous)
                vim.api.nvim_buf_delete(bufnr, { force = true })
                vim.go.path = global_path
                vim.fn.delete(root, "rf")
            end)

            BufHelpers.set_search_dir(bufnr, dir)
            vim.api.nvim_set_current_buf(bufnr)

            assert.equal(dir .. "/both.lua", vim.fn.findfile("both.lua"))
            assert.equal(
                global_dir .. "/global_only.lua",
                vim.fn.findfile("global_only.lua")
            )
            assert.equal(global_dir, vim.go.path)
        end)
    end)

    describe("with_modifiable", function()
        it("should allow writing to non-modifiable buffer", function()
            local bufnr = vim.api.nvim_create_buf(false, true)

            vim.bo[bufnr].modifiable = false

            local ok, err = pcall(function()
                vim.api.nvim_buf_set_lines(
                    bufnr,
                    0,
                    -1,
                    false,
                    { "should fail" }
                )
            end)
            assert.is_false(ok)
            assert.is_not_nil(err)

            BufHelpers.with_modifiable(bufnr, function(buf)
                vim.api.nvim_buf_set_lines(buf, 0, -1, false, { "hello world" })
            end)

            local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            assert.are.equal(1, #lines)
            assert.are.equal("hello world", lines[1])

            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("should handle nested with_modifiable calls", function()
            local bufnr = vim.api.nvim_create_buf(false, true)

            vim.bo[bufnr].modifiable = false

            BufHelpers.with_modifiable(bufnr, function(buf)
                vim.api.nvim_buf_set_lines(buf, 0, -1, false, { "first line" })

                BufHelpers.with_modifiable(buf, function(inner_buf)
                    vim.api.nvim_buf_set_lines(
                        inner_buf,
                        -1,
                        -1,
                        false,
                        { "second line" }
                    )
                end)

                vim.api.nvim_buf_set_lines(buf, -1, -1, false, { "third line" })
            end)

            local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            assert.are.equal(3, #lines)
            assert.are.equal("first line", lines[1])
            assert.are.equal("second line", lines[2])
            assert.are.equal("third line", lines[3])

            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)
    end)

    describe("is_buffer_blank", function()
        it("should return true for buffer with single empty line", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, {})

            assert.is_true(BufHelpers.is_buffer_blank(bufnr))
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("should return true for single line with only whitespace", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "  \t  " })

            assert.is_true(BufHelpers.is_buffer_blank(bufnr))
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("should return true for multiple lines all whitespace", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_lines(
                bufnr,
                0,
                -1,
                false,
                { "   ", "\t", "", "  \t  " }
            )

            assert.is_true(BufHelpers.is_buffer_blank(bufnr))
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("should return false for buffer with text", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "hello" })

            assert.is_false(BufHelpers.is_buffer_blank(bufnr))
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("should return false for multiple lines with text", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_lines(
                bufnr,
                0,
                -1,
                false,
                { "   ", "", "text", "  " }
            )

            assert.is_false(BufHelpers.is_buffer_blank(bufnr))
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)
    end)

    describe("redraw_if_cmdline", function()
        local mode_stub, cmd_stub

        before_each(function()
            mode_stub = spy.stub(vim.fn, "mode")
            cmd_stub = spy.stub(vim, "cmd")
        end)

        after_each(function()
            mode_stub:revert()
            cmd_stub:revert()
        end)

        it("redraws while in cmdline mode", function()
            mode_stub:returns("c")

            BufHelpers.redraw_if_cmdline()

            assert.are.equal(1, cmd_stub.call_count)
            assert.is_true(cmd_stub:called_with("redraw"))
        end)

        it("does nothing outside cmdline mode", function()
            mode_stub:returns("n")

            BufHelpers.redraw_if_cmdline()

            assert.are.equal(0, cmd_stub.call_count)
        end)
    end)

    describe("trailing_blank_rows", function()
        local bufnr

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
        end)

        after_each(function()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("counts whitespace-only rows as blank", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "text", "  " })
            assert.equal(1, BufHelpers.trailing_blank_rows(bufnr, 2))
        end)

        it("stops at the first row with text", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "text" })
            assert.equal(0, BufHelpers.trailing_blank_rows(bufnr, 2))
        end)

        it("counts at most max rows", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "a", "", "", "" })
            assert.equal(2, BufHelpers.trailing_blank_rows(bufnr, 2))
        end)

        it("counts the one row of an empty buffer", function()
            assert.equal(1, BufHelpers.trailing_blank_rows(bufnr, 2))
        end)
    end)

    describe("end_with_one_blank", function()
        local bufnr

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
        end)

        after_each(function()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        --- @param lines string[]
        --- @return string[]
        local function ended(lines)
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
            BufHelpers.end_with_one_blank(bufnr)
            return vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
        end

        it("appends a blank after a text row", function()
            assert.same({ "a", "" }, ended({ "a" }))
        end)

        it("keeps one blank", function()
            assert.same({ "a", "" }, ended({ "a", "" }))
        end)

        it("collapses three blanks to one", function()
            assert.same({ "a", "" }, ended({ "a", "", "", "" }))
        end)

        it("empties whitespace-only rows", function()
            assert.same({ "a", "" }, ended({ "a", "  ", "\t" }))
        end)

        it("empties a blank buffer to one row", function()
            assert.same({ "" }, ended({ "", " " }))
        end)
    end)

    describe("insert_paragraph", function()
        local bufnr

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
        end)

        after_each(function()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        local function lines()
            return vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
        end

        it("replaces an empty buffer", function()
            assert.equal(0, BufHelpers.insert_paragraph(bufnr, 0, { "a", "b" }))
            assert.same({ "a", "b" }, lines())
        end)

        it("replaces a whitespace-only buffer", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { " ", "\t" })
            assert.equal(0, BufHelpers.insert_paragraph(bufnr, 2, { "a" }))
            assert.same({ "a" }, lines())
        end)

        it("puts a blank line after a last line with text", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "x", "y" })
            assert.equal(3, BufHelpers.insert_paragraph(bufnr, 2, { "a" }))
            assert.same({ "x", "y", "", "a" }, lines())
        end)

        it("adds no blank line after a blank last line", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "x", "" })
            assert.equal(2, BufHelpers.insert_paragraph(bufnr, 2, { "a" }))
            assert.same({ "x", "", "a" }, lines())
        end)

        it("puts a blank line before a first line with text", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "x", "y" })
            assert.equal(0, BufHelpers.insert_paragraph(bufnr, 0, { "a" }))
            assert.same({ "a", "", "x", "y" }, lines())
        end)

        it("adds no blank line before a blank first line", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "", "x" })
            BufHelpers.insert_paragraph(bufnr, 0, { "a" })
            assert.same({ "a", "", "x" }, lines())
        end)

        it("separates the text on both sides between two paragraphs", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "x", "y" })
            assert.equal(2, BufHelpers.insert_paragraph(bufnr, 1, { "a" }))
            assert.same({ "x", "", "a", "", "y" }, lines())
        end)

        it("reports a change that starts at the row", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "x", "y" })
            local start_rows = {}
            vim.api.nvim_buf_attach(bufnr, false, {
                on_bytes = function(_, _, _, start_row)
                    table.insert(start_rows, start_row)
                end,
            })

            BufHelpers.insert_paragraph(bufnr, 2, { "a" })

            assert.same({ 2 }, start_rows)
        end)
    end)

    describe("insert_text", function()
        local bufnr
        local text

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_win_set_buf(0, bufnr)
            text = { "Cont" }
            vim.keymap.set(
                { "n", "i", "x", "s" },
                "<Plug>(test-insert)",
                function()
                    BufHelpers.insert_text(text)
                end,
                { buf = bufnr }
            )
        end)

        after_each(function()
            vim.cmd("stopinsert")
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        local function lines()
            return vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
        end

        --- @param keys string
        local function press(keys)
            vim.api.nvim_feedkeys(vim.keycode(keys), "x", false)
        end

        --- Fill the buffer with `original` as its own undo step, press
        --- `keys` then the insert key, and check the result: `expected`
        --- text, the cursor at `cursor`, normal mode, the unnamed register
        --- unchanged, and one `u` back to `original`.
        --- @param original string[]
        --- @param keys string
        --- @param expected string[]
        --- @param cursor integer[] (1,0)-indexed
        local function check(original, keys, expected, cursor)
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, original)
            vim.o.undolevels = vim.o.undolevels
            vim.fn.setreg('"', "kept")

            press(keys .. "<Plug>(test-insert)")

            assert.same(expected, lines())
            assert.same(cursor, vim.api.nvim_win_get_cursor(0))
            assert.equal("n", vim.api.nvim_get_mode().mode)
            assert.equal("kept", vim.fn.getreg('"'))
            vim.cmd("silent undo")
            assert.same(original, lines())
        end

        it("inserts before the cursor in normal mode, as gP", function()
            check({ "abcd" }, "ll", { "abContcd" }, { 1, 6 })
        end)

        it("splits the line around multi-line text", function()
            text = { "x", "y" }
            check({ "abcd" }, "ll", { "abx", "ycd" }, { 2, 1 })
        end)

        it("inserts where typing goes in insert mode", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "abcd" })
            press("lli<Plug>(test-insert)X")
            assert.same({ "abContXcd" }, lines())
        end)

        it("inserts at the end of the line in insert mode", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "abcd" })
            press("A<Plug>(test-insert)X")
            assert.same({ "abcdContX" }, lines())
        end)

        it("replaces a forward selection", function()
            check({ "abcd" }, "lvl", { "aContd" }, { 1, 5 })
        end)

        it("replaces a backward selection", function()
            check({ "abcd" }, "llvh", { "aContd" }, { 1, 5 })
        end)

        it("joins the next line for v$, as v$c", function()
            check({ "abcd", "ef" }, "lv$", { "aContef" }, { 1, 5 })
        end)

        it("replaces a selection ending on a multibyte character", function()
            check({ "aéb" }, "vl", { "Contb" }, { 1, 4 })
        end)

        it("follows selection=exclusive", function()
            vim.o.selection = "exclusive"
            MiniTest.finally(function()
                vim.o.selection = "inclusive"
            end)
            check({ "abcd" }, "lvll", { "aContd" }, { 1, 5 })
        end)

        it("replaces the lines of a linewise selection", function()
            check(
                { "one", "two", "three" },
                "jV",
                { "one", "Cont", "three" },
                { 2, 3 }
            )
        end)

        it("replaces the whole buffer with no extra empty line", function()
            check({ "one", "two" }, "ggVG", { "Cont" }, { 1, 3 })
        end)

        it("replaces a gh select-mode selection", function()
            check({ "abcd" }, "lgh", { "aContcd" }, { 1, 5 })
        end)

        it("replaces a gH select-mode selection", function()
            check({ "one", "two" }, "gH", { "Cont", "two" }, { 1, 3 })
        end)

        it("puts the text once at a block's top-left corner", function()
            check({ "abcd", "efgh" }, "l<C-v>jl", { "aContd", "eh" }, { 1, 5 })
        end)

        it("puts the text at a backward block's top-left corner", function()
            check(
                { "abcd", "efgh" },
                "jll<C-v>kh",
                { "aContd", "eh" },
                { 1, 5 }
            )
        end)

        it("puts the text after a block deleted to $", function()
            check({ "abcd", "ef" }, "l<C-v>j$", { "aCont", "e" }, { 1, 4 })
        end)

        it("puts the text after v$ on the last line", function()
            check({ "ab", "cd" }, "jlv$", { "ab", "cCont" }, { 2, 4 })
        end)

        it("fills an empty buffer from v", function()
            check({ "" }, "v", { "Cont" }, { 1, 3 })
        end)

        it("fills an empty buffer from V", function()
            check({ "" }, "V", { "Cont" }, { 1, 3 })
        end)

        it("continues insert mode after a selection from i_CTRL-O", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "abcd" })
            press("li<C-o>vl<Plug>(test-insert)X")
            assert.same({ "aContXd" }, lines())
        end)

        it(
            "continues insert mode after a selection to the end of the line",
            function()
                vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "abcd" })
                press("lli<C-o>vl<Plug>(test-insert)X")
                assert.same({ "abContX" }, lines())
            end
        )

        it("continues insert mode after a linewise selection", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "one", "two" })
            press("i<C-o>V<Plug>(test-insert)X")
            assert.same({ "ContX", "two" }, lines())
        end)

        it("joins the undo step of insert mode", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "ab" })
            vim.o.undolevels = vim.o.undolevels

            press("Ax<Plug>(test-insert)y<Esc>")
            assert.same({ "abxConty" }, lines())
            vim.cmd("silent undo")

            assert.same({ "ab" }, lines())
        end)

        it("inserts at the cursor for v on an empty last line", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "abc", "" })
            -- Sets '[ on the first line.
            press("lx")

            check(lines(), "Gv", { "ac", "Cont" }, { 2, 3 })
        end)
    end)

    describe("prepend_draft", function()
        local bufnr

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
            -- A `nofile` buffer is never `modified`.
            vim.bo[bufnr].buftype = "acwrite"
        end)

        after_each(function()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        local function lines()
            return vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
        end

        it("adds the text's lines above the draft", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "draft" })

            BufHelpers.prepend_draft(bufnr, "\nfirst\nsecond\n")

            assert.same({ "first", "second", "", "draft" }, lines())
            assert.is_true(vim.bo[bufnr].modified)
        end)

        it("adds nothing for empty text", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "draft" })
            vim.bo[bufnr].modified = false

            BufHelpers.prepend_draft(bufnr, "\n")

            assert.same({ "draft" }, lines())
            assert.is_false(vim.bo[bufnr].modified)
        end)

        it("keeps a window's cursor on its text", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "one", "two" })
            local current = vim.api.nvim_get_current_win()
            local winid =
                vim.api.nvim_open_win(bufnr, false, { split = "below" })
            MiniTest.finally(function()
                vim.api.nvim_win_close(winid, true)
            end)
            vim.api.nvim_win_set_cursor(winid, { 2, 1 })

            BufHelpers.prepend_draft(bufnr, "refused")

            assert.same({ 4, 1 }, vim.api.nvim_win_get_cursor(winid))
            assert.equal(current, vim.api.nvim_get_current_win())
        end)
    end)

    describe("rename", function()
        --- @param name string
        --- @return integer[]
        local function bufs_named(name)
            return vim.tbl_filter(function(b)
                return vim.api.nvim_buf_get_name(b) == name
            end, vim.api.nvim_list_bufs())
        end

        it("leaves no buffer holding the old name", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            BufHelpers.rename(bufnr, "test://rename/old")
            BufHelpers.rename(bufnr, "test://rename/new")

            assert.same({}, bufs_named("test://rename/old"))
            assert.same({ bufnr }, bufs_named("test://rename/new"))

            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        describe("of the current buffer", function()
            --- @type integer
            local alt
            --- @type integer
            local bufnr

            before_each(function()
                alt = vim.api.nvim_create_buf(false, true)
                vim.api.nvim_buf_set_name(alt, "test://rename/alt")
                bufnr = vim.api.nvim_create_buf(false, true)
                BufHelpers.rename(bufnr, "test://rename/cur")
                vim.api.nvim_set_current_buf(alt)
                vim.api.nvim_set_current_buf(bufnr)
            end)

            after_each(function()
                vim.api.nvim_buf_delete(bufnr, { force = true })
                vim.api.nvim_buf_delete(alt, { force = true })
            end)

            it("keeps the window's alternate file, unlisted", function()
                BufHelpers.rename(bufnr, "test://rename/next")

                assert.equal(alt, vim.fn.bufnr("#"))
                assert.is_false(vim.bo[alt].buflisted)
            end)

            it("keeps the alternate file for the buffer's own name", function()
                BufHelpers.rename(bufnr, "test://rename/cur")

                assert.equal(alt, vim.fn.bufnr("#"))
            end)
        end)

        it("raises E95 when a loaded buffer holds the name", function()
            local holder = vim.api.nvim_create_buf(false, true)
            local bufnr = vim.api.nvim_create_buf(false, true)
            BufHelpers.rename(holder, "test://rename/taken")

            local ok, err =
                pcall(BufHelpers.rename, bufnr, "test://rename/taken")

            assert.is_false(ok)
            assert.truthy(tostring(err):find("E95"))
            assert.is_true(vim.api.nvim_buf_is_valid(holder))

            vim.api.nvim_buf_delete(holder, { force = true })
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)
    end)

    describe("claim_name", function()
        local notify_stub

        before_each(function()
            notify_stub = spy.stub(require("agentic.utils.logger"), "notify")
        end)

        after_each(function()
            notify_stub:revert()
        end)

        it("refuses a name a session's loaded buffer holds", function()
            local holder = vim.api.nvim_create_buf(false, true)
            vim.b[holder].agentic_session_id = 1
            BufHelpers.rename(holder, "test://claim/taken")
            local bufnr = vim.api.nvim_create_buf(false, true)

            assert.is_false(BufHelpers.claim_name(bufnr, "test://claim/taken"))

            assert.equal(1, notify_stub.call_count)
            assert.equal(
                "test://claim/taken",
                vim.api.nvim_buf_get_name(holder)
            )
            vim.api.nvim_buf_delete(holder, { force = true })
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("takes the windows of a plain buffer holding the name", function()
            local holder = vim.api.nvim_create_buf(true, false)
            BufHelpers.rename(holder, "test://claim/plain")
            vim.cmd.split()
            local winid = vim.api.nvim_get_current_win()
            vim.api.nvim_win_set_buf(winid, holder)
            local bufnr = vim.api.nvim_create_buf(false, true)

            assert.is_true(BufHelpers.claim_name(bufnr, "test://claim/plain"))

            assert.is_false(vim.api.nvim_buf_is_valid(holder))
            assert.equal(bufnr, vim.api.nvim_win_get_buf(winid))
            assert.equal("test://claim/plain", vim.api.nvim_buf_get_name(bufnr))
            vim.api.nvim_win_close(winid, true)
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)
    end)

    describe("multi_keymap_set", function()
        it("binds nothing for a disabled value", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            local before = #vim.api.nvim_buf_get_keymap(bufnr, "n")
            for _, disabled in ipairs({ "", false, {} }) do
                BufHelpers.multi_keymap_set(disabled, bufnr, function() end)
            end
            BufHelpers.multi_keymap_set(nil, bufnr, function() end)
            assert.equal(before, #vim.api.nvim_buf_get_keymap(bufnr, "n"))
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)
    end)

    describe("shadow_keymap", function()
        --- @type integer
        local bufnr

        --- @return table map The buffer-local `n` map on `<localLeader>y`,
        ---   `{}` with none
        local function local_map()
            local map = vim.api.nvim_buf_call(bufnr, function()
                return vim.fn.maparg("<localLeader>y", "n", false, true)
            end)
            return map.buffer == 1 and map or {}
        end

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
        end)

        after_each(function()
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("puts back a Lua-callback map with its callback and desc", function()
            local original = spy.new(function() end)
            BufHelpers.keymap_set(bufnr, "n", "<localLeader>y", function()
                original()
            end, { desc = "original" })

            local restore = BufHelpers.shadow_keymap(
                bufnr,
                "n",
                "<localLeader>y",
                function() end,
                { desc = "shadow" }
            )
            assert.equal("shadow", local_map().desc)

            restore()
            assert.equal("original", local_map().desc)
            local_map().callback()
            assert.spy(original).was.called(1)
        end)

        it("leaves no map when there was none", function()
            local restore = BufHelpers.shadow_keymap(
                bufnr,
                "n",
                "<localLeader>y",
                function() end
            )
            restore()
            assert.same({}, local_map())
        end)

        it(
            "gives back the original after two shadows restored in reverse",
            function()
                BufHelpers.keymap_set(
                    bufnr,
                    "n",
                    "<localLeader>y",
                    function() end,
                    { desc = "original" }
                )
                local restore_first = BufHelpers.shadow_keymap(
                    bufnr,
                    "n",
                    "<localLeader>y",
                    function() end,
                    { desc = "first" }
                )
                local restore_second = BufHelpers.shadow_keymap(
                    bufnr,
                    "n",
                    "<localLeader>y",
                    function() end,
                    { desc = "second" }
                )

                restore_second()
                restore_first()
                assert.equal("original", local_map().desc)
            end
        )

        it("does nothing on restore once the buffer is gone", function()
            local other = vim.api.nvim_create_buf(false, true)
            local restore = BufHelpers.shadow_keymap(
                other,
                "n",
                "x",
                function() end
            )
            vim.api.nvim_buf_delete(other, { force = true })
            restore()
        end)

        it("does nothing on restore once :bdelete freed the map", function()
            local restore = BufHelpers.shadow_keymap(
                bufnr,
                "n",
                "<localLeader>y",
                function() end
            )
            vim.cmd.bdelete({ bufnr, bang = true })
            restore()
            assert.is_true(vim.api.nvim_buf_is_valid(bufnr))
        end)

        it("leaves a map bound over the shadow in place", function()
            BufHelpers.keymap_set(
                bufnr,
                "n",
                "<localLeader>y",
                function() end,
                { desc = "original" }
            )
            local restore = BufHelpers.shadow_keymap(
                bufnr,
                "n",
                "<localLeader>y",
                function() end
            )
            BufHelpers.keymap_set(
                bufnr,
                "n",
                "<localLeader>y",
                function() end,
                { desc = "newer" }
            )
            restore()
            assert.equal("newer", local_map().desc)
        end)
    end)

    describe("show_rows", function()
        --- @type integer
        local bufnr
        --- @type integer
        local winid

        --- @return integer topline
        local function topline()
            vim.cmd("redraw")
            return vim.fn.line("w0", winid)
        end

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
            local lines = {}
            for i = 1, 50 do
                lines[i] = "line " .. i
            end
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
            winid = vim.api.nvim_open_win(bufnr, true, {
                relative = "editor",
                width = 40,
                height = 20,
                row = 0,
                col = 0,
            })
            vim.wo[winid].scrolloff = 0
        end)

        after_each(function()
            vim.api.nvim_win_close(winid, true)
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        -- Room = 20 rows less a padding of 1.

        it("centres rows that fit", function()
            BufHelpers.show_rows(winid, 1, 20, 24)

            -- 7 rows above the 5, half of the 14 to spare.
            assert.equal(14, topline())
        end)

        it("shows no empty rows past the end of the buffer", function()
            BufHelpers.show_rows(winid, 1, 45, 49)

            assert.equal(32, topline())
        end)

        it("starts rows taller than the window at the top", function()
            vim.wo[winid].scrolloff = 4

            BufHelpers.show_rows(winid, 1, 10, 40)

            assert.equal(11, topline())
            assert.equal(15, vim.api.nvim_win_get_cursor(winid)[1])
        end)

        it("may scroll up", function()
            vim.api.nvim_win_set_cursor(winid, { 50, 0 })

            BufHelpers.show_rows(winid, 1, 0, 2)

            assert.equal(1, topline())
        end)

        it("counts a closed fold as one row", function()
            vim.wo[winid].foldmethod = "manual"
            vim.api.nvim_win_call(winid, function()
                vim.cmd("2,30fold")
            end)

            BufHelpers.show_rows(winid, 1, 35, 39)

            assert.equal(1, topline())
        end)

        it("leaves a cursor that stays in view", function()
            vim.api.nvim_win_set_cursor(winid, { 16, 0 })

            BufHelpers.show_rows(winid, 1, 20, 24)

            assert.equal(16, vim.api.nvim_win_get_cursor(winid)[1])
        end)

        it("leaves a cursor on the last line when the end shows", function()
            vim.wo[winid].scrolloff = 4
            vim.api.nvim_win_set_cursor(winid, { 50, 0 })

            BufHelpers.show_rows(winid, 1, 44, 46)
            assert.equal(50, vim.api.nvim_win_get_cursor(winid)[1])

            local more = {}
            for i = 51, 70 do
                more[#more + 1] = "line " .. i
            end
            vim.api.nvim_buf_set_lines(bufnr, -1, -1, false, more)
            BufHelpers.scroll_down(winid, 1, 45)

            assert.equal(45, topline())
        end)
    end)

    describe("fitting_cursor_line", function()
        --- @type integer
        local bufnr
        --- @type integer
        local winid

        --- @param height integer
        local function open(height)
            bufnr = vim.api.nvim_create_buf(false, true)
            local lines = {}
            for i = 1, 50 do
                lines[i] = "line " .. i
            end
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
            winid = vim.api.nvim_open_win(bufnr, true, {
                relative = "editor",
                width = 40,
                height = height,
                row = 0,
                col = 0,
            })
            vim.wo[winid].scrolloff = 4
            vim.wo[winid].wrap = false
            vim.wo[winid].conceallevel = 2
            vim.wo[winid].foldmethod = "manual"
        end

        --- @param topline integer
        --- @param cursor integer
        --- @return integer lnum
        local function fit(topline, cursor)
            vim.api.nvim_win_set_cursor(winid, { cursor, 0 })
            return BufHelpers.fitting_cursor_line(winid, topline)
        end

        after_each(function()
            vim.api.nvim_win_close(winid, true)
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("keeps a drawn cursor inside the band", function()
            open(20)
            assert.equal(20, fit(10, 20))
        end)

        it("moves a cursor above the band to its top", function()
            open(20)
            assert.equal(14, fit(10, 5))
        end)

        it("moves a cursor below the band to its bottom", function()
            open(20)
            -- Lines 10 to 29 fill the 20 rows. 26 to 29 are 'scrolloff' rows.
            assert.equal(25, fit(10, 40))
        end)

        it("passes over a zero-height line at the bound", function()
            open(20)
            local ns = vim.api.nvim_create_namespace("buf_helpers_test")
            vim.api.nvim_buf_set_extmark(bufnr, ns, 13, 0, {
                conceal_lines = "",
            })

            assert.equal(15, fit(10, 5))
        end)

        it("counts a closed fold as one row", function()
            open(20)
            vim.api.nvim_win_call(winid, function()
                vim.cmd("10,15fold")
            end)

            assert.equal(19, fit(10, 5))
        end)

        it("keeps a cursor inside a closed fold in the band", function()
            open(20)
            vim.api.nvim_win_call(winid, function()
                vim.cmd("18,22fold")
            end)

            assert.equal(20, fit(10, 20))
        end)

        it(
            "counts only the rows the window shows of a skipped topline",
            function()
                open(12)
                vim.wo[winid].wrap = true
                vim.wo[winid].smoothscroll = true
                vim.api.nvim_buf_set_lines(bufnr, 0, 1, false, {
                    string.rep("x", 200),
                })
                vim.api.nvim_win_call(winid, function()
                    vim.fn.winrestview({ topline = 1, skipcol = 160, lnum = 8 })
                end)

                -- Line 1 shows 1 of its 5 rows: line 8 is on row 8.
                assert.equal(8, BufHelpers.fitting_cursor_line(winid, 1))
            end
        )

        it("drops the band at the buffer's first line", function()
            open(20)
            assert.equal(1, fit(1, 1))
        end)

        it("drops the band at the buffer's last line", function()
            open(20)
            assert.equal(50, fit(31, 50))
        end)

        it("takes the bottom bound when the bounds cross", function()
            open(9)
            vim.wo[winid].wrap = true
            vim.api.nvim_buf_set_lines(bufnr, 13, 14, false, {
                string.rep("x", 100),
            })

            -- Line 14 takes 3 rows: the top bound is 14, the bottom 13.
            assert.equal(13, fit(10, 5))
        end)
    end)

    describe("drawn_line_above", function()
        --- @type integer
        local bufnr
        --- @type integer
        local winid

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
            local lines = {}
            for i = 1, 20 do
                lines[i] = "line " .. i
            end
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
            winid = vim.api.nvim_open_win(bufnr, true, {
                relative = "editor",
                width = 40,
                height = 10,
                row = 0,
                col = 0,
            })
            vim.wo[winid].conceallevel = 2
            vim.wo[winid].foldmethod = "manual"
        end)

        after_each(function()
            vim.api.nvim_win_close(winid, true)
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        it("is the line above", function()
            assert.equal(19, BufHelpers.drawn_line_above(winid, 20))
        end)

        it("passes over zero-height lines", function()
            local ns = vim.api.nvim_create_namespace("buf_helpers_test")
            for _, row in ipairs({ 17, 18 }) do
                vim.api.nvim_buf_set_extmark(bufnr, ns, row, 0, {
                    conceal_lines = "",
                })
            end

            assert.equal(17, BufHelpers.drawn_line_above(winid, 20))
        end)

        it("is the start of a closed fold above", function()
            vim.api.nvim_win_call(winid, function()
                vim.cmd("15,19fold")
            end)

            assert.equal(15, BufHelpers.drawn_line_above(winid, 20))
        end)

        it("starts above the closed fold `lnum` is in", function()
            vim.api.nvim_win_call(winid, function()
                vim.cmd("15,20fold")
            end)

            assert.equal(14, BufHelpers.drawn_line_above(winid, 20))
        end)

        it("is nil above the first line", function()
            assert.is_nil(BufHelpers.drawn_line_above(winid, 1))
        end)
    end)

    describe("scroll_down", function()
        it("shows the virtual lines below the last line", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            local lines = {}
            for i = 1, 50 do
                lines[i] = "line " .. i
            end
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
            local winid = vim.api.nvim_open_win(bufnr, true, {
                relative = "editor",
                width = 40,
                height = 20,
                row = 0,
                col = 0,
            })
            MiniTest.finally(function()
                vim.api.nvim_win_close(winid, true)
                vim.api.nvim_buf_delete(bufnr, { force = true })
            end)
            vim.wo[winid].scrolloff = 0
            local ns = vim.api.nvim_create_namespace("buf_helpers_test")
            vim.api.nvim_buf_set_extmark(bufnr, ns, 49, 0, {
                virt_lines = { { { "a" } }, { { "b" } }, { { "c" } } },
            })

            BufHelpers.scroll_down(winid, 0)

            vim.cmd("redraw")
            -- Lines 34 to 50 and the 3 virtual lines fill the 20 rows.
            assert.equal(34, vim.fn.line("w0", winid))
        end)
    end)

    describe("set_fold", function()
        --- Outer fold over lines 2-8, inner fold over lines 4-8.
        local OUTER, INNER = 2, 4
        --- @type integer
        local bufnr
        --- @type integer
        local winid

        before_each(function()
            bufnr = vim.api.nvim_create_buf(false, true)
            local lines = {}
            for i = 1, 9 do
                lines[i] = "line " .. i
            end
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, lines)
            winid = vim.api.nvim_open_win(bufnr, false, {
                relative = "editor",
                width = 40,
                height = 12,
                row = 0,
                col = 0,
            })
            vim.wo[winid].foldmethod = "manual"
            vim.wo[winid].foldminlines = 1
            vim.wo[winid].foldenable = true
            vim.api.nvim_win_call(winid, function()
                -- Inner first: a range on a closed fold's lines grows to it.
                vim.cmd(INNER .. ",8fold")
                vim.cmd(OUTER .. ",8fold")
                vim.cmd("%foldopen!")
            end)
        end)

        after_each(function()
            vim.api.nvim_win_close(winid, true)
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)

        --- @param cmd string
        --- @param lnum integer
        local function fold_cmd(cmd, lnum)
            vim.api.nvim_win_call(winid, function()
                vim.api.nvim_cmd({ cmd = cmd, range = { lnum } }, {})
            end)
        end

        --- Open state of both folds. Opens a closed outer fold to read the
        --- inner one, and closes it again.
        --- @return { outer: boolean, inner: boolean }
        local function states()
            return vim.api.nvim_win_call(winid, function()
                local outer = vim.fn.foldclosed(OUTER) == -1
                if not outer then
                    fold_cmd("foldopen", OUTER)
                end
                local inner = vim.fn.foldclosed(INNER) == -1
                if not outer then
                    fold_cmd("foldclose", OUTER)
                end
                return { outer = outer, inner = inner }
            end)
        end

        --- Give both folds a start state; the inner one first, as a close on
        --- the inner line under a closed outer fold does nothing.
        --- @param outer boolean
        --- @param inner boolean
        local function start_with(outer, inner)
            if not inner then
                fold_cmd("foldclose", INNER)
            end
            if not outer then
                fold_cmd("foldclose", OUTER)
            end
            assert.same({ outer = outer, inner = inner }, states())
        end

        for _, outer in ipairs({ true, false }) do
            for _, inner in ipairs({ true, false }) do
                for _, open in ipairs({ true, false }) do
                    local start = { outer = outer, inner = inner }
                    for name, lnum in pairs({ outer = OUTER, inner = INNER }) do
                        it(
                            string.format(
                                "gives the %s fold open=%s from %s",
                                name,
                                tostring(open),
                                vim.inspect(start, { newline = "" })
                            ),
                            function()
                                start_with(outer, inner)
                                local wanted = vim.deepcopy(start)
                                wanted[name] = open

                                assert.is_nil(
                                    BufHelpers.set_fold(winid, lnum, open)
                                )
                                assert.same(wanted, states())
                                assert.is_nil(
                                    BufHelpers.set_fold(winid, lnum, open)
                                )
                                assert.same(wanted, states())
                            end
                        )
                    end
                end
            end
        end

        for _, open in ipairs({ true, false }) do
            it(
                "returns E490 where no fold starts, open=" .. tostring(open),
                function()
                    start_with(true, false)

                    for _, lnum in ipairs({ 1, 3, 5 }) do
                        local err = BufHelpers.set_fold(winid, lnum, open)
                        assert.is_not_nil(err and err:match("^E490"))
                    end
                    assert.same({ outer = true, inner = false }, states())
                end
            )
        end
    end)
end)
