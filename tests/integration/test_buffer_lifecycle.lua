local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

describe("Buffer lifecycle", function()
    local child = Child:new()

    before_each(function()
        child.setup()
    end)

    after_each(function()
        -- A test that quits the child leaves nothing to stop.
        pcall(child.stop)
    end)

    --- Whether the child still answers. `child.is_running()` stays true after
    --- the child exits by itself.
    --- @return boolean
    local function child_alive()
        return (pcall(child.lua_get, "1"))
    end

    --- Show a chat in the current window and give its session an id and a
    --- temporary session folder, as a session/new response would. Exposes it
    --- as `_G.s`.
    --- @param id string|nil The ACP and chat id. Default `sid-1`
    local function open_session(id)
        child.cmd("Agentic")
        child.flush()
        child.lua(
            [[
_G.s = require("agentic.session_registry").owner_of_buf(
    vim.api.nvim_get_current_buf()
)
_G.s.session_id = ...
_G.s.chat_history.chat_id = ...
_G.s.chat_history.session_id = ...
_G.s:_name_buffers()
_G.chat = _G.s.widget.buf_nrs.agent
-- What ACP notifications reach.
_G.h = _G.s:_build_handlers()
_G.user_msg = function(text)
    return { type = "user", text = text, timestamp = 0, provider_name = "p" }
end
]],
            { id or "sid-1" }
        )
    end

    --- Add a message the way a streaming update does, `mid_turn` or not.
    --- @param mid_turn boolean
    local function mutate(mid_turn)
        child.lua(
            [[
_G.s._foreground = ... and "running" or "idle"
_G.s.chat_history:add_message(_G.user_msg("hello"))
_G.s:_history_changed(_G.s.chat_history)
]],
            { mid_turn }
        )
    end

    --- @return boolean
    local function chat_modified()
        return child.lua_get("vim.bo[_G.chat].modified")
    end

    --- @return boolean
    local function session_file_exists()
        return child.lua_get([[
vim.uv.fs_stat(require("agentic.ui.chat_history").get_file_path("sid-1", _G.s._cwd)) ~= nil
]])
    end

    --- @return integer
    local function live_sessions()
        return child.lua_get(
            [[vim.tbl_count(require("agentic.session_registry").by_id)]]
        )
    end

    describe("chat modified", function()
        it("is set by a mid-turn mutation", function()
            open_session()
            mutate(true)
            assert.is_true(chat_modified())
        end)

        it("is unchanged by a render-only write", function()
            open_session()
            child.lua([[
_G.s.message_writer:write_message(
    require("agentic.payloads").text_chunk("rendered")
)
]])
            assert.is_false(chat_modified())
        end)

        it(
            "is cleared by :w when idle, which writes the session file",
            function()
                open_session()
                child.lua([[
_G.s.chat_history:add_message(_G.user_msg("hello"))
_G.s:_sync_modified(_G.s.chat_history)
vim.api.nvim_set_current_win(_G.s.widget:home_win())
]])
                assert.is_true(chat_modified())

                child.cmd("write")

                assert.is_false(chat_modified())
                assert.is_true(session_file_exists())
            end
        )

        it("stays set after :w while a turn runs", function()
            open_session()
            mutate(true)
            child.lua([[vim.api.nvim_set_current_win(_G.s.widget:home_win())]])

            child.cmd("write")

            assert.is_true(chat_modified())
            assert.is_true(session_file_exists())
        end)

        it("is cleared by an idle mutation, which persists at once", function()
            open_session()
            mutate(false)
            assert.is_false(chat_modified())
            assert.is_true(session_file_exists())
        end)

        it("is clean after a re-create from history", function()
            open_session()
            child.lua([[
_G.s.chat_history:add_message(_G.user_msg("unsaved"))
_G.s:_sync_modified(_G.s.chat_history)
]])
            assert.is_true(chat_modified())
            child.lua([[
local history = require("agentic.ui.chat_history"):new()
history.messages = { _G.user_msg("restored") }
_G.s:replace_with_history(history)
]])
            child.flush()
            child.lua([[
require("tests.mocks.pi_process_mock").last():answer_setup("sid-2")
]])
            child.flush()
            assert.equal("sid-2", child.lua_get("_G.s.session_id"))
            assert.is_false(chat_modified())
        end)
    end)

    describe("quitting", function()
        it(":qa refuses mid-turn", function()
            open_session()
            mutate(true)

            local result = child.lua_get([[{ pcall(vim.cmd, "qa") }]])

            assert.is_false(result[1])
            assert.truthy(tostring(result[2]):find("E37"))
            assert.is_true(child_alive())
        end)

        it(":wqa mid-turn writes the history and refuses to quit", function()
            open_session()
            mutate(true)

            pcall(child.cmd, "wqa")
            vim.uv.sleep(100)

            assert.is_true(child_alive())
            assert.is_true(session_file_exists())
            assert.is_true(chat_modified())
        end)

        it(":wqa when idle quits", function()
            open_session()
            mutate(false)

            pcall(child.cmd, "wqa")
            vim.uv.sleep(100)

            assert.is_false(child_alive())
        end)

        --- Make the session take a submitted prompt and start its turn.
        local function accept_prompts()
            child.lua([[
_G.sent = {}
_G.s.widget.input_dispatch.on_submit = function(text)
    table.insert(_G.sent, text)
    _G.s:_on_turn_state({ state = "running" })
    return true
end
]])
        end

        for _, cmd in ipairs({ "wq", "x" }) do
            it(":" .. cmd .. " in the input submits and closes it", function()
                open_session()
                accept_prompts()
                child.lua([[
local input = _G.s.widget.buf_nrs.input
vim.api.nvim_buf_set_lines(input, 0, -1, false, { "hello" })
vim.api.nvim_set_current_win(_G.s.widget:input_win())
vim.cmd("stopinsert")
]])

                child.cmd(cmd)

                assert.equal(
                    0,
                    child.lua_get(
                        "#vim.fn.win_findbuf(_G.s.widget.buf_nrs.input)"
                    )
                )
                assert.is_true(
                    child.lua_get("#vim.fn.win_findbuf(_G.chat) > 0")
                )
                assert.same({ "hello" }, child.lua_get("_G.sent"))
            end)
        end
    end)

    describe("windows", function()
        --- The window showing the session's `panel`: the home window for the
        --- chat, the input panel (opened when closed) for the input.
        local wins = {
            agent = "_G.s.widget:home_win()",
            input = "_G.s.widget:input_win()",
        }
        for _, panel in ipairs({ "agent", "input" }) do
            it(":q on the " .. panel .. " window keeps the session", function()
                child.cmd("vsplit")
                open_session()
                mutate(false)
                child.lua("vim.api.nvim_set_current_win(" .. wins[panel] .. ")")

                child.cmd("quit")
                child.flush()

                assert.equal(1, live_sessions())
            end)
        end

        it("an empty session ends when its last window closes", function()
            child.cmd("vsplit")
            open_session()

            child.cmd("quit")
            child.flush()

            assert.equal(0, live_sessions())
        end)

        it(
            "a session without a prompt ends when its last window closes",
            function()
                child.cmd("vsplit")
                open_session()
                child.lua([[
_G.s.chat_history:add_message({ type = "system_message", text = "", update = false, tools_added = {}, tools_removed = {} })
_G.s:_history_changed(_G.s.chat_history)
]])

                child.cmd("quit")
                child.flush()

                assert.equal(0, live_sessions())
                assert.is_false(child.lua_get([[vim.uv.fs_stat(
    require("agentic.ui.chat_history").get_file_path("sid-1", _G.s._cwd)
) ~= nil]]))
            end
        )

        it(
            "a session with an unsent draft survives losing its windows",
            function()
                child.cmd("vsplit")
                open_session()
                child.lua([[
local input = _G.s.widget.buf_nrs.input
vim.api.nvim_buf_set_lines(input, 0, -1, false, { "draft" })
require("agentic.utils.buf_helpers").sync_modified(input)
]])
                child.cmd("quit")
                child.flush()

                assert.equal(1, live_sessions())
            end
        )

        it(
            "a new session started from a chat that fills its tab shows in that tab",
            function()
                child.cmd("tabnew")
                open_session()
                local tab = child.api.nvim_get_current_tabpage()

                child.lua([[require("agentic").new_session()]])
                child.flush()
                vim.uv.sleep(50)
                child.flush()

                assert.is_true(child.api.nvim_tabpage_is_valid(tab))
                local home = child.lua_get(
                    [[require("agentic.session_registry").current().widget:home_win()]]
                )
                assert.is_not.equal(vim.NIL, home)
                assert.equal(tab, child.api.nvim_win_get_tabpage(home))
            end
        )
    end)

    describe("names and flags", function()
        it("a title equal to a panel name renames the chat", function()
            open_session()

            local result = child.lua_get(
                [[{ pcall(_G.s.widget.set_chat_title, _G.s.widget, "input") }]]
            )

            assert.is_true(result[1])
        end)

        it("a drained queue leaves an empty input unmodified", function()
            open_session()
            child.lua([[
local widget = _G.s.widget
vim.api.nvim_buf_set_lines(widget.buf_nrs.input, 0, -1, false, { "queued" })
widget.input_dispatch:_queue_line_range(0, 0)
vim.api.nvim_set_current_win(widget:home_win())
widget.input_dispatch:consume_queued_block()
]])

            assert.is_false(
                child.lua_get("vim.bo[_G.s.widget.buf_nrs.input].modified")
            )
        end)
    end)

    describe("a wiped panel buffer", function()
        --- Open a session in this tabpage, then another as `_G.s` in a new
        --- one, keeping the first as `_G.other` and its buffers as
        --- `_G.other_bufs`.
        local function open_two_sessions()
            open_session("sid-0")
            child.lua([[
_G.other = _G.s
_G.other_bufs = vim.deepcopy(_G.s.widget.buf_nrs)
]])
            child.cmd("tabnew")
            child.new_session()
            open_session()
        end

        --- Wipe `panel` of `_G.s` and clear `v:errmsg`.
        --- @param panel string
        local function wipe(panel)
            child.lua(
                [[
local panel = ...
_G.wiped = _G.s.widget.buf_nrs[panel]
vim.cmd.bwipeout(_G.wiped)
vim.v.errmsg = ""
]],
                { panel }
            )
        end

        after_each(function()
            if child_alive() and child.lua_get("_G.other_bufs ~= nil") then
                assert.is_true(child.lua_get([[
vim.deep_equal(_G.other.widget.buf_nrs, _G.other_bufs)
    and vim.iter(vim.tbl_values(_G.other_bufs)):all(vim.api.nvim_buf_is_valid)
]]))
            end
        end)

        it("of the info renders and opens again", function()
            open_two_sessions()
            wipe("info")

            assert.is_true(child.lua_get("pcall(_G.s.render_info, _G.s)"))
            child.lua([[vim.api.nvim_set_current_win(_G.s.widget:home_win())]])
            child.type_keys("\\I")

            local info = child.lua_get("_G.s.widget.buf_nrs.info")
            assert.is_not.equal(child.lua_get("_G.wiped"), info)
            assert.is_not.equal(
                vim.NIL,
                child.lua_get([[_G.s.widget:panel_win("info")]])
            )
            assert.is_true(
                #child.api.nvim_buf_get_lines(info, 0, -1, false) > 1
            )
            assert.equal("", child.lua_get("vim.v.errmsg"))
        end)

        it(
            "of the files opens again with an added file, which d removes",
            function()
                open_two_sessions()
                wipe("files")
                child.lua([[
_G.path = vim.fn.tempname()
vim.fn.writefile({ "x" }, _G.path)
_G.s.file_list:add(_G.path)
]])

                local function shows_file()
                    return child.lua_get([[
(vim.api.nvim_buf_get_lines(_G.s.widget.buf_nrs.files, 0, 1, false)[1] or "")
    :find(vim.fn.fnamemodify(_G.path, ":t"), 1, true) ~= nil
]])
                end
                local winid = child.lua_get([[_G.s.widget:panel_win("files")]])
                assert.is_not.equal(vim.NIL, winid)
                assert.is_true(shows_file())

                -- `:e!` empties the buffer; the new buffer's BufReadCmd
                -- renders it again.
                child.api.nvim_set_current_win(winid)
                child.cmd("edit!")
                assert.is_true(shows_file())

                child.type_keys("d")

                assert.is_true(child.lua_get("_G.s.file_list:is_empty()"))
                assert.equal("", child.lua_get("vim.v.errmsg"))
            end
        )

        it("of the input reads as empty and comes back on input_win", function()
            open_two_sessions()
            child.lua([[
_G.h.on_commands({ { name = "foo", description = "Foo" } })
]])
            wipe("input")

            assert.is_true(child.lua_get("pcall(_G.s._drain_queue, _G.s)"))
            child.lua([[_G.input_win = _G.s.widget:input_win()]])
            child.flush()

            local input = child.lua_get("_G.s.widget.buf_nrs.input")
            assert.is_not.equal(child.lua_get("_G.wiped"), input)
            assert.equal(
                input,
                child.lua_get("vim.api.nvim_win_get_buf(_G.input_win)")
            )
            assert.is_true(child.lua_get(
                [[
vim.iter(vim.api.nvim_buf_get_keymap(..., "n")):any(function(map)
    return map.desc == "Agentic: Send line"
end)
]],
                { input }
            ))
            assert.equal(
                1,
                child.lua_get(
                    [[#vim.lsp.get_clients({ bufnr = ..., name = "agentic_input" })]],
                    { input }
                )
            )
            assert.is_true(child.lua_get(
                [[
vim.iter(require("agentic.states").getSlashCommands(...)):any(function(c)
    return c.word == "foo"
end)
]],
                { input }
            ))
            assert.equal("", child.lua_get("vim.v.errmsg"))
        end)

        it("of the input leaves the chat's BufWinLeave quiet", function()
            open_two_sessions()
            wipe("input")

            child.lua([[vim.api.nvim_set_current_win(_G.s.widget:home_win())]])
            child.cmd("enew")
            child.flush()

            assert.equal("", child.lua_get("vim.v.errmsg"))
            assert.equal(1, live_sessions())
        end)
    end)

    describe(":bd on the chat", function()
        it("ends an idle session and wipes its buffers", function()
            open_session()
            mutate(false)
            local bufs = child.lua_get("vim.tbl_values(_G.s.widget.buf_nrs)")

            child.cmd("bdelete " .. child.lua_get("_G.chat"))
            child.flush()

            assert.equal(0, live_sessions())
            for _, bufnr in ipairs(bufs) do
                assert.is_false(child.api.nvim_buf_is_valid(bufnr))
            end
        end)

        it("refuses mid-turn", function()
            open_session()
            mutate(true)

            local result =
                child.lua_get([[{ pcall(vim.cmd, "bdelete " .. _G.chat) }]])

            assert.is_false(result[1])
            assert.truthy(tostring(result[2]):find("E89"))
            assert.equal(1, live_sessions())
        end)

        it("with ! ends a dirty session once, without E937", function()
            open_session()
            mutate(true)
            child.lua([[
_G.destroys = 0
local destroy = _G.s.destroy
_G.s.destroy = function(self)
    _G.destroys = _G.destroys + 1
    destroy(self)
end
]])

            child.cmd("bdelete! " .. child.lua_get("_G.chat"))
            child.flush()

            assert.equal(1, child.lua_get("_G.destroys"))
            assert.equal(0, live_sessions())
            assert.is_false(child.lua_get("vim.api.nvim_buf_is_valid(_G.chat)"))
        end)
    end)

    describe(":e!", function()
        it("re-renders the chat with live trackers and highlighting", function()
            open_session()
            child.lua([[
_G.s.chat_history.messages = {
    _G.user_msg("first prompt"),
    {
        type = "tool_call",
        tool_call_id = "tc-1",
        kind = "read",
        argument = "/tmp/file.lua",
        status = "pending",
    },
}
_G.s.chat_history.dirty = true
vim.api.nvim_set_current_win(_G.s.widget:home_win())
]])

            child.cmd("edit!")
            child.lua([[
_G.s.message_writer:write_message_chunk({
    content = { type = "text", text = "later chunk" },
})
]])

            local text = table.concat(
                child.lua_get(
                    "vim.api.nvim_buf_get_lines(_G.chat, 0, -1, false)"
                ),
                "\n"
            )
            assert.truthy(text:find("first prompt", 1, true))
            assert.truthy(text:find("later chunk", 1, true))
            assert.is_true(
                child.lua_get(
                    [[_G.s.message_writer.tool_call_blocks["tc-1"] ~= nil]]
                )
            )
            assert.is_true(
                child.lua_get(
                    "vim.treesitter.highlighter.active[_G.chat] ~= nil"
                )
            )
            assert.is_true(chat_modified())
        end)

        it("empties the input and re-attaches completion", function()
            open_session()
            child.lua([[
local input = _G.s.widget.buf_nrs.input
vim.api.nvim_buf_set_lines(input, 0, -1, false, { "draft" })
vim.api.nvim_set_current_win(_G.s.widget:input_win())
]])

            child.cmd("edit!")
            child.flush()

            assert.same(
                { "" },
                child.lua_get(
                    "vim.api.nvim_buf_get_lines(_G.s.widget.buf_nrs.input, 0, -1, false)"
                )
            )
            assert.equal(
                1,
                child.lua_get([[#vim.lsp.get_clients({
    bufnr = _G.s.widget.buf_nrs.input,
    name = "agentic_input",
})]])
            )
        end)
    end)
end)
