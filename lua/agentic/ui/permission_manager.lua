local ToolKind = require("agentic.utils.tool_kind")
local BufHelpers = require("agentic.utils.buf_helpers")
local Config = require("agentic.config")
local Logger = require("agentic.utils.logger")
local PermissionFloat = require("agentic.ui.permission_float")
local PermissionHighlight = require("agentic.ui.permission_highlight")

--- Highlights of the tool call block of a permission prompt: its footer and
--- the unapproved parts of its shell command.
local NS_PERMISSION_HIGHLIGHT =
    vim.api.nvim_create_namespace("agentic_permission_highlight")

-- Priority order for permission option kinds.
-- Lower number = higher priority (appears first).
local PERMISSION_KIND_PRIORITY = {
    allow_once = 1,
    allow_always = 2,
    reject_once = 3,
    reject_always = 4,
}

--- The session a permission request comes from: the writers of its tool
--- calls, the buffers its option keys bind in, and what to tell it.
--- @class agentic.ui.PermissionManager.Owner
--- @field buf_nrs agentic.ui.ChatWidget.BufNrs The owner's widget buffers
--- @field writer_for fun(tool_call_id: string): agentic.ui.MessageWriter The writer of the buffer that shows one of the owner's tool calls
--- @field show_chat? fun(open: agentic.OpenWin|nil): integer|nil Shows the owner's chat, in the new window `open` opens or else as `ChatWidget:reveal`, and returns its window, or nil when none shows it. Called by the open keys, which are bound while a request's float is on a fallback host
--- @field title_for? fun(anchor_bufnr: integer): string|nil The float's title while it is on a fallback host; nil for none

--- The prompts of permission requests: one at a time, in a float with the
--- option keys. The decision itself is the permission extension's, which
--- asks only about the calls it leaves undecided.
--- @class agentic.ui.PermissionManager
--- @field message_writer agentic.ui.MessageWriter The chat's writer: the float's fallback host
--- @field owner agentic.ui.PermissionManager.Owner The owner of a request added without one: the session of `message_writer`
--- @field queue { [1]: string, [2]: agentic.RequestPermission, [3]: fun(option_id: string|nil), [4]: agentic.ui.PermissionManager.Owner }[] Pending requests: tool call id, request, callback, owner
--- @field current_request? agentic.ui.PermissionManager.PermissionRequest Currently displayed request
--- @field _keymap_restores fun()[] One per option or open key bound on a buffer, in binding order. Each unbinds its key and puts back the map it shadowed
--- @field _layout_autocmd? integer Autocmd re-placing the float and its keys on layout changes while a request is shown
--- @field permission_float agentic.ui.PermissionFloat
local PermissionManager = {}
PermissionManager.__index = PermissionManager

--- @param message_writer agentic.ui.MessageWriter
--- @param owner agentic.ui.PermissionManager.Owner|nil Nil for an owner whose only buffer is that of `message_writer`, which writes all its tool calls
--- @return agentic.ui.PermissionManager
function PermissionManager:new(message_writer, owner)
    owner = owner
        or {
            buf_nrs = { agent = message_writer.bufnr },
            writer_for = function()
                return message_writer
            end,
        }
    local instance = setmetatable({
        message_writer = message_writer,
        owner = owner,
        permission_float = PermissionFloat:new(message_writer, owner.buf_nrs),
        queue = {},
        current_request = nil,
        _keymap_restores = {},
    }, self)

    return instance
end

--- The MessageWriter of the buffer that shows a tool call of `owner`.
--- @param owner agentic.ui.PermissionManager.Owner|nil Nil for `self.owner`
--- @param tool_call_id string
--- @return agentic.ui.MessageWriter
function PermissionManager:_writer(owner, tool_call_id)
    return (owner or self.owner).writer_for(tool_call_id)
end

