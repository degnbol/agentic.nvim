local PiToolCalls = require("agentic.pi.pi_tool_calls")

--- The records and prompts of the permission extension (`pi/permissions/`),
--- which decides every tool call. Before a prompt it appends a request
--- record (`pi.appendEntry`), then asks with a `select` dialog whose options
--- are `LABELS`. Each call gets one decision record.
--- @class agentic.pi.PiPermission
local M = {}

--- The custom entry type of a request record (`REQUEST_ENTRY` in
--- `pi/permissions/records.ts`).
M.REQUEST_ENTRY = "agentic-permission-request"

--- The custom entry type of a decision record (`DECISION_ENTRY` in
--- `pi/permissions/records.ts`).
M.DECISION_ENTRY = "agentic-permission"

--- The command that the permission extension registers.
M.COMMAND = "grant"

--- The dialog's option per answer, in the order the extension offers them.
M.OPTION_IDS = { "allow_once", "allow_always", "reject_once", "reject_always" }

--- The prompt's option labels, by answer (`LABELS` in `pi/permissions/index.ts`).
--- @type table<string, string>
M.LABELS = {
    allow_once = "Allow once",
    allow_always = "Allow always",
    reject_once = "Reject once",
    reject_always = "Reject always",
}

--- A request record: why the extension asks about a tool call.
--- @class agentic.pi.PiPermission.Request
--- @field toolCallId string
--- @field toolName string
--- @field input table The input the prompt asks about
--- @field cwd string Absolute directory pi's tools run the call in
--- @field causes agentic.PermissionCause[]
--- @field citedRule? string The rule that Claude Code's auto mode classifier cites for a flag

--- A decision record: the final outcome of a tool call's permission.
--- @class agentic.pi.PiPermission.Decision
--- @field toolCallId string
--- @field allow boolean
--- @field causes agentic.PermissionCause[]
--- @field input table
--- @field readOnly boolean
--- @field leaves agentic.ShellLeaf[]
--- @field effects agentic.FileEffect[]

--- Whether an extension UI request is the prompt of a request record: a
--- `select` with the extension's options, after a request record.
--- @param request table An `extension_ui_request`
--- @param record agentic.pi.PiPermission.Request|nil The session's last request record not yet paired
--- @return boolean
function M.is_prompt(request, record)
    if record == nil or request.method ~= "select" then
        return false
    end
    local labels = vim.tbl_map(function(id)
        return M.LABELS[id]
    end, M.OPTION_IDS)
    return vim.deep_equal(request.options, labels)
end

--- The permission request of a request record, with its `path` resolved
--- against the call's `cwd`.
--- @param session_id string
--- @param record agentic.pi.PiPermission.Request
--- @return agentic.RequestPermission
function M.to_request(session_id, record)
    local input = vim.deepcopy(record.input)
    if type(input.path) == "string" then
        input.path = PiToolCalls.resolve_path(input.path, record.cwd)
    end
    --- @type agentic.PermissionOption[]
    local options = {}
    for _, id in ipairs(M.OPTION_IDS) do
        table.insert(options, { optionId = id, name = M.LABELS[id], kind = id })
    end
    --- @type agentic.RequestPermission
    local request = {
        sessionId = session_id,
        toolCall = {
            toolCallId = record.toolCallId,
            kind = PiToolCalls.kind(record.toolName),
            rawInput = input,
        },
        options = options,
        causes = record.causes,
        cwd = record.cwd,
    }
    return request
end

--- The dialog response for the option the user chose.
--- @param option_id string|nil Nil when the request was cancelled
--- @return table response
function M.to_response(option_id)
    local label = option_id and M.LABELS[option_id]
    if label then
        return { value = label }
    end
    return { cancelled = true }
end

--- What a decision record found in a shell call, or nil for a call that is
--- not one.
--- @param record agentic.pi.PiPermission.Decision
--- @return agentic.ShellFacts|nil
function M.shell_facts(record)
    if type(record.input.command) ~= "string" then
        return nil
    end
    --- @type agentic.ShellFacts
    local facts = {
        read_only = record.readOnly,
        leaves = record.leaves,
        effects = record.effects,
    }
    return facts
end

return M
