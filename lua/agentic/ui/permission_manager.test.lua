--- @diagnostic disable: invisible, missing-fields
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")
local BufHelpers = require("agentic.utils.buf_helpers")
local MiniTest = require("mini.test")
local PermissionHighlight = require("agentic.ui.permission_highlight")

local REQUEST_CWD = vim.fn.tempname()

describe("agentic.ui.PermissionManager", function()
    --- @type agentic.ui.MessageWriter
    local MessageWriter
    --- @type agentic.ui.PermissionManager
    local PermissionManager
    --- @type integer
    local bufnr
    --- @type integer
    local winid
    --- @type agentic.ui.MessageWriter
    local writer
    --- @type agentic.ui.PermissionManager
    local pm
    --- @type TestStub
    local schedule_stub
    --- @type TestStub
    local open_stub

    before_each(function()
        schedule_stub = spy.stub(vim, "schedule")

        MessageWriter = require("agentic.ui.message_writer")
        PermissionManager = require("agentic.ui.permission_manager")

        bufnr = vim.api.nvim_create_buf(false, true)
        vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, {})

        winid = vim.api.nvim_open_win(bufnr, true, {
            relative = "editor",
            width = 80,
            height = 40,
            row = 0,
            col = 0,
        })

        writer = MessageWriter:new(bufnr)
        pm = PermissionManager:new(writer, nil)

        open_stub = spy.stub(pm.permission_float, "open")
        open_stub:invokes(function(_, options)
            local mapping = {}
            for i, opt in ipairs(options) do
                mapping["<localLeader>" .. i] = opt.optionId
            end
            return mapping
        end)
    end)

    after_each(function()
        schedule_stub:revert()
        if open_stub then
            open_stub:revert()
        end

        if winid and vim.api.nvim_win_is_valid(winid) then
            vim.api.nvim_win_close(winid, true)
        end
        if bufnr and vim.api.nvim_buf_is_valid(bufnr) then
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end
    end)

    describe("add_request return value", function()
        --- @param kind agentic.ToolKind
        --- @return agentic.RequestPermission
        local function make_request(kind)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                causes = {},
                toolCall = { toolCallId = "tc-ret-" .. kind, kind = kind },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                    {
                        optionId = "reject-once",
                        name = "Reject",
                        kind = "reject_once",
                    },
                },
            }
        end

        it("returns true when a prompt is queued", function()
            local prompted = pm:add_request(
                make_request("edit"),
                function() end --[[@as function]]
            )
            assert.is_true(prompted)
            pm:_complete_request("reject-once")
        end)

        it("returns false for an invalid request", function()
            local prompted = pm:add_request(
                { options = {} } --[[@as agentic.RequestPermission]],
                function() end --[[@as function]]
            )
            assert.is_false(prompted)
        end)
    end)

    describe("tool call holds", function()
        it("moves the revealing hold to the request's new writer", function()
            local new_buf = vim.api.nvim_create_buf(false, true)
            local new_writer = MessageWriter:new(new_buf)
            local set_anchor = spy.stub(pm.permission_float, "set_anchor")
            local new_hold = spy.stub(new_writer, "hold_tool_call")
            local release = spy.on(writer, "release_hold")
            require("mini.test").finally(function()
                set_anchor:revert()
                new_hold:revert()
                release:revert()
                vim.api.nvim_buf_delete(new_buf, { force = true })
            end)

            pm:add_request({
                sessionId = "test-session",
                toolCall = { toolCallId = "tc-moved", kind = "edit" },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                },
            }, function() end)
            pm.owner.writer_for = function()
                return new_writer
            end
            pm:_sync_anchor()

            assert.equal(1, release.call_count)
            assert.same(
                { "tc-moved", true },
                { new_hold.calls[1][2], new_hold.calls[1][3] }
            )
            pm:_complete_request("allow-once")
        end)
    end)

    describe("cancel_requests", function()
        --- @param tool_call_id string
        --- @return TestSpy callback
        local function request_edit(tool_call_id)
            local cb = spy.new(function() end)
            pm:add_request({
                sessionId = "test-session",
                toolCall = { toolCallId = tool_call_id, kind = "edit" },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                },
            }, cb --[[@as function]])
            return cb
        end

        it("resolves the open and queued requests with nil", function()
            local open = request_edit("tc-1")
            local queued = request_edit("tc-2")
            pm:cancel_requests()
            assert.is_true(open:called_with(nil))
            assert.is_true(queued:called_with(nil))
            assert.is_nil(pm.current_request)
            assert.same({}, pm.queue)
        end)
    end)

    describe("option keys", function()
        --- @type TestStub
        local host_stub

        --- @return boolean
        local function key_mapped()
            return vim.fn.maparg("<localLeader>1", "n", false, true).buffer == 1
        end

        before_each(function()
            host_stub = spy.stub(pm.permission_float, "get_host")
            host_stub:returns("anchor")
            pm:add_request({
                sessionId = "test-session",
                toolCall = { toolCallId = "tc-keys", kind = "edit" },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                },
            }, function() end)
        end)

        after_each(function()
            pm:cancel_requests()
            host_stub:revert()
        end)

        it("bind while the float shows, on its buffer too", function()
            local float_buf = vim.api.nvim_create_buf(false, true)
            local bufnr_stub = spy.stub(pm.permission_float, "get_bufnr")
            bufnr_stub:returns(float_buf)
            pm:refresh_float()
            bufnr_stub:revert()

            assert.is_true(key_mapped())
            assert.is_true(vim.api.nvim_buf_call(float_buf, key_mapped))
            vim.api.nvim_buf_delete(float_buf, { force = true })
        end)

        it("follow the float across tab switches", function()
            schedule_stub:invokes(function(fn)
                fn()
            end)
            host_stub:returns(nil)
            vim.api.nvim_exec_autocmds("TabEnter", {})
            assert.is_false(key_mapped())

            host_stub:returns("anchor")
            vim.api.nvim_exec_autocmds("TabEnter", {})
            assert.is_true(key_mapped())
        end)

        it("unbind and stop following on resolve", function()
            pm:_complete_request("allow-once")
            assert.is_false(key_mapped())
            assert.is_nil(pm._layout_autocmd)
        end)

        describe("shadowing a buffer map of the same lhs", function()
            --- @type TestSpy
            local own_map

            --- @param n_refreshes integer
            local function prompt_and_resolve(n_refreshes)
                local cb = spy.new(function() end)
                pm:add_request({
                    sessionId = "test-session",
                    toolCall = { toolCallId = "tc-shadow", kind = "edit" },
                    options = {
                        {
                            optionId = "allow-once",
                            name = "Allow",
                            kind = "allow_once",
                        },
                    },
                }, cb --[[@as function]])
                for _ = 1, n_refreshes do
                    pm:refresh_float()
                end
                vim.fn.maparg("<localLeader>1", "n", false, true).callback()
                assert.is_true(cb:called_with("allow-once"))
            end

            before_each(function()
                pm:cancel_requests()
                own_map = spy.new(function() end)
                BufHelpers.keymap_set(bufnr, "n", "<localLeader>1", function()
                    own_map()
                end, { desc = "own" })
            end)

            it("puts the map back after the prompt", function()
                prompt_and_resolve(0)
                local map = vim.fn.maparg("<localLeader>1", "n", false, true)
                assert.equal("own", map.desc)
                map.callback()
                assert.spy(own_map).was.called(1)
            end)

            it("puts the map back across refreshes", function()
                prompt_and_resolve(2)
                assert.equal(
                    "own",
                    vim.fn.maparg("<localLeader>1", "n", false, true).desc
                )
            end)

            it("puts the map back under an open key of the same lhs", function()
                local Config = require("agentic.config")
                local saved = Config.keymaps.permission_open
                Config.keymaps.permission_open = "<localLeader>1"
                host_stub:returns("chat")
                pm.owner.show_chat = function() end

                pm:add_request({
                    sessionId = "test-session",
                    toolCall = { toolCallId = "tc-open", kind = "edit" },
                    options = {
                        {
                            optionId = "allow-once",
                            name = "Allow",
                            kind = "allow_once",
                        },
                    },
                }, function() end)
                assert.equal(
                    "Open the buffer asking permission: edit",
                    vim.fn.maparg("<localLeader>1", "n", false, true).desc
                )
                pm:_complete_request("allow-once")

                pm.owner.show_chat = nil
                Config.keymaps.permission_open = saved
                assert.equal(
                    "own",
                    vim.fn.maparg("<localLeader>1", "n", false, true).desc
                )
            end)
        end)
    end)

    describe("owners", function()
        --- @type integer
        local child_buf
        --- @type agentic.ui.MessageWriter
        local child_writer
        --- @type agentic.ui.PermissionManager.Owner
        local child

        before_each(function()
            child_buf = vim.api.nvim_create_buf(false, true)
            child_writer = MessageWriter:new(child_buf)
            child = {
                buf_nrs = { agent = child_buf },
                writer_for = function()
                    return child_writer
                end,
                title_for = function()
                    return "agent child"
                end,
            }
        end)

        after_each(function()
            vim.api.nvim_buf_delete(child_buf, { force = true })
        end)

        --- A request that prompts.
        --- @param id string
        --- @return agentic.RequestPermission
        local function request(id)
            return {
                sessionId = "s",
                cwd = REQUEST_CWD,
                causes = {},
                toolCall = { toolCallId = id, kind = "fetch" },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                    {
                        optionId = "reject-once",
                        name = "Reject",
                        kind = "reject_once",
                    },
                },
            }
        end

        it("shows a request on its owner's writer with its title", function()
            pm:add_request(request("tc-child"), function() end, child)

            assert.equal(child_writer, pm.current_request.writer)
            assert.equal(child_buf, open_stub.calls[1][3])
            assert.equal("agent child", open_stub.calls[1][4])
        end)

        it("cancels only the requests of the owner given", function()
            local root_cb = spy.new(function() end)
            local child_cb = spy.new(function() end)
            pm:add_request(request("tc-root"), root_cb --[[@as function]])
            pm:add_request(
                request("tc-child"),
                child_cb --[[@as function]],
                child
            )

            pm:cancel_requests(pm.owner)

            assert.is_true(root_cb:called_with(nil))
            assert.spy(child_cb).was.called(0)
            assert.equal("tc-child", pm.current_request.toolCallId)
        end)

        it("rejects all of the current request's owner only", function()
            local first = spy.new(function() end)
            local queued_root = spy.new(function() end)
            local queued_child = spy.new(function() end)
            pm:add_request(request("tc-1"), first --[[@as function]])
            pm:add_request(
                request("tc-2"),
                queued_child --[[@as function]],
                child
            )
            pm:add_request(request("tc-3"), queued_root --[[@as function]])

            pm:reject_and_cancel_remaining()

            assert.is_true(first:called_with("reject-once"))
            assert.is_true(queued_root:called_with(nil))
            assert.spy(queued_child).was.called(0)
            assert.equal("tc-2", pm.current_request.toolCallId)
        end)
    end)

    describe("unapproved highlight", function()
        it("highlights the ranges of the request's causes", function()
            local Config = require("agentic.config")
            local saved = Config.permissions.highlight_unapproved
            Config.permissions.highlight_unapproved = true
            local apply = spy.stub(PermissionHighlight, "apply")
            MiniTest.finally(function()
                Config.permissions.highlight_unapproved = saved
                apply:revert()
            end)
            writer.tool_call_blocks["tc-hl"] = {
                tool_call_id = "tc-hl",
                kind = "execute",
                argument = "ls; frob",
            }

            pm:add_request({
                sessionId = "s",
                cwd = REQUEST_CWD,
                causes = {
                    { code = "unknown-command", range = { 4, 8 } },
                    { code = "structure" },
                },
                toolCall = {
                    toolCallId = "tc-hl",
                    kind = "execute",
                    rawInput = { command = "ls; frob" },
                },
                options = {
                    {
                        optionId = "allow_once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                },
            }, function() end)

            assert.equal("ls; frob", apply.calls[1][4])
            assert.same({ { 4, 8 } }, apply.calls[1][5])
            pm:_complete_request("allow_once")
        end)

        it("highlights the block of a call that runs no command", function()
            local Config = require("agentic.config")
            local saved = Config.permissions.highlight_unapproved
            Config.permissions.highlight_unapproved = true
            local apply = spy.stub(PermissionHighlight, "apply")
            MiniTest.finally(function()
                Config.permissions.highlight_unapproved = saved
                apply:revert()
            end)
            writer.tool_call_blocks["tc-edit"] = {
                tool_call_id = "tc-edit",
                kind = "edit",
                argument = "/tmp/a.txt",
            }

            pm:add_request({
                sessionId = "s",
                cwd = REQUEST_CWD,
                causes = { { code = "no-grant" } },
                toolCall = {
                    toolCallId = "tc-edit",
                    kind = "edit",
                    rawInput = { path = "/tmp/a.txt" },
                },
                options = {
                    {
                        optionId = "allow_once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                },
            }, function() end)

            assert.equal(1, #apply.calls)
            assert.is_nil(apply.calls[1][4])
            assert.same({}, apply.calls[1][5])
            pm:_complete_request("allow_once")
        end)
    end)
end)
