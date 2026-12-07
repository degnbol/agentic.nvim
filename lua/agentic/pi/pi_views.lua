local PiToolCalls = require("agentic.pi.pi_tool_calls")

--- The host side of the `views` pi extension: parse its view pushes, list
--- known view ids, and build the view command. Protocol:
--- `pi/views/protocol.ts`.
--- @class agentic.pi.PiViews
local M = {}

--- Prefix of the setWidget key of a view. The view id follows it.
local KEY_PREFIX = "agentic-view:"

--- One change to a view. `reset` empties it. `add` and `remove` change its
--- members, which are tool calls. `row` sets `key` to `value` in the data
--- the view reduces from events other than its members.
--- @class agentic.pi.PiViews.Delta
--- @field type "reset"|"add"|"remove"|"row"
--- @field toolCallId? string With `add` and `remove`
--- @field key? string With `row`
--- @field value? any With `row`

--- The string field each delta type needs, `true` for none.
--- @type table<string, string|true>
local DELTA_FIELD = {
    reset = true,
    add = "toolCallId",
    remove = "toolCallId",
    row = "key",
}

--- A view push of the extension: the view id and its deltas.
--- @class agentic.pi.PiViews.Push
--- @field id string
--- @field deltas? agentic.pi.PiViews.Delta[] Nil when the view closed or the push is malformed
--- @field error? string Why the push is malformed: a line that is not a valid delta

--- The view push an extension UI request carries.
--- @param request table An `extension_ui_request`
--- @return agentic.pi.PiViews.Push|nil push Nil for any other request
function M.parse(request)
    local key = request.widgetKey
    if
        request.method ~= "setWidget"
        or type(key) ~= "string"
        or not vim.startswith(key, KEY_PREFIX)
    then
        return nil
    end
    --- @type agentic.pi.PiViews.Push
    local push = { id = key:sub(#KEY_PREFIX + 1) }
    local lines = request.widgetLines
    if lines == nil then
        return push
    end
    if type(lines) ~= "table" then
        push.error = "widgetLines is no list"
        return push
    end
    local deltas = {}
    for _, line in ipairs(lines) do
        local ok, delta = pcall(vim.json.decode, line)
        local field = ok and type(delta) == "table" and DELTA_FIELD[delta.type]
        if not field or (field ~= true and type(delta[field]) ~= "string") then
            push.error = "not a valid delta: " .. tostring(line)
            return push
        end
        table.insert(deltas, delta)
    end
    push.deltas = deltas
    return push
end

--- Known view ids: `failed`, and `tool:<name>` for each tool
--- `PiToolCalls.tool_names` lists.
--- Not exhaustive: `tool:<name>` takes any tool name. The ids pi takes are
--- defined by `resolveView` in `pi/views/registry.ts`.
--- @return string[] ids
function M.ids()
    local ids = { "failed" }
    for _, name in ipairs(PiToolCalls.tool_names()) do
        table.insert(ids, "tool:" .. name)
    end
    return ids
end

--- The prompt text that runs the view command.
--- @param action "open"|"close"
--- @param id string The view id, e.g. `tool:bash`
--- @return string text
function M.command(action, id)
    return "/view " .. action .. " " .. id
end

return M