--- Add a permission request to the queue of prompts, shown one at a time.
--- @param request agentic.RequestPermission
--- @param callback fun(option_id: string|nil)
--- @param owner agentic.ui.PermissionManager.Owner|nil The session the request comes from; nil for `self.owner`
--- @return boolean queued False when the request names no tool call
function PermissionManager:add_request(request, callback, owner)
    if not request.toolCall or not request.toolCall.toolCallId then
        Logger.debug(
            "PermissionManager: Invalid request - missing toolCall.toolCallId"
        )
        return false
    end

    owner = owner or self.owner
    local toolCallId = request.toolCall.toolCallId
    table.insert(self.queue, { toolCallId, request, callback, owner })

    if not self.current_request then
        self:_process_next()
    end
    return true
end

function PermissionManager:_process_next()
    if #self.queue == 0 then
        return
    end

    local item = table.remove(self.queue, 1)
    local toolCallId = item[1]
    local request = item[2]
    local callback = item[3]
    local owner = item[4]
    local sorted_options = self._sort_permission_options(request.options)
    local writer = self:_writer(owner, toolCallId)

    local option_mapping = self.permission_float:open(
        sorted_options,
        writer.bufnr,
        self:_anchor_title(owner, writer.bufnr)
    )
    self:_apply_unapproved_highlight(request, owner)

    ---@class agentic.ui.PermissionManager.PermissionRequest
    ---@field writer agentic.ui.MessageWriter The writer of the tool call's buffer
    ---@field owner agentic.ui.PermissionManager.Owner
    self.current_request = {
        toolCallId = toolCallId,
        request = request,
        callback = callback,
        option_mapping = option_mapping,
        writer = writer,
        owner = owner,
    }

    writer:hold_tool_call(toolCallId, true)
    self:_watch_layout()
    self:_sync_keymaps()
end

--- Show the chat of the current request's owner with its `show_chat`, from
--- the previous window when the float is current, and follow in the window
--- that shows it. Leaves the request pending.
--- @param open agentic.OpenWin|nil Opens a new window for the chat; nil shows it as `ChatWidget:reveal`
function PermissionManager:_show_chat(open)
    local request = self.current_request
    if not request or not request.owner.show_chat then
        return
    end
    if vim.api.nvim_get_current_buf() == self.permission_float:get_bufnr() then
        vim.cmd.wincmd("p")
    end
    self:_sync_anchor()
    local winid = request.owner.show_chat(open)
    if winid then
        request.writer:follow_in(winid)
    end
end

--- Move the current request to the writer `owner.writer_for` gives for its
--- tool call now. The hold and the float's anchor move with it. A no-op while the writer is
--- the same.
function PermissionManager:_sync_anchor()
    local request = self.current_request --[[@as agentic.ui.PermissionManager.PermissionRequest]]
    local writer = self:_writer(request.owner, request.toolCallId)
    if writer == request.writer then
        return
    end
    request.writer:release_hold()
    request.writer = writer
    writer:hold_tool_call(request.toolCallId, true)
    self.permission_float:set_anchor(
        writer.bufnr,
        self:_anchor_title(request.owner, writer.bufnr)
    )
end

--- `owner.title_for` of an anchor buffer, nil without `title_for`.
--- @param owner agentic.ui.PermissionManager.Owner
--- @param bufnr integer
--- @return string|nil
function PermissionManager:_anchor_title(owner, bufnr)
    return owner.title_for and owner.title_for(bufnr)
end

--- Highlight the tool call block of a permission prompt while it is shown:
--- its footer, and for an execute call the ranges of the request's causes
--- in its command.
--- @param request agentic.RequestPermission
--- @param owner agentic.ui.PermissionManager.Owner
function PermissionManager:_apply_unapproved_highlight(request, owner)
    if not Config.permissions.highlight_unapproved then
        return
    end
    local tool_call = request.toolCall
    local command = tool_call.rawInput and tool_call.rawInput.command
    if
        ToolKind.normalise(tool_call.kind) ~= "execute"
        or type(command) ~= "string"
    then
        command = nil
    end
    local writer = self:_writer(owner, tool_call.toolCallId)
    local tracker = writer.tool_call_blocks[tool_call.toolCallId]
    if not tracker or not writer.bufnr then
        return
    end
    local ranges = vim.iter(request.causes or {})
        :map(function(cause)
            return cause.range
        end)
        :totable()
    PermissionHighlight.apply(
        writer.bufnr,
        NS_PERMISSION_HIGHLIGHT,
        tracker,
        command,
        ranges
    )
