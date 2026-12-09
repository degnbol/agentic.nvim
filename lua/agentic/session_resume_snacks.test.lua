local assert = require("tests.helpers.assert")
local MiniTest = require("mini.test")
local spy = require("tests.helpers.spy")

describe("agentic.SessionResumeSnacks", function()
    local SessionResume = require("agentic.session_resume")
    local SessionResumeSnacks = require("agentic.session_resume_snacks")

    --- @type TestStub
    local delete_each_stub
    --- @type TestStub
    local show_picker_stub
    --- The options the last `Snacks.picker.pick` call got.
    --- @type table|nil
    local pick_opts
    local original_snacks = package.loaded.snacks

    --- A fake snacks picker whose selection is `selected`.
    --- @param selected table[]
    local function fake_picker(selected)
        return {
            selected = function()
                return selected
            end,
            refresh = spy.new(function() end),
            close = spy.new(function() end),
        }
    end

    --- A fake finder context of the search `search`.
    --- @param search string
    local function fake_ctx(search)
        return {
            filter = { search = search },
            opts = function(_, opts)
                return opts
            end,
        }
    end

    --- The rows the finder of the last pick gives in title mode.
    --- @return agentic.SessionResumeSnacks.Item[]
    local function title_rows()
        --- @cast pick_opts table
        return pick_opts.finder({ live = false }, fake_ctx(""))
    end

    --- @return agentic.SessionResume.PickerItem[]
    local function make_items()
        return SessionResume.build_items({
            {
                id = "a",
                path = "/a",
                cwd = "/p",
                first_message = "A",
                modified = 2,
                agent_task = false,
            },
            {
                id = "b",
                path = "/b",
                cwd = "/p",
                first_message = "B",
                modified = 1,
                agent_task = false,
            },
        })
    end

    before_each(function()
        pick_opts = nil
        package.loaded.snacks = {
            picker = {
                pick = function(opts)
                    pick_opts = opts
                end,
            },
        }
        delete_each_stub = spy.stub(SessionResume, "delete_each")
        show_picker_stub = spy.stub(SessionResume, "show_picker")
    end)

    after_each(function()
        package.loaded.snacks = original_snacks
        delete_each_stub:revert()
        show_picker_stub:revert()
    end)

    it("drops the deleted rows from the list it shows", function()
        local items = make_items()
        SessionResumeSnacks.show(items, function() end, { scope = "local" })
        --- @cast pick_opts table
        local rows = title_rows()
        delete_each_stub:returns({ a = true })
        local picker = fake_picker({ rows[1], rows[2] })

        pick_opts.actions.agentic_session_delete(picker)

        assert.same(
            { "a", "b" },
            vim.tbl_map(function(item)
                return item.id
            end, delete_each_stub.calls[1][1])
        )
        assert.same(
            { items[1].display },
            vim.tbl_map(function(row)
                return row.text
            end, title_rows())
        )
        assert.equal(1, picker.refresh.call_count)
    end)

    it("searches again after a delete in search mode", function()
        SessionResumeSnacks.show(
            make_items(),
            function() end,
            { scope = "local" }
        )
        --- @cast pick_opts table
        delete_each_stub:returns({ x = true })
        local picker = fake_picker({ { session = { id = "x" } } })
        picker.opts = { live = true }

        pick_opts.actions.agentic_session_delete(picker)

        assert.equal("x", delete_each_stub.calls[1][1][1].id)
        assert.equal(1, picker.refresh.call_count)
    end)

    it("deletes nothing on an empty list", function()
        SessionResumeSnacks.show({}, function() end, { scope = "local" })

        --- @cast pick_opts table
        pick_opts.actions.agentic_session_delete(fake_picker({}))

        assert.spy(delete_each_stub).was.called(0)
    end)

    it("closes, then gives the pick", function()
        local items = make_items()
        local picked = spy.new(function() end)
        SessionResumeSnacks.show(items, picked, { scope = "local" })
        --- @cast pick_opts table
        local picker = fake_picker({})

        pick_opts.confirm(picker, title_rows()[2])

        assert.equal(1, picker.close.call_count)
        assert.equal("b", picked.calls[1][1].id)
    end)

    it("opens the preview at its last line", function()
        local preview_stub = spy.stub(SessionResume, "preview")
        MiniTest.finally(function()
            preview_stub:revert()
        end)
        preview_stub:returns("a\nb\nc")
        local items = make_items()
        SessionResumeSnacks.show(items, function() end, { scope = "local" })
        --- @cast pick_opts table
        local buf = vim.api.nvim_create_buf(false, true)
        local win = vim.api.nvim_open_win(
            buf,
            false,
            { relative = "editor", row = 0, col = 0, width = 10, height = 1 }
        )
        MiniTest.finally(function()
            vim.api.nvim_win_close(win, true)
        end)

        pick_opts.preview({
            item = title_rows()[1],
            win = win,
            preview = {
                reset = function() end,
                set_lines = function(_, lines)
                    vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
                end,
            },
        })

        assert.same({ 3, 0 }, vim.api.nvim_win_get_cursor(win))
    end)

    it("opens again in the other scope, with the mode and query", function()
        SessionResumeSnacks.show(
            {},
            function() end,
            { scope = "all", marked_id = "m" }
        )
        --- @cast pick_opts table
        local picker = fake_picker({})
        picker.opts = { live = true }
        picker.input = {
            get = function()
                return "needle"
            end,
        }

        pick_opts.actions.agentic_session_scope(picker)

        local opts = show_picker_stub.calls[1][1]
        assert.equal("local", opts.scope)
        assert.equal("m", opts.marked_id)
        assert.is_true(opts.live)
        assert.equal("needle", opts.query)
    end)

    it("opens with the mode and query it is given", function()
        SessionResumeSnacks.show(
            {},
            function() end,
            { scope = "local", live = true, query = "needle" }
        )
        --- @cast pick_opts table
        assert.is_true(pick_opts.live)
        assert.equal("needle", pick_opts.search)
        assert.is_nil(pick_opts.pattern)

        SessionResumeSnacks.show(
            {},
            function() end,
            { scope = "local", query = "title" }
        )
        assert.is_false(pick_opts.live)
        assert.equal("title", pick_opts.pattern)
    end)

    it("<a-t> switches the mode and moves the typed text", function()
        SessionResumeSnacks.show({}, function() end, { scope = "local" })
        --- @cast pick_opts table
        local picker = fake_picker({})
        picker.opts = { live = false }
        picker.input = {
            get = function()
                return "needle"
            end,
            set = spy.new(function() end),
        }
        picker.find = spy.new(function() end)

        pick_opts.actions.agentic_session_live(picker)
        pick_opts.actions.agentic_session_live(picker)

        assert.is_false(picker.opts.live)
        assert.same(
            { picker.input, "", "needle", n = 3 },
            picker.input.set.calls[1]
        )
        assert.same(
            { picker.input, "needle", "", n = 3 },
            picker.input.set.calls[2]
        )
        assert.same({ picker, { refresh = true }, n = 2 }, picker.find.calls[1])
        assert.equal(
            "agentic_session_live",
            pick_opts.win.input.keys["<a-t>"][1]
        )
    end)

    describe("live finder", function()
        local PROC = "snacks.picker.source.proc"
        local original_proc = package.loaded[PROC]
        --- Gives the options it is called with.
        --- @type TestSpy
        local proc_stub

        before_each(function()
            proc_stub = spy.new(function(opts)
                return opts
            end)
            package.loaded[PROC] = { proc = proc_stub }
        end)

        after_each(function()
            package.loaded[PROC] = original_proc
        end)

        it("gives the title rows without a query", function()
            local items = make_items()
            SessionResumeSnacks.show(items, function() end, { scope = "local" })
            --- @cast pick_opts table

            local rows = pick_opts.finder({ live = true }, fake_ctx(""))

            assert.equal(items[1].display, rows[1].text)
            assert.spy(proc_stub).was.called(0)
        end)

        it(
            "runs the search of the query and keeps the rows of sessions",
            function()
                SessionResumeSnacks.show({}, function() end, { scope = "all" })
                --- @cast pick_opts table

                local opts =
                    pick_opts.finder({ live = true }, fake_ctx("needle"))

                assert.equal("node", opts.cmd)
                assert.same(
                    { "search", "needle" },
                    vim.list_slice(opts.args, 2)
                )
                local row = vim.json.encode({
                    id = "s",
                    path = "/s",
                    cwd = "/p",
                    firstMessage = "P",
                    modified = 1,
                    agentTask = false,
                    line = "hit",
                })
                local item = opts.transform({ text = row })
                assert.equal("s", item.session.id)
                assert.equal(item.session.display, item.text)
                assert.is_false(opts.transform({ text = "bad" }))
            end
        )

        it("searches the editor cwd in the local scope", function()
            SessionResumeSnacks.show({}, function() end, { scope = "local" })
            --- @cast pick_opts table

            local opts = pick_opts.finder({ live = true }, fake_ctx("needle"))

            assert.equal(vim.fn.getcwd(), opts.args[#opts.args])
        end)
    end)
end)
