--- Agent operations from the `agents.ts` pi extension, which asks the host
--- to spawn and stop agents, and to send reports, through an extension
--- `input` dialog, and the notes between agents.
--- @class agentic.pi.PiAgents
local M = {}

--- Prefix of the dialog title. The JSON of the operation follows it.
M.TITLE_PREFIX = "agentic-agent:"

--- The extension command that takes a note.
M.NOTE_COMMAND = "agent-message"

--- The extension command that marks the next prompt as written by an agent:
--- it adds an `agentic-prompt-author` entry and starts no turn.
M.AUTHOR_COMMAND = "agent-author"

--- The extension command (`pi/worktree.ts`) that starts the first turn of a
--- session that moved to another directory: `/worktree-moved <JSON {cwd,
--- branch}>`.
M.MOVED_COMMAND = "worktree-moved"

--- The extension commands that are the host's channels to the agent, not
--- commands for the user.
--- @type table<string, true>
M.HOST_COMMANDS = {
    [M.NOTE_COMMAND] = true,
    [M.AUTHOR_COMMAND] = true,
    [M.MOVED_COMMAND] = true,
}

--- The custom message types of notes (`pi/extensions/agents/`): between
--- agents, the list of other agents in the repository at the first prompt,
--- and the notice that a message this agent sent was not delivered.
--- @type table<string, true>
M.NOTE_TYPES = {
    ["agent-message"] = true,
    ["agent-report"] = true,
    ["agent-peers"] = true,
    ["agent-undelivered"] = true,
}

--- The custom entry type that `AUTHOR_COMMAND` adds: it names the author of
--- the user entry after it (`pi/agents/prompt-author.ts`).
M.PROMPT_AUTHOR_ENTRY = "agentic-prompt-author"

--- An operation on agents.
--- - `spawn`: start a new agent on `prompt`, on `model` and `thinking` if
---   given (pi's `--model` and `--thinking` values)
--- - `stop`: abort the run of the agent with pi session id `id`
--- - `report`: send `text` to the requesting agent's parent as its report
--- - `enter`: move the requesting agent into a worktree of `branch`
--- - `exit`: merge the requesting agent's worktree branch into `base`, then
---   move the agent to `origin` and remove the worktree
--- @class agentic.pi.PiAgents.Op
--- @field op "spawn"|"stop"|"report"|"enter"|"exit"
--- @field prompt? string With `spawn`
--- @field model? string Optional with `spawn`
--- @field thinking? string Optional with `spawn`
--- @field text? string With `report`
--- @field id? string With `stop`
--- @field branch? string With `enter`
--- @field base? string With `exit`: the branch the worktree was made from
--- @field origin? string With `exit`: the directory the agent entered the worktree from

--- A note: from one agent to another, the list of other agents in the
--- repository (`agent-peers`), or the notice that a message to agent `to`
--- was not delivered (`agent-undelivered`). The last two have no sender.
--- @class agentic.pi.PiAgents.Note
--- @field customType "agent-message"|"agent-report"|"agent-peers"|"agent-undelivered"
--- @field text string
--- @field from? string The sending agent's pi session id
--- @field title? string The sending agent's session title
--- @field cwd? string The sending agent's working directory
--- @field to? string With `agent-undelivered`: the receiving agent's pi session id
--- @field reason? string With `agent-undelivered`: why the message was not delivered

--- The string fields each operation needs.
--- @type table<string, string[]>
local OP_FIELDS = {
    spawn = { "prompt" },
    stop = { "id" },
    report = { "text" },
    enter = { "branch" },
    exit = { "base", "origin" },
}

--- The optional string fields of each operation.
--- @type table<string, string[]>
local OP_OPTIONAL_FIELDS = {
    spawn = { "model", "thinking" },
}

--- The operation an extension UI request asks the host to run.
--- @param request table An `extension_ui_request`
--- @return agentic.pi.PiAgents.Op|nil op Nil for any other request, and for an operation with a missing field or a field that is not a string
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
    for _, field in ipairs(OP_OPTIONAL_FIELDS[op.op] or {}) do
        if op[field] ~= nil and type(op[field]) ~= "string" then
            return nil
        end
    end
    return op
end

--- The dialog response that carries the host's reply.
--- @param reply table|nil `{ id? }`, or for `enter` and `exit` `{ cwd, base?, origin? }`
--- @param err string|nil Why the operation failed; takes precedence over `reply`
--- @return table response
function M.to_response(reply, err)
    local value = err and { error = err } or reply
    if not value or vim.tbl_isempty(value) then
        value = vim.empty_dict()
    end
    return { value = vim.json.encode(value) }
end

--- A short form of a pi session id for display: its last 8 characters, the
--- whole of an id this plugin draws. An id pi draws, as for a fork, is a
--- UUIDv7, whose first 12 hex digits are a millisecond timestamp, so the
--- starts of ids made close in time collide.
--- @param id string A pi session id
--- @return string short_id
function M.short_id(id)
    return id:sub(-8)
end

--- The note of a custom message of a type in `NOTE_TYPES`.
--- @param custom_type string The message's `customType`
--- @param details table|nil The message's `details`
--- @return agentic.pi.PiAgents.Note note
function M.note(custom_type, details)
    details = details or {}
    --- @type agentic.pi.PiAgents.Note
    local note = {
        customType = custom_type,
        from = details.from,
        text = details.text,
        title = details.title,
        cwd = details.cwd,
        to = details.to,
        reason = details.reason,
    }
    return note
end

--- The word for the kind of a note: `Report` or `Message`.
--- @param note agentic.pi.PiAgents.Note
--- @return string kind
function M.note_kind(note)
    return note.customType == "agent-report" and "Report" or "Message"
end

--- The prompt text that runs the note command with `note`.
--- @param note agentic.pi.PiAgents.Note
--- @return string text
function M.note_command(note)
    return "/" .. M.NOTE_COMMAND .. " " .. vim.json.encode(note)
end

return M