end

--- Clear the unapproved-command highlight from the buffer owning the current
--- request's tool call, or from the chat when there is no current request.
function PermissionManager:_clear_unapproved_highlight()
    local writer = self.current_request and self.current_request.writer
        or self.message_writer
    if writer.bufnr then
        PermissionHighlight.clear(writer.bufnr, NS_PERMISSION_HIGHLIGHT)
    end
end

--- @param options agentic.PermissionOption[]
--- @return agentic.PermissionOption[]
function PermissionManager._sort_permission_options(options)
    local sorted = {}
    for _, option in ipairs(options) do
        table.insert(sorted, option)
    end

    table.sort(sorted, function(a, b)
        local priority_a = PERMISSION_KIND_PRIORITY[a.kind] or 999
        local priority_b = PERMISSION_KIND_PRIORITY[b.kind] or 999
        return priority_a < priority_b
    end)

    return sorted
end

--- Complete the current request and process next in queue
--- @param option_id string|nil
function PermissionManager:_complete_request(option_id)
    local current = self.current_request
    if not current then
        return
    end

    self.permission_float:close()
    self:_clear_unapproved_highlight()

    self:_release_request()
    current.callback(option_id)

    self.current_request = nil
    self:_process_next()
end

--- Resolve a request unanswered: call its callback with nil.
--- @param callback fun(option_id: string|nil)
local function cancel_one(callback)
    local ok, err = pcall(callback, nil)
    if not ok then
        Logger.notify(
            "Permission callback error during cancel: " .. tostring(err),
            vim.log.levels.ERROR
        )
    end
end

--- Resolve the queued requests of `owner` unanswered, and keep the others
--- queued.
--- @param owner agentic.ui.PermissionManager.Owner|nil Nil for every owner
function PermissionManager:_cancel_queued(owner)
    local kept = {}
    for _, item in ipairs(self.queue) do
        if owner == nil or item[4] == owner then
            cancel_one(item[3])
        else
            table.insert(kept, item)
        end
    end
    self.queue = kept
end

--- Close the shown prompt when it is one of `owner`'s requests, and resolve
--- the open and queued requests of `owner` with nil. The requests of other
--- owners stay, and the next of them shows.
--- @param owner agentic.ui.PermissionManager.Owner|nil Nil for every owner
function PermissionManager:cancel_requests(owner)
    local current = self.current_request
    local cancels_current = current and (owner == nil or current.owner == owner)
    if cancels_current then
        self.permission_float:close()
        self:_clear_unapproved_highlight()
        self:_release_request()
    end
    -- The queue first and the shown request last: a callback that adds a
    -- request must find it queued, not shown and then cancelled.
    self:_cancel_queued(owner)
    if current and cancels_current then
        cancel_one(current.callback)
        self.current_request = nil
        self:_process_next()
    end
end

--- Reject the current request and cancel the queued requests of its owner;
--- then show the next request of another owner.
--- Unlike `cancel_requests`, sends reject_once (not cancelled) for the current
--- request so the provider sees an active rejection and can adapt its approach.
function PermissionManager:reject_and_cancel_remaining()
    local current = self.current_request
    if not current then
        return
    end

    local reject_option_id
    for _, option in ipairs(current.request.options) do
        if ToolKind.normalise(option.kind) == "reject_once" then
            reject_option_id = option.optionId
            break
        end
    end

    self.permission_float:close()
    self:_clear_unapproved_highlight()
    self:_release_request()
    self:_cancel_queued(current.owner)

    local ok, err = pcall(current.callback, reject_option_id)
    if not ok then
        Logger.debug("Permission callback error during reject:", err)
    end
    self.current_request = nil
    self:_process_next()
end

--- Remove permission request for a specific tool call ID (e.g., when tool call fails)
--- @param toolCallId string
function PermissionManager:remove_request_by_tool_call_id(toolCallId)
    self.queue = vim.tbl_filter(function(item)
        return item[1] ~= toolCallId
    end, self.queue)

    if
        self.current_request
        and self.current_request.toolCallId == toolCallId
    then
        self:_complete_request(nil)
    end
end

