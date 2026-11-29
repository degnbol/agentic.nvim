local PiToolCalls = require("agentic.pi.pi_tool_calls")

--- Permission requests from the `agentic.ts` pi extension, which asks about
--- every tool call through an extension `select` dialog.
--- @class agentic.pi.PiPermission
local M = {}

--- Prefix of the dialog title. The JSON of the call follows it.
M.TITLE_PREFIX = "agentic-permission:"

--- The dialog's options, in the order the extension offers them.
M.OPTION_IDS = { "allow_once", "allow_always", "reject_once", "reject_always" }

--- @type table<string, string>
local OPTION_NAMES = {
    allow_once = "Allow once",
    allow_always = "Allow always",
    reject_once = "Reject once",
    reject_always = "Reject always",
}

--- A tool call the extension asks about.
--- @class agentic.pi.PiPermission.Call
--- @field agentId string The pi session id of the agent that makes the call
--- @field toolCallId string
--- @field toolName string
--- @field input table The call's arguments after pi's normalisation
--- @field cwd? string Absolute directory pi's tools run the call in (`ctx.cwd`)
--- @field safeguard? agentic.acp.Safeguard

--- The call an extension UI request asks permission for.
--- @param request table An `extension_ui_request`
--- @return agentic.pi.PiPermission.Call|nil call Nil for any other request
function M.parse(request)
    local title = request.title
    if
        request.method ~= "select"
        or type(title) ~= "string"
        or title:sub(1, #M.TITLE_PREFIX) ~= M.TITLE_PREFIX
    then
        return nil
    end
    local ok, call = pcall(vim.json.decode, title:sub(#M.TITLE_PREFIX + 1))
    if not ok or type(call) ~= "table" or type(call.toolCallId) ~= "string" then
        return nil
    end
    if type(call.input) ~= "table" then
        call.input = {}
    end
    if type(call.cwd) ~= "string" then
        call.cwd = nil
    end
    return call
end

--- The permission request for `call`, with its `path` resolved against the
--- call's `cwd`.
--- @param session_id string
--- @param call agentic.pi.PiPermission.Call
--- @param session_cwd string Absolute working directory of the session, for a call that names no `cwd`
--- @return agentic.acp.RequestPermission
function M.to_request(session_id, call, session_cwd)
    local cwd = call.cwd or session_cwd
    local input = vim.deepcopy(call.input)
    if type(input.path) == "string" then
        input.path = PiToolCalls.resolve_path(input.path, cwd)
    end
    --- @type agentic.acp.PermissionOption[]
    local options = {}
    for _, id in ipairs(M.OPTION_IDS) do
        table.insert(
            options,
            { optionId = id, name = OPTION_NAMES[id], kind = id }
        )
    end
    --- @type agentic.acp.RequestPermission
    local request = {
        sessionId = session_id,
        toolCall = {
            toolCallId = call.toolCallId,
            kind = PiToolCalls.kind(call.toolName),
            rawInput = input,
        },
        options = options,
        safeguard = call.safeguard,
        cwd = cwd,
    }
    return request
end

--- The dialog response for the option the user chose.
--- @param option_id string|nil Nil when the request was cancelled
--- @return table response
function M.to_response(option_id)
    if option_id then
        return { value = option_id }
    end
    return { cancelled = true }
end

return M
