--- Names of session buffers: `agentic://<key>[/<part>]`.
--- @class agentic.BufferNames
local BufferNames = {}

local SCHEME = "agentic://"

--- The panels below a chat, each a `part` of a name.
--- @type agentic.ui.ChatWidget.StackPanel[]
BufferNames.PANELS = {
    "agents",
    "todos",
    "code",
    "files",
    "diagnostics",
    "activity",
    "info",
    "input",
}

--- @class agentic.BufferNames.Parts
--- @field key string The chat id (`ChatHistory.chat_id`)
--- @field part? string A `PANELS` value

--- The name of the buffer `parts` stand for.
--- @param parts agentic.BufferNames.Parts No `part` for a chat
--- @return string name
function BufferNames.format(parts)
    local name = SCHEME .. parts.key
    if parts.part then
        name = name .. "/" .. parts.part
    end
    return name
end

--- Parts of a name `format` makes.
--- @param name string
--- @return agentic.BufferNames.Parts|nil parts Nil for any other name
function BufferNames.parse(name)
    if not vim.startswith(name, SCHEME) then
        return nil
    end
    local segments = vim.split(name:sub(#SCHEME + 1), "/", { plain = true })
    if vim.list_contains(segments, "") then
        return nil
    end
    local key, part = unpack(segments)
    if #segments == 1 then
        return { key = key }
    elseif #segments == 2 and vim.list_contains(BufferNames.PANELS, part) then
        return { key = key, part = part }
    end
    return nil
end

return BufferNames
