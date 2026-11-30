--- @diagnostic disable: invisible, missing-fields
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")
local BufHelpers = require("agentic.utils.buf_helpers")
local MiniTest = require("mini.test")
local PermissionHighlight = require("agentic.ui.permission_highlight")

--- The `cwd` of the permission requests built here: a directory that does
--- not exist, so no script is read from it.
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
        local config_dir = vim.fn.tempname()
        pm = PermissionManager:new(writer, nil, function()
            return config_dir
        end)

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

    describe("auto-approve read-only tools", function()
        --- @type agentic.UserConfig
        local Config

        before_each(function()
            Config = require("agentic.config")
        end)

        --- @param kind agentic.ToolKind
        --- @return agentic.RequestPermission
        local function make_request_with_kind(kind)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = "tc-readonly-" .. kind,
                    kind = kind,
                },
                options = {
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
                },
            }
        end

        it("auto-approves read kind", function()
            local cb = spy.new(function() end)
            pm:add_request(
                make_request_with_kind("read"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(1)
            assert.is_true(cb:called_with("allow-once"))
            assert.is_nil(pm.current_request)
        end)

        it("auto-approves search kind", function()
            local cb = spy.new(function() end)
            pm:add_request(
                make_request_with_kind("search"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(1)
            assert.is_true(cb:called_with("allow-once"))
        end)

        it("does not auto-approve edit kind", function()
            local cb = spy.new(function() end)
            pm:add_request(
                make_request_with_kind("edit"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it("does not auto-approve execute kind", function()
            local cb = spy.new(function() end)
            pm:add_request(
                make_request_with_kind("execute"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(0)
            pm:_complete_request("reject-once")
        end)

        it("prompts for a kind not in auto_approve_kinds", function()
            local original = Config.permissions.auto_approve_kinds
            Config.permissions.auto_approve_kinds = { "skill" }

            local cb = spy.new(function() end)
            pm:add_request(
                make_request_with_kind("read"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(0)
            pm:_complete_request("reject-once")

            Config.permissions.auto_approve_kinds = original
        end)
    end)

    describe("add_request return value", function()
        --- @param kind agentic.ToolKind
        --- @return agentic.RequestPermission
        local function make_request(kind)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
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

        it("returns false when auto-approved", function()
            local prompted = pm:add_request(
                make_request("read"),
                function() end --[[@as function]]
            )
            assert.is_false(prompted)
        end)

        it("returns true when an interactive prompt is queued", function()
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

    describe("auto mode verdict", function()
        --- @type agentic.UserConfig
        local Config
        --- @type boolean
        local original_auto_mode

        before_each(function()
            Config = require("agentic.config")
            original_auto_mode = Config.permissions.auto_mode
            Config.permissions.auto_mode = true
        end)

        after_each(function()
            Config.permissions.auto_mode = original_auto_mode
        end)

        --- @param tool_call agentic.ToolCall
        --- @param outcome string|nil Nil for a request without a verdict
        --- @return agentic.RequestPermission
        local function make_request(tool_call, outcome)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = tool_call,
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
                safeguard = outcome and { outcome = outcome } or nil,
            }
        end

        local edit = { toolCallId = "tc-auto-edit", kind = "edit" }

        it("approves an undecided call the classifier does not flag", function()
            local cb = spy.new(function() end)
            local prompted = pm:add_request(
                make_request(edit, "not_flagged"),
                cb --[[@as function]]
            )
            assert.is_false(prompted)
            assert.is_true(cb:called_with("allow-once"))
            assert.same(
                { { code = "auto-mode-allow" } },
                pm:take_causes("tc-auto-edit")
            )
        end)

        it("approves an undecided command", function()
            local cb = spy.new(function() end)
            pm:add_request(
                make_request({
                    toolCallId = "tc-auto-cmd",
                    kind = "execute",
                    rawInput = { command = "frobnicate x" },
                }, "not_flagged"),
                cb --[[@as function]]
            )
            assert.is_true(cb:called_with("allow-once"))
        end)

        it("prompts for an ask rule inside -c code", function()
            local prompted = pm:add_request(
                make_request({
                    toolCallId = "tc-auto-inner",
                    kind = "execute",
                    rawInput = { command = [[sh -c "yq -i . f.yaml"]] },
                }, "not_flagged"),
                function() end --[[@as function]]
            )
            assert.is_true(prompted)
            pm:_complete_request("reject-once")
        end)

        it("keeps a cached reject", function()
            local tool_call = {
                toolCallId = "tc-auto-cached",
                kind = "execute",
                rawInput = { command = "frobnicate y" },
            }
            pm._always_cache[pm:_build_cache_key(tool_call)] = "reject"
            local cb = spy.new(function() end)
            pm:add_request(
                make_request(tool_call, "not_flagged"),
                cb --[[@as function]]
            )
            assert.is_true(cb:called_with("reject-once"))
        end)

        it("prompts for a flagged call", function()
            local prompted = pm:add_request(
                make_request(edit, "flagged"),
                function() end --[[@as function]]
            )
            assert.is_true(prompted)
            pm:_complete_request("reject-once")
        end)

        it("prompts without a verdict", function()
            local prompted = pm:add_request(
                make_request(edit, nil),
                function() end --[[@as function]]
            )
            assert.is_true(prompted)
            pm:_complete_request("reject-once")
        end)

        it("prompts with auto_mode off", function()
            Config.permissions.auto_mode = false
            local prompted = pm:add_request(
                make_request(edit, "not_flagged"),
                function() end --[[@as function]]
            )
            assert.is_true(prompted)
            pm:_complete_request("reject-once")
        end)

        it("prompts for a call an ask rule matches", function()
            local prompted = pm:add_request(
                make_request({
                    toolCallId = "tc-auto-ask",
                    kind = "execute",
                    rawInput = { command = "yq -i . f.yaml" },
                }, "not_flagged"),
                function() end --[[@as function]]
            )
            assert.is_true(prompted)
            pm:_complete_request("reject-once")
        end)

        it("does not override a rule's decision", function()
            local cb = spy.new(function() end)
            pm:add_request(
                make_request({
                    toolCallId = "tc-auto-deny",
                    kind = "execute",
                    rawInput = { command = "rm -rf /" },
                }, "not_flagged"),
                cb --[[@as function]]
            )
            assert.is_true(cb:called_with("reject-once"))
        end)
    end)

    describe("tool call holds", function()
        it("reveals the request's own block, not the proxy's", function()
            local anchor_buf = vim.api.nvim_create_buf(false, true)
            local anchor_writer = MessageWriter:new(anchor_buf)
            pm.owner.writer_for = function()
                return anchor_writer
            end
            pm.proxy_tool_call = function()
                return "tc-task"
            end
            local host_stub = spy.stub(pm.permission_float, "get_host")
            host_stub:returns("chat")
            local own_hold = spy.stub(anchor_writer, "hold_tool_call")
            local proxy_hold = spy.stub(writer, "hold_tool_call")
            local release = spy.on(writer, "release_hold")
            require("mini.test").finally(function()
                own_hold:revert()
                proxy_hold:revert()
                release:revert()
                host_stub:revert()
                vim.api.nvim_buf_delete(anchor_buf, { force = true })
            end)

            pm:add_request({
                sessionId = "test-session",
                toolCall = { toolCallId = "tc-sub-edit", kind = "edit" },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow",
                        kind = "allow_once",
                    },
                },
            }, function() end)

            assert.same({ "tc-sub-edit", true }, {
                own_hold.calls[1][2],
                own_hold.calls[1][3],
            })
            assert.same(
                { "tc-task", false },
                { proxy_hold.calls[1][2], proxy_hold.calls[1][3] }
            )

            -- On the tab's first window, the chat holds nothing.
            host_stub:returns("tab")
            pm:refresh_float()
            assert.equal(1, release.call_count)
            pm:_complete_request("allow-once")
        end)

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

        before_each(function()
            pm._always_cache["k"] = "allow"
            pm._execute_leaf_allow["frobnicate a"] = true
            pm:record_pending_edit("tc-a", "/tmp/a.lua", 1, { "x" })
            pm:finalize_edit_range("tc-a")
            pm:record_pending_edit("tc-b", "/tmp/a.lua", 5, { "y" })
        end)

        it("resolves the open and queued requests with nil", function()
            local open = request_edit("tc-1")
            local queued = request_edit("tc-2")
            pm:cancel_requests()
            assert.is_true(open:called_with(nil))
            assert.is_true(queued:called_with(nil))
            assert.is_nil(pm.current_request)
            assert.same({}, pm.queue)
        end)

        it("keeps the session's permission memory", function()
            pm:cancel_requests()
            assert.equal("allow", pm._always_cache["k"])
            assert.is_true(pm._execute_leaf_allow["frobnicate a"])
            assert.is_not_nil(pm._edit_records["tc-a"])
            assert.is_not_nil(pm._pending_edits["tc-b"])
        end)

        it("clear() also forgets it", function()
            pm:clear()
            assert.same({}, pm._always_cache)
            assert.same({}, pm._execute_leaf_allow)
            assert.same({}, pm._edit_records)
            assert.same({}, pm._pending_edits)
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
            pm:clear()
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
                pm:clear()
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
                local saved = vim.deepcopy(Config.keymaps.permission_open)
                Config.keymaps.permission_open.edit = "<localLeader>1"
                host_stub:returns("chat")
                pm.owner.open_anchor = function() end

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

                pm.owner.open_anchor = nil
                Config.keymaps.permission_open = saved
                assert.equal(
                    "own",
                    vim.fn.maparg("<localLeader>1", "n", false, true).desc
                )
            end)
        end)
    end)

    describe("auto-approve skills", function()
        --- @type agentic.UserConfig
        local Config

        before_each(function()
            Config = require("agentic.config")
        end)

        --- The wire shape: the provider kinds a skill load "other", and the
        --- skill kind only exists on the tracker the adapter minted from the
        --- tool name.
        --- @return agentic.RequestPermission
        local function make_skill_request()
            writer.tool_call_blocks["tc-skill"] = {
                tool_call_id = "tc-skill",
                kind = "Skill",
                argument = "foo",
            }
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = "tc-skill",
                    kind = "other",
                    rawInput = { skill = "foo" },
                },
                options = {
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
                },
            }
        end

        it("auto-approves a skill load", function()
            local cb = spy.new(function() end)
            pm:add_request(make_skill_request(), cb --[[@as function]])
            assert.spy(cb).was.called(1)
            assert.is_true(cb:called_with("allow-once"))
            assert.is_nil(pm.current_request)
        end)

        it("auto-approves any listed kind held only by the tracker", function()
            local original = Config.permissions.auto_approve_kinds
            Config.permissions.auto_approve_kinds = { "fetch" }
            local request = make_skill_request()
            writer.tool_call_blocks["tc-skill"].kind = "fetch"

            local cb = spy.new(function() end)
            pm:add_request(request, cb --[[@as function]])
            Config.permissions.auto_approve_kinds = original
            assert.is_true(cb:called_with("allow-once"))
            assert.same(
                { { code = "kind", subject = "fetch" } },
                pm:take_causes("tc-skill")
            )
        end)

        it("prompts when skill is not in auto_approve_kinds", function()
            local original = Config.permissions.auto_approve_kinds
            Config.permissions.auto_approve_kinds = { "read", "search" }

            local cb = spy.new(function() end)
            pm:add_request(make_skill_request(), cb --[[@as function]])
            assert.spy(cb).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")

            Config.permissions.auto_approve_kinds = original
        end)
    end)

    describe("allow_always client-side cache", function()
        --- @param kind agentic.ToolKind
        --- @param file_path string|nil
        --- @return agentic.RequestPermission
        local function make_edit_request(kind, file_path)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = "tc-cache-"
                        .. kind
                        .. "-"
                        .. (file_path or ""),
                    kind = kind,
                    rawInput = file_path and { file_path = file_path } or nil,
                },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow once",
                        kind = "allow_once",
                    },
                    {
                        optionId = "allow-always",
                        name = "Allow always",
                        kind = "allow_always",
                    },
                    {
                        optionId = "reject-once",
                        name = "Reject once",
                        kind = "reject_once",
                    },
                    {
                        optionId = "reject-always",
                        name = "Reject always",
                        kind = "reject_always",
                    },
                },
            }
        end

        it("auto-approves after allow_always for same file", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/foo.lua"),
                cb1 --[[@as function]]
            )
            -- User presses allow_always
            pm:_complete_request("allow-always")
            assert.spy(cb1).was.called(1)

            -- Next edit to same file should be auto-approved
            local cb2 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/foo.lua"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(1)
            assert.is_true(cb2:called_with("allow-once"))
            assert.is_nil(pm.current_request)
        end)

        it("does not auto-approve different file after allow_always", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/foo.lua"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            -- Different file should still prompt
            local cb2 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/bar.lua"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it("auto-rejects after reject_always", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/foo.lua"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("reject-always")

            local cb2 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/foo.lua"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(1)
            assert.is_true(cb2:called_with("reject-once"))
        end)

        it("keys an edit on rawInput.path", function()
            assert.equal(
                "edit:a.txt",
                pm:_build_cache_key({
                    toolCallId = "tc-path",
                    kind = "edit",
                    rawInput = { path = "a.txt" },
                })
            )
        end)

        it("keys a subagent call on its whole input", function()
            --- @param prompt string
            --- @return string|nil
            local function key(prompt)
                return pm:_build_cache_key({
                    toolCallId = "tc-think",
                    kind = "think",
                    rawInput = { agent = "general", prompt = prompt },
                })
            end
            assert.are_not.equal(key("a"), key("b"))
        end)

        describe("a command filled in from the tracker", function()
            --- A permission request for tool call `id` on wire kind `kind`.
            --- @param id string
            --- @param kind agentic.ToolKind
            --- @param raw_input agentic.RawInput|nil
            --- @return agentic.RequestPermission
            local function make_request(id, kind, raw_input)
                local request = make_edit_request(kind)
                request.toolCall.toolCallId = id
                request.toolCall.rawInput = raw_input
                return request
            end

            before_each(function()
                writer.tool_call_blocks["tc-filled"] = {
                    tool_call_id = "tc-filled",
                    kind = "execute",
                    argument = "frobnicate --now",
                }
            end)

            for _, case in ipairs({
                { kind = "execute", raw_input = nil },
                { kind = "other", raw_input = { metadata = {} } },
            }) do
                it("remembers a reject on wire kind " .. case.kind, function()
                    local request =
                        make_request("tc-filled", case.kind, case.raw_input)
                    pm:add_request(request, function() end)
                    pm:_complete_request("reject-always")

                    local cb = spy.new(function() end)
                    pm:add_request(request, cb --[[@as function]])
                    assert.is_true(cb:called_with("reject-once"))
                end)
            end

            it("keeps the reject from other calls of the wire kind", function()
                pm:add_request(
                    make_request("tc-filled", "other", { metadata = {} }),
                    function() end
                )
                pm:_complete_request("reject-always")

                local cb = spy.new(function() end)
                pm:add_request(
                    make_request("tc-bare", "other", { metadata = {} }),
                    cb --[[@as function]]
                )
                assert.spy(cb).was.called(0)
                assert.is_not_nil(pm.current_request)
                pm:_complete_request("reject-once")
            end)
        end)

        it("clear() resets the cache", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/foo.lua"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            pm:clear()

            -- Should prompt again after clear
            local cb2 = spy.new(function() end)
            pm:add_request(
                make_edit_request("edit", "/tmp/foo.lua"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        --- @param command string|nil
        --- @param tool_call_id string
        --- @return agentic.RequestPermission
        local function make_execute_request(command, tool_call_id)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = tool_call_id,
                    kind = "execute",
                    rawInput = command and { command = command } --[[@as agentic.RawInput]] or nil,
                },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow once",
                        kind = "allow_once",
                    },
                    {
                        optionId = "allow-always",
                        name = "Allow always",
                        kind = "allow_always",
                    },
                    {
                        optionId = "reject-once",
                        name = "Reject once",
                        kind = "reject_once",
                    },
                    {
                        optionId = "reject-always",
                        name = "Reject always",
                        kind = "reject_always",
                    },
                },
            }
        end

        it("execute caches per exact command", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_execute_request("ls -la /tmp", "tc-exec-1"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            local cb2 = spy.new(function() end)
            pm:add_request(
                make_execute_request("ls -la /tmp", "tc-exec-2"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(1)
            assert.is_true(cb2:called_with("allow-once"))
        end)

        it("execute does not cross-approve different commands", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_execute_request("ls -la /tmp", "tc-exec-3"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            -- A different command — git commit — must still prompt even
            -- though both share kind="execute".
            local cb2 = spy.new(function() end)
            pm:add_request(
                make_execute_request("git commit -m foo", "tc-exec-4"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it("execute reject_always scopes to the rejected command", function()
            -- Uses an ask-tier command (git commit) so the first request
            -- prompts; a deny command (e.g. rm -rf) would auto-reject before
            -- the cache and never give the user a reject-always choice.
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_execute_request("git commit -m junk", "tc-exec-5"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("reject-always")

            local cb2 = spy.new(function() end)
            pm:add_request(
                make_execute_request("git commit -m junk", "tc-exec-6"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(1)
            assert.is_true(cb2:called_with("reject-once"))

            -- A different git invocation is not cached, so it prompts.
            local cb3 = spy.new(function() end)
            pm:add_request(
                make_execute_request("git commit -m other", "tc-exec-7"),
                cb3 --[[@as function]]
            )
            assert.spy(cb3).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it("execute without a command is not cached", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_execute_request(nil, "tc-exec-8"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            -- Without a command we can't form a meaningful key, so the
            -- next execute request must prompt rather than auto-approve.
            local cb2 = spy.new(function() end)
            pm:add_request(
                make_execute_request(nil, "tc-exec-9"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it(
            "allow_always remembers a clean leaf without a whole-command entry",
            function()
                local cb1 = spy.new(function() end)
                pm:add_request(
                    make_execute_request("frobnicate a", "tc-leaf-1"),
                    cb1 --[[@as function]]
                )
                assert.is_not_nil(pm.current_request) -- unknown command prompts
                pm:_complete_request("allow-always")

                -- A single clean leaf is fully rememberable, so no whole-command
                -- fallback is stored — only the leaf is remembered.
                assert.is_true(pm._execute_leaf_allow["frobnicate a"])
                assert.same({}, pm._always_cache)

                -- The same leaf, reached through a different surrounding block,
                -- auto-approves without re-prompting.
                local cb2 = spy.new(function() end)
                pm:add_request(
                    make_execute_request("frobnicate a", "tc-leaf-2"),
                    cb2 --[[@as function]]
                )
                assert.spy(cb2).was.called(1)
                assert.is_true(cb2:called_with("allow-once"))
            end
        )

        it("a later block prompts only about its still-unknown leaf", function()
            pm:add_request(
                make_execute_request("frobnicate a", "tc-leaf-3"),
                (spy.new(function() end)) --[[@as function]]
            )
            pm:_complete_request("allow-always")

            -- frobnicate a is now remembered; a block adding a new unknown leaf
            -- still prompts (it is not fully approvable).
            local cb = spy.new(function() end)
            pm:add_request(
                make_execute_request("frobnicate a; otherthing b", "tc-leaf-4"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it(
            "allow_always on an ask-gated block keeps the whole-command fallback",
            function()
                local cb1 = spy.new(function() end)
                pm:add_request(
                    make_execute_request("git commit -m foo", "tc-leaf-5"),
                    cb1 --[[@as function]]
                )
                assert.is_not_nil(pm.current_request) -- ask-tier prompts
                pm:_complete_request("allow-always")

                -- The ask-gated leaf is not rememberable, so the whole-command
                -- cache must hold for the identical block.
                assert.same({}, pm._execute_leaf_allow)
                local cb2 = spy.new(function() end)
                pm:add_request(
                    make_execute_request("git commit -m foo", "tc-leaf-6"),
                    cb2 --[[@as function]]
                )
                assert.spy(cb2).was.called(1)
                assert.is_true(cb2:called_with("allow-once"))
            end
        )

        it("allow_always remembers a leaf the tier withholds", function()
            local Config = require("agentic.config")
            local tier = Config.permissions.auto_approve_tier
            MiniTest.finally(function()
                Config.permissions.auto_approve_tier = tier
            end)
            Config.permissions.auto_approve_tier = "read_only"
            pm:add_request(
                make_execute_request("mktemp", "tc-tier-1"),
                function() end
            )
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("allow-always")

            assert.is_true(pm._execute_leaf_allow["mktemp"])
            assert.same({}, pm._always_cache)
            assert.same(
                { allow = true, causes = { { code = "session-allow" } } },
                pm:decide("execute", {
                    toolCallId = "tc-tier-2",
                    rawInput = { command = "mktemp" },
                })
            )
        end)

        it(
            "allow_always keeps the whole command when no part is blamed",
            function()
                local PermissionRules =
                    require("agentic.utils.permission_rules")
                local tally = spy.stub(PermissionRules, "tally_unapproved")
                MiniTest.finally(function()
                    tally:revert()
                end)
                tally:invokes(function()
                    return {}, {}, true
                end)
                pm:add_request(
                    make_execute_request("frobnicate a", "tc-blameless"),
                    function() end
                )
                pm:_complete_request("allow-always")
                assert.same(
                    { ["execute:frobnicate a"] = "allow" },
                    pm._always_cache
                )
            end
        )

        it("clear() resets remembered leaves", function()
            pm:add_request(
                make_execute_request("frobnicate a", "tc-leaf-7"),
                (spy.new(function() end)) --[[@as function]]
            )
            pm:_complete_request("allow-always")
            pm:clear()

            local cb = spy.new(function() end)
            pm:add_request(
                make_execute_request("frobnicate a", "tc-leaf-8"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        --- @param kind string
        --- @param raw_input table|nil
        --- @param tool_call_id string
        --- @return agentic.RequestPermission
        local function make_kind_request(kind, raw_input, tool_call_id)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = tool_call_id,
                    kind = kind --[[@as agentic.ToolKind]],
                    rawInput = raw_input --[[@as agentic.RawInput]],
                },
                options = {
                    {
                        optionId = "allow-once",
                        name = "Allow once",
                        kind = "allow_once",
                    },
                    {
                        optionId = "allow-always",
                        name = "Allow always",
                        kind = "allow_always",
                    },
                    {
                        optionId = "reject-once",
                        name = "Reject once",
                        kind = "reject_once",
                    },
                    {
                        optionId = "reject-always",
                        name = "Reject always",
                        kind = "reject_always",
                    },
                },
            }
        end

        it("fetch caches per url, not per kind", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_kind_request(
                    "fetch",
                    { url = "https://example.com/a" },
                    "tc-fetch-1"
                ),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            local cb_same = spy.new(function() end)
            pm:add_request(
                make_kind_request(
                    "fetch",
                    { url = "https://example.com/a" },
                    "tc-fetch-2"
                ),
                cb_same --[[@as function]]
            )
            assert.spy(cb_same).was.called(1)
            assert.is_true(cb_same:called_with("allow-once"))

            local cb_diff = spy.new(function() end)
            pm:add_request(
                make_kind_request(
                    "fetch",
                    { url = "https://other.example/" },
                    "tc-fetch-3"
                ),
                cb_diff --[[@as function]]
            )
            assert.spy(cb_diff).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it(
            "execute key ignores noise fields (description) across calls",
            function()
                -- claude-agent-acp sends rawInput.description as a human-
                -- readable narration; it can vary between identical commands.
                local cb1 = spy.new(function() end)
                pm:add_request(
                    make_kind_request("execute", {
                        command = "make build",
                        description = "Build the project",
                    }, "tc-noise-1"),
                    cb1 --[[@as function]]
                )
                pm:_complete_request("allow-always")

                local cb2 = spy.new(function() end)
                pm:add_request(
                    make_kind_request("execute", {
                        command = "make build",
                        description = "Compile sources",
                    }, "tc-noise-2"),
                    cb2 --[[@as function]]
                )
                assert.spy(cb2).was.called(1)
                assert.is_true(cb2:called_with("allow-once"))
            end
        )

        it("unknown kinds cache via hybrid (rawInput minus noise)", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_kind_request(
                    "other",
                    { target = "/tmp/x", op = "rename" },
                    "tc-other-1"
                ),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            -- Same rawInput minus a noise field — should still match.
            local cb_same = spy.new(function() end)
            pm:add_request(
                make_kind_request("other", {
                    target = "/tmp/x",
                    op = "rename",
                    description = "Renaming a file",
                }, "tc-other-2"),
                cb_same --[[@as function]]
            )
            assert.spy(cb_same).was.called(1)
            assert.is_true(cb_same:called_with("allow-once"))

            -- Different identifying content — should prompt.
            local cb_diff = spy.new(function() end)
            pm:add_request(
                make_kind_request(
                    "other",
                    { target = "/tmp/y", op = "rename" },
                    "tc-other-3"
                ),
                cb_diff --[[@as function]]
            )
            assert.spy(cb_diff).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        it("unknown kind with no rawInput is not cached", function()
            local cb1 = spy.new(function() end)
            pm:add_request(
                make_kind_request("other", nil, "tc-other-noop-1"),
                cb1 --[[@as function]]
            )
            pm:_complete_request("allow-always")

            local cb2 = spy.new(function() end)
            pm:add_request(
                make_kind_request("other", nil, "tc-other-noop-2"),
                cb2 --[[@as function]]
            )
            assert.spy(cb2).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)
    end)

    describe("grant scopes", function()
        local Config = require("agentic.config")
        --- @type agentic.utils.GrantSafety
        local GrantSafety
        --- @type agentic.utils.GitFiles
        local GitFiles
        --- @type agentic.utils.FileSystem
        local FileSystem
        --- @type TestStub
        local read_disk_stub
        --- @type TestStub
        local is_tracked_stub
        --- @type TestStub
        local diff_hunks_stub
        --- @type TestStub
        local git_root_stub
        --- Resolved temp dir holding `repo/` and a stand-in tmp root `tmp/`.
        --- @type string
        local base
        --- @type string
        local repo
        --- @type string
        local tmp
        --- A tracked, clean file in `repo`.
        --- @type string
        local a_lua
        --- A tracked file in `repo` with unstaged changes.
        --- @type string
        local dirty_md
        local orig_cleanup

        --- @param path string
        local function touch(path)
            vim.fn.mkdir(vim.fs.dirname(path), "p")
            vim.fn.writefile({ "line 1", "line 2" }, path)
        end

        --- @param tool_call_id string
        --- @param kind agentic.ToolKind
        --- @param file_path string
        --- @return agentic.RequestPermission
        local function make_grant_request(tool_call_id, kind, file_path)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = tool_call_id,
                    kind = kind,
                    rawInput = { file_path = file_path },
                },
                options = {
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
                },
            }
        end

        before_each(function()
            GrantSafety = require("agentic.utils.grant_safety")
            GitFiles = require("agentic.utils.git_files")
            FileSystem = require("agentic.utils.file_system")

            local dir = vim.fn.tempname()
            vim.fn.mkdir(dir .. "/repo", "p")
            vim.fn.mkdir(dir .. "/tmp", "p")
            base = vim.uv.fs_realpath(dir) --[[@as string]]
            repo = base .. "/repo"
            tmp = base .. "/tmp"
            a_lua = repo .. "/a.lua"
            dirty_md = repo .. "/dirty.md"
            touch(a_lua)
            touch(dirty_md)
            -- `base` itself lies under the real tmp roots.
            pm._tmp_roots = { tmp }

            orig_cleanup = Config.permissions.tmp_cleanup
            Config.permissions.tmp_cleanup = true

            read_disk_stub = spy.stub(FileSystem, "read_from_disk")
            read_disk_stub:invokes(function(_)
                return { "line 1", "line 2" }, nil
            end)

            is_tracked_stub = spy.stub(GitFiles, "is_tracked")
            is_tracked_stub:invokes(function(path)
                return vim.startswith(path, repo .. "/")
            end)

            diff_hunks_stub = spy.stub(GitFiles, "diff_hunks")
            diff_hunks_stub:invokes(function(_, path)
                if path == dirty_md then
                    return { { start_line = 1, end_line = 1, count = 1 } }
                end
                return {}
            end)

            git_root_stub = spy.stub(vim.fs, "root")
            git_root_stub:invokes(function(path)
                return vim.startswith(path, repo) and repo or nil
            end)
        end)

        after_each(function()
            read_disk_stub:revert()
            is_tracked_stub:revert()
            diff_hunks_stub:revert()
            git_root_stub:revert()
            Config.permissions.tmp_cleanup = orig_cleanup
            vim.fs.rm(base, { recursive = true, force = true })
        end)

        --- @param path string
        local function grant(path)
            pm:add_grant_scope(GrantSafety.compile_scope(path, path))
        end

        --- @param path string
        --- @return boolean
        local function write_approves(path)
            local cb = spy.new(function() end)
            pm:add_request(
                make_grant_request("tc-" .. path, "write", path),
                cb --[[@as function]]
            )
            local approved = cb.call_count == 1
            if not approved then
                pm:_complete_request("reject-once")
            end
            return approved
        end

        it("scopes combine, re-adding is a no-op, remove by key", function()
            assert.is_true(
                pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))
            )
            assert.is_true(
                pm:add_grant_scope(GrantSafety.compile_scope(tmp, tmp))
            )
            assert.is_false(
                pm:add_grant_scope(
                    GrantSafety.compile_scope(repo .. "/", "root")
                )
            )
            assert.equal(2, #pm:get_grant_scopes())
            assert.is_true(write_approves(repo .. "/new.lua"))
            assert.is_true(write_approves(tmp .. "/x"))

            pm:remove_grant_scope(repo)
            assert.equal(1, #pm:get_grant_scopes())
            assert.is_false(write_approves(repo .. "/new.lua"))
        end)

        it("approves a new file under the grant", function()
            grant(repo)
            assert.is_true(write_approves(repo .. "/sub/new.lua"))
        end)

        describe("when git cannot answer", function()
            it("approves a write of a new file", function()
                is_tracked_stub:returns(nil)
                grant(repo)
                assert.is_true(write_approves(repo .. "/new.lua"))
            end)

            it("prompts for a write of an existing tmp file", function()
                touch(tmp .. "/x")
                git_root_stub:returns(tmp)
                is_tracked_stub:returns(nil)
                grant(tmp)
                assert.is_false(write_approves(tmp .. "/x"))
            end)

            it("prompts for a write of a tracked file", function()
                diff_hunks_stub:returns(nil)
                grant(repo)
                assert.is_false(write_approves(a_lua))
            end)
        end)

        it("prompts for a hidden part below the grant root", function()
            grant(repo)
            assert.is_false(write_approves(repo .. "/.git/hooks/x"))
        end)

        it("prompts for a write through a link into .git", function()
            vim.fn.mkdir(repo .. "/.git/hooks", "p")
            vim.uv.fs_symlink(repo .. "/.git/hooks", repo .. "/hooks")
            grant(repo)
            assert.is_false(write_approves(repo .. "/hooks/pre-commit"))
        end)

        it(
            "prompts for a tmp link to a dirty file in a granted repo",
            function()
                vim.uv.fs_symlink(dirty_md, tmp .. "/l")
                grant(tmp)
                grant(repo)
                assert.is_false(write_approves(tmp .. "/l"))
            end
        )

        it(
            "prompts for a write through a tracked link to a dirty file",
            function()
                vim.uv.fs_symlink(dirty_md, repo .. "/link.md")
                grant(repo)
                assert.is_false(write_approves(repo .. "/link.md"))
            end
        )

        it("approves an edit of an untracked tmp file", function()
            touch(tmp .. "/x")
            grant(tmp)
            local cb = spy.new(function() end)
            pm:add_request(
                make_grant_request("tc-tmp-edit", "edit", tmp .. "/x"),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(1)
            assert.is_true(cb:called_with("allow-once"))
        end)

        it("falls through when no scope is set", function()
            local cb = spy.new(function() end)
            pm:add_request(
                make_grant_request("tc-no-scope", "edit", a_lua),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(0)
            pm:_complete_request("reject-once")
        end)

        it("auto-approves edit on tracked clean file in scope", function()
            pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))

            local cb = spy.new(function() end)
            pm:add_request(
                make_grant_request("tc-clean", "edit", a_lua),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(1)
            assert.is_true(cb:called_with("allow-once"))
        end)

        it("falls through when path is outside scope", function()
            pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))
            is_tracked_stub:returns(false)

            local cb = spy.new(function() end)
            pm:add_request(
                make_grant_request(
                    "tc-outside",
                    "edit",
                    base .. "/elsewhere/a.lua"
                ),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(0)
            pm:_complete_request("reject-once")
        end)

        it(
            "falls through on dirty tracked file when edit overlaps non-Claude hunk",
            function()
                pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))
                diff_hunks_stub:returns({
                    { start_line = 1, end_line = 1, count = 1 },
                })
                writer.tool_call_blocks["tc-dirty"] = {
                    tool_call_id = "tc-dirty",
                    status = "pending",
                    kind = "edit",
                    argument = a_lua,
                    diff = { old = { "line 1" }, new = { "modified" } },
                }

                local cb = spy.new(function() end)
                pm:add_request(
                    make_grant_request("tc-dirty", "edit", a_lua),
                    cb --[[@as function]]
                )
                assert.spy(cb).was.called(0)
                pm:_complete_request("reject-once")
            end
        )

        it(
            "auto-approves when overlapping dirty hunk is Claude-owned and intact",
            function()
                pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))
                read_disk_stub:invokes(function(_)
                    return { "claude wrote", "claude wrote 2" }, nil
                end)
                diff_hunks_stub:returns({
                    { start_line = 1, end_line = 2, count = 2 },
                })
                pm._edit_records["earlier-tc"] = {
                    path = a_lua,
                    start_line = 1,
                    end_line = 2,
                    new_lines = { "claude wrote", "claude wrote 2" },
                }
                writer.tool_call_blocks["tc-claude-edit"] = {
                    tool_call_id = "tc-claude-edit",
                    status = "pending",
                    kind = "edit",
                    argument = a_lua,
                    diff = {
                        old = { "claude wrote", "claude wrote 2" },
                        new = { "next iter", "next iter 2" },
                    },
                }

                local cb = spy.new(function() end)
                pm:add_request(
                    make_grant_request("tc-claude-edit", "edit", a_lua),
                    cb --[[@as function]]
                )
                assert.spy(cb).was.called(1)
                assert.is_true(cb:called_with("allow-once"))
            end
        )

        it(
            "falls through when Claude-owned range was modified by user",
            function()
                pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))
                read_disk_stub:invokes(function(_)
                    return { "user changed this", "claude wrote 2" }, nil
                end)
                diff_hunks_stub:returns({
                    { start_line = 1, end_line = 2, count = 2 },
                })
                pm._edit_records["earlier-tc"] = {
                    path = a_lua,
                    start_line = 1,
                    end_line = 2,
                    new_lines = { "claude wrote", "claude wrote 2" },
                }
                writer.tool_call_blocks["tc-user-edit"] = {
                    tool_call_id = "tc-user-edit",
                    status = "pending",
                    kind = "edit",
                    argument = a_lua,
                    diff = {
                        old = { "user changed this", "claude wrote 2" },
                        new = { "next", "next 2" },
                    },
                }

                local cb = spy.new(function() end)
                pm:add_request(
                    make_grant_request("tc-user-edit", "edit", a_lua),
                    cb --[[@as function]]
                )
                assert.spy(cb).was.called(0)
                pm:_complete_request("reject-once")
            end
        )

        it(
            "falls through when stat changes between snapshot and approval",
            function()
                pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))
                local call_count = 0
                local fs_stat_stub = spy.stub(vim.uv, "fs_stat")
                fs_stat_stub:invokes(function(_)
                    call_count = call_count + 1
                    if call_count <= 1 then
                        return {
                            mtime = { sec = 1, nsec = 0 },
                            size = 100,
                            type = "file",
                        }
                    end
                    return {
                        mtime = { sec = 2, nsec = 0 },
                        size = 200,
                        type = "file",
                    }
                end)

                local cb = spy.new(function() end)
                pm:add_request(
                    make_grant_request("tc-toctou", "edit", a_lua),
                    cb --[[@as function]]
                )
                fs_stat_stub:revert()
                assert.spy(cb).was.called(0)
                pm:_complete_request("reject-once")
            end
        )

        it("cached reject_always wins over a would-be-safe grant", function()
            pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))
            pm._always_cache["edit:" .. a_lua] = "reject"

            local cb = spy.new(function() end)
            pm:add_request(
                make_grant_request("tc-rej", "edit", a_lua),
                cb --[[@as function]]
            )
            assert.spy(cb).was.called(1)
            assert.is_true(cb:called_with("reject-once"))
        end)

        it("non-file-scoped kinds fall through even with a grant", function()
            pm:add_grant_scope(GrantSafety.compile_scope(repo, "."))

            local cb = spy.new(function() end)
            pm:add_request({
                sessionId = "test-session",
                toolCall = {
                    toolCallId = "tc-exec",
                    kind = "execute",
                    -- Command outside read_only_commands list so the
                    -- read-only auto-approve layer doesn't fire — the test
                    -- is about grant scopes, not command matching.
                    rawInput = { command = "make build" } --[[@as agentic.RawInput]],
                },
                options = {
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
                },
            }, cb --[[@as function]])
            assert.spy(cb).was.called(0)
            pm:_complete_request("reject-once")
        end)

        it("cancel_requests() keeps the grant scopes", function()
            grant(repo)
            pm:cancel_requests()
            assert.equal(1, #pm:get_grant_scopes())
        end)

        it("clear() drops the grant scopes", function()
            grant(repo)
            pm:clear()
            assert.same({}, pm:get_grant_scopes())
        end)

        it("prompts for a `..` after a symlink", function()
            vim.fn.mkdir(base .. "/secret/sub", "p")
            vim.uv.fs_symlink(base .. "/secret/sub", repo .. "/link")
            grant(repo)
            local escape = repo .. "/link/../evil"
            assert.is_false(write_approves(escape))
            assert.is_false(
                pm:_bash_effects_clear({ { kind = "write", path = escape } })
            )
            assert.is_false(
                pm:_bash_effects_clear({ { kind = "delete", path = escape } })
            )
        end)

        describe("move", function()
            --- @param dest string
            --- @return boolean
            local function move_approves(dest)
                local request = make_grant_request("tc-move", "move", a_lua)
                request.toolCall.rawInput = {
                    file_path = a_lua,
                    destination_path = dest,
                } --[[@as agentic.RawInput]]
                local cb = spy.new(function() end)
                pm:add_request(request, cb --[[@as function]])
                local approved = cb.call_count == 1
                if not approved then
                    pm:_complete_request("reject-once")
                end
                return approved
            end

            it("approves a move to a new file in the grant", function()
                grant(repo)
                assert.is_true(move_approves(repo .. "/moved.lua"))
            end)

            it("prompts for a destination outside the grants", function()
                grant(repo)
                assert.is_false(move_approves(base .. "/elsewhere.lua"))
            end)

            it(
                "judges a destination link by the link, not its target",
                function()
                    -- `mv` replaces the untracked link; its clean target is untouched.
                    vim.uv.fs_symlink(a_lua, repo .. "/untracked.lua")
                    is_tracked_stub:invokes(function(path)
                        return path == a_lua
                    end)
                    grant(repo)
                    assert.is_false(move_approves(repo .. "/untracked.lua"))
                end
            )
        end)

        it(
            "record_pending_edit + finalize_edit_range produces a record",
            function()
                pm:record_pending_edit(
                    "tc-42",
                    a_lua,
                    10,
                    { "new line 1", "new line 2" }
                )
                pm:finalize_edit_range("tc-42")
                local rec = pm._edit_records["tc-42"]
                assert.is_not_nil(rec)
                assert.equal(a_lua, rec.path)
                assert.equal(10, rec.start_line)
                assert.equal(11, rec.end_line)
                assert.equal(nil, pm._pending_edits["tc-42"])
            end
        )

        it("drop_pending_edit removes pending without finalizing", function()
            pm:record_pending_edit("tc-x", a_lua, 1, { "x" })
            pm:drop_pending_edit("tc-x")
            assert.is_nil(pm._pending_edits["tc-x"])
            assert.is_nil(pm._edit_records["tc-x"])
        end)

        it("clear() wipes edit records and pending", function()
            pm:record_pending_edit("tc-a", a_lua, 1, { "x" })
            pm:finalize_edit_range("tc-a")
            pm:record_pending_edit("tc-b", a_lua, 5, { "y" })
            pm:clear()
            assert.is_nil(pm._edit_records["tc-a"])
            assert.is_nil(pm._pending_edits["tc-b"])
        end)

        describe("_bash_effects_clear", function()
            --- @param kind "write"|"delete"
            --- @param path string
            --- @return boolean
            local function clears(kind, path)
                return pm:_bash_effects_clear({ { kind = kind, path = path } })
            end

            it("empty effects clear with no grant", function()
                assert.is_true(pm:_bash_effects_clear({}))
            end)

            it("no grant → effects never clear", function()
                assert.is_false(clears("write", tmp .. "/x"))
                assert.is_false(clears("write", repo .. "/new.lua"))
            end)

            it("a write to a tracked clean file clears", function()
                grant(repo)
                assert.is_true(clears("write", a_lua))
            end)

            it("a write to a dirty file does not clear", function()
                grant(repo)
                assert.is_false(clears("write", dirty_md))
            end)

            it("a write to a new file clears", function()
                grant(repo)
                assert.is_true(clears("write", repo .. "/new.md"))
            end)

            it("a relative path does not clear", function()
                grant(repo)
                assert.is_false(clears("write", "new.md"))
            end)

            it("a delete of a tracked clean file clears", function()
                grant(repo)
                assert.is_true(clears("delete", a_lua))
            end)

            it("a write under tmp clears", function()
                grant(tmp)
                assert.is_true(clears("write", tmp .. "/x"))
            end)

            it(
                "a tmp link resolving outside the grants does not clear",
                function()
                    touch(base .. "/elsewhere")
                    vim.uv.fs_symlink(base .. "/elsewhere", tmp .. "/l")
                    grant(tmp)
                    assert.is_false(clears("write", tmp .. "/l"))
                end
            )

            it(
                "a tmp delete clears only after a write in the command",
                function()
                    touch(tmp .. "/x")
                    grant(tmp)
                    assert.is_false(clears("delete", tmp .. "/x"))
                    assert.is_true(pm:_bash_effects_clear({
                        { kind = "write", path = tmp .. "/x" },
                        { kind = "delete", path = tmp .. "/x" },
                    }))
                    assert.is_false(pm:_bash_effects_clear({
                        { kind = "write", path = tmp .. "/x" },
                        { kind = "delete", path = tmp .. "/other" },
                    }))
                end
            )

            it("a delete of a directory does not clear", function()
                vim.fn.mkdir(repo .. "/d", "p")
                grant(repo)
                assert.is_false(clears("delete", repo .. "/d"))
            end)

            it("a delete of a link is judged by the link", function()
                vim.uv.fs_symlink(dirty_md, repo .. "/tracked_link.md")
                vim.uv.fs_symlink(a_lua, repo .. "/untracked_link.lua")
                is_tracked_stub:invokes(function(path)
                    return path ~= repo .. "/untracked_link.lua"
                end)
                grant(repo)
                assert.is_true(clears("delete", repo .. "/tracked_link.md"))
                assert.is_false(clears("delete", repo .. "/untracked_link.lua"))
            end)

            it("does not clear a file that changes during the check", function()
                grant(repo)
                local calls = 0
                local fs_stat_stub = spy.stub(vim.uv, "fs_stat")
                fs_stat_stub:invokes(function(_)
                    calls = calls + 1
                    return {
                        mtime = { sec = calls, nsec = 0 },
                        size = 100,
                        type = "file",
                    }
                end)
                local cleared = clears("write", a_lua)
                fs_stat_stub:revert()
                assert.is_false(cleared)
            end)

            it(
                "a write to a dirty tracked file under tmp does not clear",
                function()
                    local cloned = tmp .. "/clone/f.md"
                    touch(cloned)
                    git_root_stub:invokes(function(path)
                        return vim.startswith(path, tmp .. "/clone")
                                and tmp .. "/clone"
                            or nil
                    end)
                    is_tracked_stub:invokes(function(path)
                        return path == cloned
                    end)
                    diff_hunks_stub:invokes(function(_, path)
                        return path == cloned
                                and {
                                    { start_line = 1, end_line = 1, count = 1 },
                                }
                            or {}
                    end)
                    grant(tmp)
                    assert.is_false(clears("write", cloned))
                    assert.is_true(clears("write", tmp .. "/clone/new.md"))
                end
            )

            it("a cached reject beats a grant", function()
                grant(repo)
                --- @type agentic.ToolCall
                local tool_call = {
                    toolCallId = "tc-rej-bash",
                    kind = "execute",
                    rawInput = {
                        command = "echo x > " .. repo .. "/new.md",
                    } --[[@as agentic.RawInput]],
                }
                assert.is_true(pm:decide("execute", tool_call, nil).allow)
                pm._always_cache[
                    pm:_build_cache_key(tool_call) --[[@as string]]
                ] =
                    "reject"
                assert.is_false(pm:decide("execute", tool_call, nil).allow)
            end)

            it(
                "a granted redirect is decided by its command and the grant",
                function()
                    grant(tmp)
                    local verdict = pm:decide("execute", {
                        toolCallId = "tc-grant-redirect",
                        kind = "execute",
                        rawInput = {
                            command = "grep x f > " .. tmp .. "/out",
                        } --[[@as agentic.RawInput]],
                    }, nil)
                    assert.same({
                        allow = true,
                        causes = {
                            { code = "read-only" },
                            { code = "grant", subject = tmp .. "/out" },
                        },
                    }, verdict)
                end
            )

            it(
                "a granted option value write is decided by its command and the grant",
                function()
                    grant(tmp)
                    local verdict = pm:decide("execute", {
                        toolCallId = "tc-grant-option",
                        kind = "execute",
                        rawInput = {
                            command = "curl -o " .. tmp .. "/x https://x",
                        } --[[@as agentic.RawInput]],
                    }, nil)
                    assert.same({
                        allow = true,
                        causes = {
                            { code = "read-only" },
                            { code = "grant", subject = tmp .. "/x" },
                        },
                    }, verdict)
                end
            )

            it(
                "an option value write to a dirty file does not clear",
                function()
                    grant(repo)
                    local verdict = pm:decide("execute", {
                        toolCallId = "tc-grant-option-dirty",
                        kind = "execute",
                        rawInput = {
                            command = "curl -o " .. dirty_md .. " https://x",
                        } --[[@as agentic.RawInput]],
                    }, nil)
                    assert.same({
                        causes = {
                            {
                                code = "grant",
                                subject = dirty_md,
                                detail = "file has unstaged changes",
                            },
                        },
                    }, verdict)
                end
            )

            it("a delete clears nothing when git diff fails", function()
                diff_hunks_stub:returns(nil)
                grant(repo)
                assert.is_false(clears("delete", a_lua))
            end)

            it(
                "a tmp delete after a write clears nothing when ls-files fails",
                function()
                    touch(tmp .. "/x")
                    git_root_stub:returns(tmp)
                    is_tracked_stub:returns(nil)
                    grant(tmp)
                    assert.is_false(pm:_bash_effects_clear({
                        { kind = "write", path = tmp .. "/x" },
                        { kind = "delete", path = tmp .. "/x" },
                    }))
                end
            )

            it("a tmp delete does not clear without tmp_cleanup", function()
                Config.permissions.tmp_cleanup = false
                grant(tmp)
                assert.is_false(pm:_bash_effects_clear({
                    { kind = "write", path = tmp .. "/x" },
                    { kind = "delete", path = tmp .. "/x" },
                }))
            end)
        end)

        describe("undecided causes", function()
            --- The verdict of `decide` on a shell command.
            --- @param command string
            --- @return agentic.PermissionVerdict
            local function shell_verdict(command)
                return pm:decide("execute", {
                    toolCallId = "t",
                    rawInput = { command = command },
                })
            end

            it("gives the effect that does not clear", function()
                grant(repo)
                assert.same({
                    causes = {
                        {
                            code = "grant",
                            subject = dirty_md,
                            detail = "file has unstaged changes",
                        },
                    },
                }, shell_verdict("echo a > " .. dirty_md))
            end)

            it("gives a relative effect path", function()
                grant(repo)
                assert.same({
                    causes = {
                        {
                            code = "grant",
                            subject = "out",
                            detail = "relative path",
                        },
                    },
                }, shell_verdict("echo a > out"))
            end)

            it("gives the grant check's reason for a file kind", function()
                grant(repo)
                assert.same(
                    {
                        causes = {
                            {
                                code = "grant",
                                subject = dirty_md,
                                detail = "file has unstaged changes",
                            },
                        },
                    },
                    pm:decide(
                        "delete",
                        make_grant_request("t", "delete", dirty_md).toolCall
                    )
                )
            end)

            it("names a path outside every grant scope", function()
                assert.same(
                    {
                        causes = {
                            {
                                code = "grant",
                                subject = a_lua,
                                detail = "not in a grant scope",
                            },
                        },
                    },
                    pm:decide(
                        "write",
                        make_grant_request("t", "write", a_lua).toolCall
                    )
                )
            end)

            it("names a granted file kind's path and reason", function()
                grant(tmp)
                local verdict = pm:decide(
                    "write",
                    make_grant_request("t", "write", tmp .. "/new.md").toolCall
                )
                assert.is_true(verdict.allow)
                assert.same(
                    { "grant", tmp .. "/new.md" },
                    { verdict.causes[1].code, verdict.causes[1].subject }
                )
            end)
        end)
    end)

    describe("auto-reject deny commands", function()
        local Config = require("agentic.config")
        local PermissionRules = require("agentic.utils.permission_rules")
        --- @type agentic.UserConfig.Permissions
        local saved_permissions

        --- @param command string
        --- @param tool_call_id string
        --- @return agentic.RequestPermission
        local function make_execute_request(command, tool_call_id)
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = tool_call_id,
                    kind = "execute",
                    rawInput = { command = command } --[[@as agentic.RawInput]],
                },
                options = {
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
                },
            }
        end

        -- Only the bundled rules decide: the user's settings.json is off.
        before_each(function()
            saved_permissions = vim.deepcopy(Config.permissions)
            Config.permissions.auto_approve_tier = "safe_write"
            Config.permissions.use_plugin_defaults = true
            Config.permissions.use_claude_settings = false
            PermissionRules.invalidate_cache()
        end)

        after_each(function()
            Config.permissions = saved_permissions
            PermissionRules.invalidate_cache()
        end)

        it("rejects a deny command without prompting", function()
            local cb = spy.new(function() end)
            local prompted = pm:add_request(
                make_execute_request("find . -delete", "tc-deny-1"),
                cb --[[@as function]]
            )
            assert.is_false(prompted)
            assert.spy(cb).was.called(1)
            assert.is_true(cb:called_with("reject-once"))
            assert.is_nil(pm.current_request)
            assert.same(
                { { code = "deny", subject = "find . -delete" } },
                pm:take_causes("tc-deny-1")
            )
        end)

        it("records the rule kinds that auto-approved a command", function()
            pm:add_request(
                make_execute_request("ls -la | grep x", "tc-allow-1"),
                function() end
            )
            assert.same(
                { { code = "read-only" } },
                pm:take_causes("tc-allow-1")
            )
        end)

        it("prompts an ask command instead of rejecting", function()
            local cb = spy.new(function() end)
            local prompted = pm:add_request(
                make_execute_request("git commit -m x", "tc-ask-1"),
                cb --[[@as function]]
            )
            assert.is_true(prompted)
            assert.spy(cb).was.called(0)
            assert.is_not_nil(pm.current_request)
            pm:_complete_request("reject-once")
        end)

        -- The PreToolUse hook reads an `ask` cause as "only the user may
        -- approve", so it must mark a concrete ask match and nothing else.
        for command, codes in pairs({
            ["git commit -m x"] = { "ask" },
            ["timeout 5 git commit -m x"] = { "ask" },
            ["git $x -m x"] = { "dynamic" },
            ["some-unknown-tool"] = { "no-allow" },
        }) do
            it(
                "gives " .. command .. " the causes it is undecided by",
                function()
                    local verdict = pm:decide(
                        "execute",
                        make_execute_request(command, "t").toolCall
                    )
                    assert.is_nil(verdict.allow)
                    assert.same(
                        codes,
                        vim.tbl_map(function(cause)
                            return cause.code
                        end, verdict.causes)
                    )
                end
            )
        end

        describe("cwd", function()
            --- @type string
            local dir

            before_each(function()
                dir = vim.fn.resolve(vim.fn.tempname())
                vim.fn.mkdir(dir, "p")
                vim.fn.writefile({ "ls" }, dir .. "/run.sh")
            end)
            after_each(function()
                vim.fs.rm(dir, { recursive = true })
            end)

            it("decide reads a script from the given cwd", function()
                --- @type agentic.ToolCall
                local tool_call = {
                    toolCallId = "t",
                    kind = "execute",
                    rawInput = { command = "zsh run.sh" } --[[@as agentic.RawInput]],
                }
                assert.is_nil(pm:decide("execute", tool_call, nil).allow)
                assert.is_true(pm:decide("execute", tool_call, nil, dir).allow)
            end)

            --- The request for `command`, which writes, starting in `dir`.
            --- @param command string
            --- @param tool_call_id string
            --- @return agentic.RequestPermission
            local function writing_request(command, tool_call_id)
                vim.fn.writefile({ "rm x" }, dir .. "/w.sh")
                local request = make_execute_request(command, tool_call_id)
                request.cwd = dir
                table.insert(request.options, {
                    optionId = "allow-always",
                    name = "Allow always",
                    kind = "allow_always",
                })
                return request
            end

            it("remembers allow-always leaves from request.cwd", function()
                local tally = spy.on(PermissionRules, "tally_unapproved")
                MiniTest.finally(function()
                    tally:revert()
                end)
                local request = writing_request("zsh w.sh", "tc-always")

                assert.is_true(pm:add_request(request, function() end))
                pm:_complete_request("allow-always")

                local call = tally.calls[#tally.calls]
                assert.equal("zsh w.sh", call[1])
                assert.equal(dir, call[3])
            end)

            it("highlights from request.cwd", function()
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
                    argument = "zsh w.sh",
                }

                pm:add_request(
                    writing_request("zsh w.sh", "tc-hl"),
                    function() end
                )

                assert.equal(dir, apply.calls[1][6])
            end)

            -- `decide`'s start directory stays optional.
            it("prompts for a relative script with no cwd", function()
                local request = make_execute_request("zsh run.sh", "tc-none")
                request.cwd = nil --[[@as string]]

                assert.is_true(pm:add_request(request, function() end))
            end)

            it("reads a script from the request's cwd", function()
                local request = make_execute_request("zsh run.sh", "tc-cwd")
                request.cwd = dir

                assert.is_false(pm:add_request(request, function() end))
                assert.same(
                    { { code = "read-only" } },
                    pm:take_causes("tc-cwd")
                )
            end)
        end)
    end)

    describe("decide (pure ladder verdict)", function()
        --- @type agentic.UserConfig
        local Config

        before_each(function()
            Config = require("agentic.config")
        end)

        it("allows read-only kinds", function()
            assert.same({
                allow = true,
                causes = { { code = "kind", subject = "read" } },
            }, pm:decide("read", { toolCallId = "t" }))
            assert.same({
                allow = true,
                causes = { { code = "kind", subject = "search" } },
            }, pm:decide("search", { toolCallId = "t" }))
        end)

        it("allows any kind listed in auto_approve_kinds", function()
            local original = Config.permissions.auto_approve_kinds
            Config.permissions.auto_approve_kinds = { "Fetch" }
            local verdict = pm:decide("fetch", { toolCallId = "t" })
            Config.permissions.auto_approve_kinds = original
            assert.same({
                allow = true,
                causes = { { code = "kind", subject = "fetch" } },
            }, verdict)
        end)

        describe("with a policy", function()
            local saved_permissions

            before_each(function()
                saved_permissions = vim.deepcopy(Config.permissions)
                Config.permissions.auto_approve_tier = "safe_write"
                Config.permissions.auto_approve_kinds = { "fetch" }
                pm:set_policy({
                    tier = "read_only",
                    settings_allow = false,
                    kinds = { "read" },
                })
            end)

            after_each(function()
                Config.permissions = saved_permissions
            end)

            it(
                "approves the policy's kinds, not the configured ones",
                function()
                    assert.is_true(
                        pm:decide("read", { toolCallId = "t" }).allow
                    )
                    assert.is_nil(
                        pm:decide("fetch", { toolCallId = "t" }).allow
                    )
                end
            )

            it("judges commands by the policy's tier", function()
                local verdict = pm:decide("execute", {
                    toolCallId = "t",
                    rawInput = { command = "cat a && git add x" },
                })
                assert.same({
                    causes = { { code = "no-allow", subject = "git add x" } },
                }, verdict)
                assert.is_true(pm:decide("execute", {
                    toolCallId = "t",
                    rawInput = { command = "cat a" },
                }).allow)
            end)
        end)

        it("approve and reject send nothing without the option", function()
            local sent = {}
            local function callback(option_id)
                table.insert(sent, option_id)
            end
            --- @type agentic.RequestPermission
            local request = {
                sessionId = "s",
                toolCall = { toolCallId = "t" },
                options = {
                    { optionId = "yes", kind = "allow_once", name = "Allow" },
                },
            }
            assert.is_true(PermissionManager.approve(request, callback))
            assert.is_false(PermissionManager.reject(request, callback))
            assert.same({ "yes" }, sent)
        end)

        it("lets deny rules and reject_always beat a listed kind", function()
            local original = Config.permissions.auto_approve_kinds
            Config.permissions.auto_approve_kinds = { "execute" }
            local denied = pm:decide("execute", {
                toolCallId = "t",
                rawInput = { command = "rm -rf /" },
            })
            pm._always_cache["execute:secret"] = "reject"
            local rejected = pm:decide("execute", {
                toolCallId = "t",
                kind = "execute",
                rawInput = { command = "secret" },
            })
            Config.permissions.auto_approve_kinds = original
            assert.same({
                allow = false,
                causes = { { code = "deny", subject = "rm -rf /" } },
            }, denied)
            assert.same(
                { allow = false, causes = { { code = "session-reject" } } },
                rejected
            )
        end)

        it("names the denied leaf inside sh -c", function()
            assert.same(
                {
                    allow = false,
                    causes = { { code = "deny", subject = "rm -rf /" } },
                },
                pm:decide("execute", {
                    toolCallId = "t",
                    rawInput = { command = "ls && sh -c 'rm -rf /'" },
                })
            )
        end)

        it("allows skill loads", function()
            assert.same({
                allow = true,
                causes = { { code = "kind", subject = "skill" } },
            }, pm:decide("skill", { toolCallId = "t" }))
        end)

        it("leaves an unprovable bash command undecided", function()
            assert.is_nil(pm:decide("execute", {
                toolCallId = "t",
                rawInput = { command = "python -c 'print(1)'" },
            }).allow)
        end)

        it("honours the allow_always cache", function()
            pm._always_cache["execute:echo hi"] = "allow"
            assert.same(
                { allow = true, causes = { { code = "session-allow" } } },
                pm:decide("execute", {
                    toolCallId = "t",
                    kind = "execute",
                    rawInput = { command = "echo hi" },
                })
            )
        end)

        it("gives a command that runs nothing no cause", function()
            assert.same(
                { allow = true, causes = {} },
                pm:decide("execute", {
                    toolCallId = "t",
                    rawInput = { command = "# hi" },
                })
            )
        end)

        it("leaves a file kind with no grant undecided", function()
            assert.same(
                {
                    causes = {
                        {
                            code = "grant",
                            subject = "/some/repo/file.lua",
                            detail = "not in a grant scope",
                        },
                    },
                },
                pm:decide("edit", {
                    toolCallId = "t",
                    rawInput = { file_path = "/some/repo/file.lua" },
                })
            )
        end)

        it("gives a kind not in auto_approve_kinds a kind cause", function()
            local original = Config.permissions.auto_approve_kinds
            Config.permissions.auto_approve_kinds = { "skill" }
            local verdict = pm:decide("read", { toolCallId = "t" })
            Config.permissions.auto_approve_kinds = original
            assert.same(
                { causes = { { code = "kind", subject = "read" } } },
                verdict
            )
        end)
    end)

    describe("resolve_request", function()
        it("reads a command from the tracker", function()
            writer.tool_call_blocks["tc-oc"] = {
                tool_call_id = "tc-oc",
                kind = "execute",
                argument = "ls",
                diff = { new = { "x" } },
            }
            local kind, tool_call, diff, cwd = pm:resolve_request({
                sessionId = "s",
                toolCall = { toolCallId = "tc-oc", kind = "execute" },
                options = {},
                cwd = "/work",
            })
            assert.equal("execute", kind)
            assert.same({ command = "ls" }, tool_call and tool_call.rawInput)
            assert.same({ new = { "x" } }, diff)
            assert.equal("/work", cwd)
        end)

        it("returns nothing for a request with no tool call", function()
            assert.same(
                {},
                { pm:resolve_request({ sessionId = "s", options = {} }) }
            )
        end)
    end)

    describe("shell causes", function()
        local Config = require("agentic.config")
        local PermissionRules = require("agentic.utils.permission_rules")
        local orig_tier

        before_each(function()
            orig_tier = Config.permissions.auto_approve_tier
        end)
        after_each(function()
            Config.permissions.auto_approve_tier = orig_tier
        end)

        --- The verdict of `decide` on a shell command.
        --- @param command string
        --- @return agentic.PermissionVerdict
        local function shell_verdict(command)
            return pm:decide("execute", {
                toolCallId = "t",
                rawInput = { command = command },
            })
        end

        it("gives each unapproved part of a command", function()
            assert.same(
                { causes = { { code = "code-builtin", subject = "eval x" } } },
                shell_verdict("cat a && eval x")
            )
        end)

        it("gives one cause for a command that does not parse", function()
            assert.same(
                { causes = { { code = "unparsed", subject = "if" } } },
                shell_verdict("if")
            )
        end)

        it("names the tier when only the tier withholds approval", function()
            Config.permissions.auto_approve_tier = "read_only"
            assert.same(
                { causes = { { code = "tier", subject = "mktemp" } } },
                shell_verdict("mktemp")
            )
        end)

        it("blames the whole command when the tally finds no part", function()
            local tally = spy.stub(PermissionRules, "tally_unapproved")
            MiniTest.finally(function()
                tally:revert()
            end)
            tally:returns({})
            assert.same(
                { causes = { { code = "structure", subject = "eval x" } } },
                shell_verdict("eval x")
            )
        end)
    end)

    describe("cause_line", function()
        local PermissionRules = require("agentic.utils.permission_rules")

        it("gives the subject and its code's text", function()
            assert.equal(
                "eval x: " .. PermissionRules.REASON_TEXT["code-builtin"],
                PermissionManager.cause_line({
                    code = "code-builtin",
                    subject = "eval x",
                })
            )
        end)

        it("prefers the detail over the code's text", function()
            assert.equal(
                "/a: relative path",
                PermissionManager.cause_line({
                    code = "grant",
                    subject = "/a",
                    detail = "relative path",
                })
            )
        end)

        it("gives the text alone with no subject", function()
            assert.equal(
                "rejected for this session",
                PermissionManager.cause_line({ code = "session-reject" })
            )
        end)

        it("says a kind needs approval", function()
            assert.equal(
                "fetch: calls of this kind need approval",
                PermissionManager.cause_line({
                    code = "kind",
                    subject = "fetch",
                })
            )
        end)
    end)

    describe("causes", function()
        --- @param tool_call_id string
        --- @param kind agentic.ToolKind
        --- @param option_kinds string[]
        --- @return agentic.RequestPermission
        local function make_request(tool_call_id, kind, option_kinds)
            local options = {}
            for _, option_kind in ipairs(option_kinds) do
                table.insert(options, {
                    optionId = option_kind:gsub("_", "-"),
                    name = option_kind,
                    kind = option_kind,
                })
            end
            return {
                sessionId = "test-session",
                cwd = REQUEST_CWD,
                toolCall = {
                    toolCallId = tool_call_id,
                    kind = kind,
                    rawInput = { file_path = "/some/repo/" .. tool_call_id },
                },
                options = options,
            }
        end

        local all_options =
            { "allow_once", "allow_always", "reject_once", "reject_always" }

        --- @param code agentic.PermissionCauseCode
        --- @return agentic.PermissionCause[]
        local function only(code)
            return { { code = code } }
        end

        it("calls on_decided only once the event loop runs", function()
            local on_decided = spy.new(function() end)
            pm.owner.on_decided = on_decided --[[@as function]]

            pm:record_causes("tc-1", only("grant"))

            assert.spy(on_decided).was.called(0)
            local scheduled = schedule_stub.calls[#schedule_stub.calls][1]
            scheduled()
            assert.spy(on_decided).was.called(1)
            assert.is_true(on_decided:called_with("tc-1", only("grant")))
        end)

        it("take_causes removes the entry", function()
            pm:stash_causes("tc-1", only("kind"))
            assert.same(only("kind"), pm:take_causes("tc-1"))
            assert.is_nil(pm:take_causes("tc-1"))
        end)

        it("records nothing when the verdict has no matching option", function()
            pm:add_request(
                make_request("tc-read", "read", { "reject_once" }),
                function() end
            )
            assert.is_nil(pm:take_causes("tc-read"))
            pm:_complete_request("reject-once")
        end)

        for option_kind, code in pairs({
            allow_once = "prompt-allow",
            allow_always = "prompt-allow",
            reject_once = "prompt-reject",
            reject_always = "prompt-reject",
        }) do
            it("records " .. code .. " for " .. option_kind, function()
                pm:add_request(
                    make_request("tc-edit", "edit", all_options),
                    function() end
                )
                pm:_complete_request((option_kind:gsub("_", "-")))
                assert.same(only(code), pm:take_causes("tc-edit"))
            end)
        end

        it("records nothing for a request removed without a choice", function()
            pm:add_request(
                make_request("tc-edit", "edit", all_options),
                function() end
            )
            pm:remove_request_by_tool_call_id("tc-edit")
            assert.is_nil(pm:take_causes("tc-edit"))
        end)

        it(
            "reject all records prompt-reject for the current request and prompt-cancel for the queued",
            function()
                pm:add_request(
                    make_request("tc-first", "edit", all_options),
                    function() end
                )
                pm:add_request(
                    make_request("tc-queued", "edit", all_options),
                    function() end
                )
                pm:reject_and_cancel_remaining()
                assert.same(only("prompt-reject"), pm:take_causes("tc-first"))
                assert.same(only("prompt-cancel"), pm:take_causes("tc-queued"))
            end
        )

        it(
            "reject all records prompt-cancel for a current request without reject_once",
            function()
                pm:add_request(
                    make_request("tc-first", "edit", { "allow_once" }),
                    function() end
                )
                pm:reject_and_cancel_remaining()
                assert.same(only("prompt-cancel"), pm:take_causes("tc-first"))
            end
        )

        it(
            "cancel_requests records prompt-cancel for the current and queued requests",
            function()
                pm:add_request(
                    make_request("tc-first", "edit", all_options),
                    function() end
                )
                pm:add_request(
                    make_request("tc-queued", "edit", all_options),
                    function() end
                )
                pm:cancel_requests()
                assert.same(only("prompt-cancel"), pm:take_causes("tc-first"))
                assert.same(only("prompt-cancel"), pm:take_causes("tc-queued"))
            end
        )

        it("clear forgets stashed causes", function()
            pm:stash_causes("tc-1", only("grant"))
            pm:clear()
            assert.is_nil(pm:take_causes("tc-1"))
        end)
    end)

    describe("owners", function()
        --- @type integer
        local child_buf
        --- @type agentic.ui.MessageWriter
        local child_writer
        --- @type agentic.ui.PermissionManager.Owner
        local child
        --- @type TestSpy
        local child_decided

        before_each(function()
            child_buf = vim.api.nvim_create_buf(false, true)
            child_writer = MessageWriter:new(child_buf)
            child_decided = spy.new(function() end)
            child = {
                buf_nrs = { agent = child_buf },
                writer_for = function()
                    return child_writer
                end,
                title_for = function()
                    return "agent child"
                end,
                on_decided = child_decided --[[@as fun(tool_call_id: string, causes: agentic.PermissionCause[])]],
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

        it("tells the owner of a decided request", function()
            schedule_stub:invokes(function(fn)
                fn()
            end)
            pm:add_request(request("tc-child"), function() end, child)
            pm:_complete_request("allow-once")

            assert.equal("tc-child", child_decided.calls[1][1])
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

        it("clears the requests of its owner and keeps the others", function()
            local child_cb = spy.new(function() end)
            pm:add_request(
                request("tc-child"),
                child_cb --[[@as function]],
                child
            )
            local GrantSafety = require("agentic.utils.grant_safety")
            pm:add_grant_scope(GrantSafety.compile_scope("/tmp", "/tmp"))

            pm:clear(pm.owner)

            assert.spy(child_cb).was.called(0)
            assert.same({}, pm:get_grant_scopes())
        end)
    end)
end)
