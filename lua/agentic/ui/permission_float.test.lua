--- @diagnostic disable: invisible, missing-fields
local assert = require("tests.helpers.assert")

describe("agentic.ui.PermissionFloat", function()
    --- @type agentic.ui.PermissionFloat
    local PermissionFloat
    --- @type agentic.ui.MessageWriter
    local MessageWriter

    before_each(function()
        PermissionFloat = require("agentic.ui.permission_float")
        MessageWriter = require("agentic.ui.message_writer")
    end)

    describe("open_keys", function()
        local Config = require("agentic.config")
        local saved

        before_each(function()
            saved = Config.keymaps.permission_open
        end)

        after_each(function()
            Config.keymaps.permission_open = saved
        end)

        it("opens in a split after <C-w> and in a tab after <C-w>g", function()
            Config.keymaps.permission_open = "<F5>"
            local BufHelpers = require("agentic.utils.buf_helpers")
            local keys = PermissionFloat.open_keys()
            assert.same(
                { "<F5>", "<C-w><F5>", "<C-w>g<F5>" },
                vim.tbl_map(function(key)
                    return key.lhs
                end, keys)
            )
            assert.is_nil(keys[1].open)
            assert.equal(BufHelpers.open_split, keys[2].open)
            assert.equal(BufHelpers.open_tab, keys[3].open)
        end)

        it("gives none when the key is disabled", function()
            Config.keymaps.permission_open = false
            assert.same({}, PermissionFloat.open_keys())
        end)
    end)

    describe("_anchor_position", function()
        it("NW: (row_offset, col_offset)", function()
            local row, col =
                PermissionFloat._anchor_position("NW", 200, 100, 2, 3)
            assert.equal(2, row)
            assert.equal(3, col)
        end)

        it("NE: (row_offset, win_w + col_offset)", function()
            local row, col =
                PermissionFloat._anchor_position("NE", 200, 100, 1, -1)
            assert.equal(1, row)
            assert.equal(199, col)
        end)

        it("SW: (win_h + row_offset, col_offset)", function()
            local row, col =
                PermissionFloat._anchor_position("SW", 200, 100, -1, 4)
            assert.equal(99, row)
            assert.equal(4, col)
        end)

        it("SE: (win_h + row_offset, win_w + col_offset)", function()
            local row, col =
                PermissionFloat._anchor_position("SE", 200, 100, -2, -3)
            assert.equal(98, row)
            assert.equal(197, col)
        end)
    end)

    describe("lifecycle", function()
        --- @type integer
        local chat_bufnr
        --- @type integer|nil
        local chat_winid
        --- @type agentic.ui.MessageWriter
        local writer
        --- @type agentic.ui.PermissionFloat
        local float

        --- @return agentic.PermissionOption[]
        local function make_options()
            return {
                {
                    optionId = "allow-once",
                    name = "Allow once",
                    kind = "allow_once",
                },
                {
                    optionId = "reject-once",
                    name = "Reject once",
                    kind = "reject_once",
                },
            }
        end

        before_each(function()
            vim.cmd("tabnew")

            chat_bufnr = vim.api.nvim_create_buf(false, true)
            chat_winid = vim.api.nvim_open_win(chat_bufnr, true, {
                relative = "editor",
                width = 80,
                height = 40,
                row = 0,
                col = 0,
            })

            writer = MessageWriter:new(chat_bufnr)
            float = PermissionFloat:new(writer, { agent = chat_bufnr })
        end)

        after_each(function()
            pcall(function()
                float:close()
            end)
            if chat_winid and vim.api.nvim_win_is_valid(chat_winid) then
                vim.api.nvim_win_close(chat_winid, true)
            end
            if chat_bufnr and vim.api.nvim_buf_is_valid(chat_bufnr) then
                vim.api.nvim_buf_delete(chat_bufnr, { force = true })
            end
            pcall(function()
                vim.cmd("tabclose")
            end)
        end)

        it("open() creates a focusable float window and buffer", function()
            local mapping = float:open(make_options())

            assert.is_not_nil(mapping)
            local winid = float._winid --[[@as integer]]
            local bufnr = float._bufnr --[[@as integer]]
            assert.is_not_nil(winid)
            assert.is_true(vim.api.nvim_win_is_valid(winid))
            assert.is_not_nil(bufnr)
            assert.is_true(vim.api.nvim_buf_is_valid(bufnr))

            local cfg = vim.api.nvim_win_get_config(winid)
            assert.equal("win", cfg.relative)
            assert.is_true(cfg.focusable)
            assert.equal(bufnr, float:get_bufnr())
        end)

        it("open() maps each option's kind key to its id", function()
            assert.same({
                ["<localLeader>y"] = "allow-once",
                ["<localLeader>n"] = "reject-once",
                ["<localLeader>x"] = "__reject_all__",
            }, float:open(make_options()))
        end)

        it("open() labels each option with its key", function()
            float:open(make_options())
            local first =
                vim.api.nvim_buf_get_lines(float._bufnr, 0, 1, false)[1]
            local label = vim.fn.keytrans(vim.keycode("<localLeader>y"))
            assert.equal(1, first:find(label .. ".", 1, true))
        end)

        it(
            "open() gives an option whose kind key is taken a positional key",
            function()
                local options = make_options()
                table.insert(options, 2, {
                    optionId = "allow-once-2",
                    name = "Allow once too",
                    kind = "allow_once",
                })

                local mapping = float:open(options)

                assert.equal("allow-once", mapping["<localLeader>y"])
                assert.equal("allow-once-2", mapping["<localLeader>2"])
            end
        )

        it(
            "with no window showing the chat, shows on the first window of the tab",
            function()
                vim.api.nvim_win_close(chat_winid --[[@as integer]], true)

                float:open(make_options())

                assert.equal("tab", float:get_host())
                assert.equal(
                    vim.api.nvim_tabpage_list_wins(0)[1],
                    vim.api.nvim_win_get_config(float._winid).win
                )
            end
        )

        it("place() shows the float once the chat is shown", function()
            vim.api.nvim_win_close(chat_winid --[[@as integer]], true)
            float:open(make_options())
            vim.api.nvim_win_set_buf(0, chat_bufnr)

            float:place()

            local cfg = vim.api.nvim_win_get_config(float._winid)
            assert.equal("win", cfg.relative)
            assert.equal(vim.api.nvim_get_current_win(), cfg.win)
            assert.equal("anchor", float:get_host())
        end)

        it("anchors to the chat in the current tab first", function()
            vim.cmd("tabnew")
            local current_win = vim.api.nvim_get_current_win()
            vim.api.nvim_win_set_buf(current_win, chat_bufnr)

            float:open(make_options())

            assert.equal(
                current_win,
                vim.api.nvim_win_get_config(float._winid).win
            )
            float:close()
            vim.cmd("tabclose")
        end)

        it("follows into a tab without the chat", function()
            float:open(make_options())
            vim.cmd("tabnew")
            local tab_win = vim.api.nvim_get_current_win()

            float:place()

            assert.equal("tab", float:get_host())
            assert.equal(tab_win, vim.api.nvim_win_get_config(float._winid).win)
            float:close()
            vim.cmd("tabclose")
        end)

        it("place() reopens a float its user closed", function()
            float:open(make_options())
            vim.api.nvim_win_close(float._winid, true)

            float:place()

            assert.is_true(vim.api.nvim_win_is_valid(float._winid))
        end)

        it("place() leaves a float already in place alone", function()
            float:open(make_options())
            local winid = float._winid

            float:place()

            assert.equal(winid, float._winid)
        end)

        it("close() closes window and deletes the buffer", function()
            float:open(make_options())
            --- @type integer
            local opened_winid = float._winid
            --- @type integer
            local opened_bufnr = float._bufnr

            float:close()

            assert.is_nil(float._winid)
            assert.is_nil(float._bufnr)
            assert.is_false(vim.api.nvim_win_is_valid(opened_winid))
            assert.is_false(vim.api.nvim_buf_is_valid(opened_bufnr))
        end)

        it("open() gives each request a new buffer", function()
            float:open(make_options())
            local first_bufnr = float._bufnr --[[@as integer]]

            float:open(make_options())

            assert.is_false(vim.api.nvim_buf_is_valid(first_bufnr))
            assert.is_true(float._bufnr ~= first_bufnr)
        end)

        it("close() is idempotent", function()
            float:open(make_options())
            float:close()
            -- Second close must not error
            assert.has_no_errors(function()
                float:close()
            end)
        end)

        it(
            "place() moves the float to the tab's first window once its chat window closes",
            function()
                float:open(make_options())

                vim.api.nvim_win_close(chat_winid --[[@as integer]], true)
                float:place()

                assert.equal("tab", float:get_host())
                assert.equal(
                    vim.api.nvim_tabpage_list_wins(0)[1],
                    vim.api.nvim_win_get_config(float._winid).win
                )
            end
        )

        it("reopen replaces the previous float", function()
            float:open(make_options())
            --- @type integer
            local first_winid = float._winid

            float:open(make_options())
            --- @type integer
            local second_winid = float._winid

            assert.is_false(vim.api.nvim_win_is_valid(first_winid))
            assert.is_true(vim.api.nvim_win_is_valid(second_winid))
            assert.are_not.equal(first_winid, second_winid)
        end)

        describe("with no window showing the anchor", function()
            local Config = require("agentic.config")
            --- @type integer
            local anchor_bufnr
            --- @type string|false
            local saved_open_keys
            --- @type table
            local saved_float_cfg

            --- @param chunks [string, string][]|nil
            --- @return string|nil
            local function chunk_text(chunks)
                return chunks and chunks[1][1] or nil
            end

            before_each(function()
                anchor_bufnr = vim.api.nvim_create_buf(false, true)
                vim.api.nvim_buf_set_name(
                    anchor_bufnr,
                    "/tmp/agentic/transcript-a"
                )
                saved_open_keys = Config.keymaps.permission_open
                saved_float_cfg = vim.deepcopy(Config.permission_float)
                Config.keymaps.permission_open = "<localLeader>p"
            end)

            after_each(function()
                Config.keymaps.permission_open = saved_open_keys
                Config.permission_float = saved_float_cfg
                vim.g.maplocalleader = nil
                vim.api.nvim_buf_delete(anchor_bufnr, { force = true })
            end)

            it("shows on the chat, titled with the anchor's title", function()
                float:open(make_options(), anchor_bufnr, "finder")

                assert.equal("chat", float:get_host())
                local cfg = vim.api.nvim_win_get_config(float._winid)
                assert.equal(chat_winid, cfg.win)
                assert.equal("finder", chunk_text(cfg.title))
                assert.equal("<Bslash>p", chunk_text(cfg.footer))
            end)

            it("writes a space leader as <Space>", function()
                vim.g.maplocalleader = " "

                float:open(make_options(), anchor_bufnr)

                local cfg = vim.api.nvim_win_get_config(float._winid)
                assert.equal("<Space>p", chunk_text(cfg.footer))
            end)

            it("shows no hint when the open key is disabled", function()
                Config.keymaps.permission_open = false

                float:open(make_options(), anchor_bufnr)

                local cfg = vim.api.nvim_win_get_config(float._winid)
                assert.is_nil(chunk_text(cfg.footer))
            end)

            it(
                "without a border, shows the hint as the last body line",
                function()
                    Config.permission_float.border = "none"

                    float:open(make_options(), anchor_bufnr)

                    local lines =
                        vim.api.nvim_buf_get_lines(float._bufnr, 0, -1, false)
                    assert.equal(4, #lines)
                    assert.equal("<Bslash>p", lines[4])
                    assert.equal(4, vim.api.nvim_win_get_height(float._winid))
                end
            )

            it(
                "without a border, shows the title as the first body line",
                function()
                    Config.permission_float.border = "none"

                    float:open(make_options(), anchor_bufnr, "finder")

                    local lines =
                        vim.api.nvim_buf_get_lines(float._bufnr, 0, -1, false)
                    assert.same(
                        { "finder", "<Bslash>p" },
                        { lines[1], lines[5] }
                    )
                    assert.equal(5, vim.api.nvim_win_get_height(float._winid))
                end
            )

            it(
                "on a border with no top edge, shows the hint as a body line",
                function()
                    Config.permission_float.border = "shadow"

                    float:open(make_options(), anchor_bufnr)

                    local lines =
                        vim.api.nvim_buf_get_lines(float._bufnr, 0, -1, false)
                    assert.equal("<Bslash>p", lines[4])
                    assert.is_nil(
                        chunk_text(
                            vim.api.nvim_win_get_config(float._winid).footer
                        )
                    )
                end
            )

            it(
                "moves to a window showing the anchor, without title or hint",
                function()
                    Config.permission_float.border = "none"
                    float:open(make_options(), anchor_bufnr)

                    local anchor_win = vim.api.nvim_open_win(
                        anchor_bufnr,
                        false,
                        { split = "below", win = -1 }
                    )
                    float:place()

                    assert.equal("anchor", float:get_host())
                    local cfg = vim.api.nvim_win_get_config(float._winid)
                    assert.equal(anchor_win, cfg.win)
                    assert.is_nil(chunk_text(cfg.title))
                    assert.equal(
                        3,
                        #vim.api.nvim_buf_get_lines(float._bufnr, 0, -1, false)
                    )
                    vim.api.nvim_win_close(anchor_win, true)
                end
            )

            it(
                "shows titled on the tab's first window while no window shows the chat either",
                function()
                    vim.api.nvim_win_close(chat_winid --[[@as integer]], true)

                    float:open(make_options(), anchor_bufnr, "finder")

                    assert.equal("tab", float:get_host())
                    local cfg = vim.api.nvim_win_get_config(float._winid)
                    assert.equal(vim.api.nvim_tabpage_list_wins(0)[1], cfg.win)
                    assert.equal("finder", chunk_text(cfg.title))
                    assert.equal("<Bslash>p", chunk_text(cfg.footer))
                end
            )

            it(
                "prefers a window showing the anchor, then the chat, in the current tab",
                function()
                    float:open(make_options(), anchor_bufnr)
                    vim.cmd("tabnew")
                    local first = vim.api.nvim_get_current_win()
                    vim.cmd("vsplit")
                    local second = vim.api.nvim_get_current_win()

                    float:place()
                    assert.equal("tab", float:get_host())

                    vim.api.nvim_win_set_buf(first, chat_bufnr)
                    float:place()
                    assert.equal("chat", float:get_host())
                    assert.equal(
                        first,
                        vim.api.nvim_win_get_config(float._winid).win
                    )

                    vim.api.nvim_win_set_buf(second, anchor_bufnr)
                    float:place()
                    assert.equal("anchor", float:get_host())
                    assert.equal(
                        second,
                        vim.api.nvim_win_get_config(float._winid).win
                    )
                    float:close()
                    vim.cmd("tabclose")
                end
            )
        end)
    end)
end)
