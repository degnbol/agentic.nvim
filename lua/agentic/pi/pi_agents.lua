--- Agent operations from the `agents.ts` pi extension, which asks the host
--- to spawn, message and stop agents, and to send reports, through an
--- extension `input` dialog, and the notes the host delivers to an agent.
--- @class agentic.pi.PiAgents
local M = {}

--- Prefix of the dialog title. The JSON of the operation follows it.
M.TITLE_PREFIX = "agentic-agent:"

--- The extension command that takes a note.
M.NOTE_COMMAND = "agent-message"

--- An operation on agents.
--- - `spawn`: start a new agent on `prompt`
--- - `send`: send `text` to the agent with pi session id `to`
--- - `stop`: abort the run of the agent with pi session id `id`
--- - `report`: send `text` to the requesting agent's parent as its report
--- @class agentic.pi.PiAgents.Op
--- @field op "spawn"|"send"|"stop"|"report"
--- @field prompt? string With `spawn`
--- @field to? string With `send`
--- @field text? string With `send` and `report`
--- @field id? string With `stop`

--- A note from one agent to another.
--- @class agentic.pi.PiAgents.Note
--- @field customType "agent-message"|"agent-report"
--- @field text string
--- @field from string The sending agent's pi session id

--- The string fields each operation needs.
--- @type table<string, string[]>
local OP_FIELDS = {
    spawn = { "prompt" },
    send = { "to", "text" },
    stop = { "id" },
    report = { "text" },
}

--- The operation an extension UI request asks the host to run.
--- @param request table An `extension_ui_request`
--- @return agentic.pi.PiAgents.Op|nil op Nil for any other request, and for an operation with a missing field
function M.parse(request)
    local title = request.title
    if
        request.method ~= "input"
        or type(title) ~= "string"
        or title:sub(1, #M.TITLE_PREFIX) ~= M.TITLE_PREFIX
    then
        return nil
    end
    local ok, op = pcall(vim.json.decode, title:sub(#M.TITLE_PREFIX + 1))
    local fields = ok and type(op) == "table" and OP_FIELDS[op.op]
    if not fields then
        return nil
    end
    for _, field in ipairs(fields) do
        if type(op[field]) ~= "string" then
            return nil
        end
    end
    return op
end

--- The dialog response that carries the host's reply.
--- @param reply table|nil `{ id? }`
--- @param err string|nil Why the operation failed; takes precedence over `reply`
--- @return table response
function M.to_response(reply, err)
    local value = err and { error = err } or reply
    if not value or vim.tbl_isempty(value) then
        value = vim.empty_dict()
    end
    return { value = vim.json.encode(value) }
end

--- A short form of a pi session id for display: its last 8 characters. pi
--- session ids are UUIDv7, whose first 12 hex digits are a millisecond
--- timestamp, so their starts collide for agents spawned close in time.
--- @param id string A pi session id
--- @return string short_id
function M.short_id(id)
    return id:sub(-8)
end

--- The prompt text that runs the note command with `note`.
--- @param note agentic.pi.PiAgents.Note
--- @return string text
function M.note_command(note)
    return "/" .. M.NOTE_COMMAND .. " " .. vim.json.encode(note)
end

return M