--- Bind the current request's option keys on the buffers of `self.owner` (the
--- float's fallback chat) and of the request's owner, the float's buffer and
--- the buffer owning the request's tool call while its float shows, and
--- unbind them otherwise.
--- While the float is on a fallback host, the open keys
--- (`PermissionFloat.open_keys`) are bound there too. A key shadows any
--- buffer-local map of the same lhs until unbound.
function PermissionManager:_sync_keymaps()
    self:_remove_keymaps()

    local option_mapping = self.current_request
        and self.current_request.option_mapping
    local host = self.permission_float:get_host()
    if not option_mapping or not host then
        return
    end

    local request = self.current_request --[[@as agentic.ui.PermissionManager.PermissionRequest]]
    local candidates = vim.tbl_values(self.owner.buf_nrs)
    vim.list_extend(candidates, vim.tbl_values(request.owner.buf_nrs))
    vim.list_extend(
        candidates,
        { request.writer.bufnr, self.permission_float:get_bufnr() }
    )
    --- @type integer[]
    local bufnrs = {}
    for _, bufnr in ipairs(candidates) do
        if not vim.list_contains(bufnrs, bufnr) then
            table.insert(bufnrs, bufnr)
        end
    end

    for lhs, option_id in pairs(option_mapping) do
        local callback
        if option_id == "__reject_all__" then
            callback = function()
                self:reject_and_cancel_remaining()
            end
        else
            callback = function()
                self:_complete_request(option_id)
            end
        end

        self:_shadow_keymap(bufnrs, lhs, callback, {
            desc = "Select permission option " .. option_id,
        })
    end

    if host ~= "anchor" and request.owner.show_chat then
        for _, key in ipairs(PermissionFloat.open_keys()) do
            self:_shadow_keymap(bufnrs, key.lhs, function()
                self:_show_chat(key.open)
            end, {
                desc = "Open the buffer asking permission: " .. key.name,
            })
        end
    end
end

--- Shadow `lhs` in normal mode on each valid buffer of `bufnrs`, keeping the
--- restores in `_keymap_restores`.
--- @param bufnrs integer[]
--- @param lhs string
--- @param callback fun()
--- @param opts vim.keymap.set.Opts
function PermissionManager:_shadow_keymap(bufnrs, lhs, callback, opts)
    for _, bufnr in ipairs(bufnrs) do
        if vim.api.nvim_buf_is_valid(bufnr) then
            table.insert(
                self._keymap_restores,
                BufHelpers.shadow_keymap(bufnr, "n", lhs, callback, opts)
            )
        end
    end
end

--- Unbind the option keys and put back the maps they shadowed.
function PermissionManager:_remove_keymaps()
    -- LIFO, so overlapping shadows unwind correctly.
    for i = #self._keymap_restores, 1, -1 do
        self._keymap_restores[i]()
    end
    self._keymap_restores = {}
end

--- Place the current request's float for the current layout, and bind its
--- keys to match. A no-op with no request shown.
function PermissionManager:refresh_float()
    if not self.current_request then
        return
    end
    self:_sync_anchor()
    self.permission_float:place()
    self:_sync_keymaps()
end

--- Keep the float and its option keys in step with the layout for as long as
--- a request is shown: across tabpage switches, a window closing (the
--- float's anchor, or the float itself), and the anchor buffer entering a
--- window.
function PermissionManager:_watch_layout()
    if self._layout_autocmd then
        return
    end
    self._layout_autocmd = vim.api.nvim_create_autocmd(
        { "TabEnter", "WinClosed", "BufWinEnter" },
        {
            callback = function()
                -- WinClosed runs while the window is still open.
                vim.schedule(function()
                    self:refresh_float()
                end)
            end,
        }
    )
end

--- Unbind the option keys, stop following the layout, and end the holds of
--- the request being resolved.
function PermissionManager:_release_request()
    self:_remove_keymaps()
    if self._layout_autocmd then
        pcall(vim.api.nvim_del_autocmd, self._layout_autocmd)
        self._layout_autocmd = nil
    end
    local request = self.current_request
    if not request then
        return
    end
    request.writer:release_hold()
end

return PermissionManager
