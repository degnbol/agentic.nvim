--- @diagnostic disable: invisible, missing-fields
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

local AgentsPanel = require("agentic.ui.agents_panel")
local Logger = require("agentic.utils.logger")
local SessionRegistry = require("agentic.session_registry")

--- @param session_id integer
--- @param state "working"|"waiting"|"idle"
--- @param title string|nil Default `agent <session_id>`
--- @return agentic.ui.AgentsPanel.Entry
local function entry(session_id, state, title)
    --- @type agentic.ui.AgentsPanel.Entry
    local e = {
        session_id = session_id,
        state = state,
        name = "agentic://c" .. session_id,
        title = title or ("agent " .. session_id),
    }
    return e
end

describe("agentic.ui.AgentsPanel", function()
    describe("lines", function()
        it("aligns state, name and title", function()
            assert.same(
                {
                    "working  agentic://c1   agent 1",
                    "waiting  agentic://c3   agent 3",
                    "idle     agentic://c12  Review",
                },
                AgentsPanel.lines({
                    entry(1, "working"),
                    entry(3, "waiting"),
                    entry(12, "idle", "Review"),
                })
            )
        end)
    end)

    describe("keys", function()
        local owner_id = 9301
        --- @type integer
        local bufnr
        --- @type agentic.ui.AgentsPanel
        local panel
        --- @type TestSpy
        local open
        --- @type TestStub
        local notify_stub
        --- Listed chats by session id.
        --- @type table<integer, integer>
        local chats

        before_each(function()
            owner_id = owner_id + 1
            bufnr = vim.api.nvim_create_buf(false, true)
            vim.b[bufnr].agentic_session_id = owner_id
            chats = {}
            for _, id in ipairs({ 1, 2, 3 }) do
                chats[id] = vim.api.nvim_create_buf(true, true)
            end
            open = spy.new(function() end)
            panel = AgentsPanel:new(function()
                return bufnr
            end, {
                buf_of = function(session_id)
                    return chats[session_id]
                end,
                open = open --[[@as fun(session_id: integer, open: agentic.OpenWin|nil)]],
            })
            SessionRegistry.by_id[owner_id] = { agents_panel = panel } --[[@as agentic.SessionManager]]
            panel:bind_keymaps(bufnr)
            panel:render({
                entry(1, "idle"),
                entry(2, "working"),
                entry(3, "idle"),
            })
            vim.cmd("tabnew")
            vim.api.nvim_win_set_buf(0, bufnr)
            notify_stub = spy.stub(Logger, "notify")
        end)

        after_each(function()
            notify_stub:revert()
            SessionRegistry.by_id[owner_id] = nil
            vim.cmd("tabonly")
            vim.api.nvim_buf_delete(bufnr, { force = true })
            for _, chat in pairs(chats) do
                vim.api.nvim_buf_delete(chat, { force = true })
            end
        end)

        --- The session ids whose chat is no longer listed, sorted.
        --- @return integer[]
        local function deleted()
            local ids = vim.tbl_filter(function(id)
                return not vim.bo[chats[id]].buflisted
            end, vim.tbl_keys(chats))
            table.sort(ids)
            return ids
        end

        it("deletes the row under the cursor with dd", function()
            vim.cmd("normal dd")
            assert.same({ 1 }, deleted())
            assert.is_false(vim.api.nvim_buf_is_loaded(chats[1]))
        end)

        it("deletes the rows of a motion", function()
            vim.api.nvim_win_set_cursor(0, { 2, 0 })
            vim.cmd("normal dj")
            assert.same({ 2, 3 }, deleted())
        end)

        it("deletes a visual selection", function()
            vim.cmd("normal Vjjd")
            assert.same({ 1, 2, 3 }, deleted())
        end)

        it("notifies a chat that refuses the delete", function()
            vim.bo[chats[1]].buftype = "acwrite"
            vim.bo[chats[1]].modified = true

            vim.cmd("normal dd")

            assert.same({}, deleted())
            assert.equal(1, notify_stub.call_count)
            assert.equal(vim.log.levels.ERROR, notify_stub.calls[1][2])
        end)

        it(
            "opens the row's chat with gf and <CR>, split with <C-w>f, in a tab with <C-w>gf",
            function()
                local BufHelpers = require("agentic.utils.buf_helpers")
                vim.api.nvim_win_set_cursor(0, { 3, 0 })
                vim.cmd("normal gf")
                vim.cmd('execute "normal \\<CR>"')
                vim.cmd('execute "normal \\<C-w>f"')
                vim.cmd('execute "normal \\<C-w>gf"')
                assert.equal(4, open.call_count)
                assert.same({ 3, nil, n = 2 }, open.calls[1])
                assert.same({ 3, nil, n = 2 }, open.calls[2])
                assert.same({ 3, BufHelpers.open_split, n = 2 }, open.calls[3])
                assert.same({ 3, BufHelpers.open_tab, n = 2 }, open.calls[4])
            end
        )

        it("does nothing in a buffer of no session", function()
            SessionRegistry.by_id[owner_id] = nil
            vim.cmd("normal dd")
            assert.same({}, deleted())
        end)
    end)

    describe("render", function()
        it("writes the rows and writes nothing without a buffer", function()
            local bufnr = vim.api.nvim_create_buf(false, true)
            --- @type integer|nil
            local target = bufnr
            local panel = AgentsPanel:new(function()
                return target
            end, {
                buf_of = function() end,
                open = function() end,
            })

            panel:render({ entry(1, "working") })
            assert.same(
                AgentsPanel.lines({ entry(1, "working") }),
                vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
            )

            panel:render({})
            assert.same({ "" }, vim.api.nvim_buf_get_lines(bufnr, 0, -1, false))

            target = nil
            panel:render({ entry(1, "working") })
            assert.same({ "" }, vim.api.nvim_buf_get_lines(bufnr, 0, -1, false))
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end)
    end)
end)
