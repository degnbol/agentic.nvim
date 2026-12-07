--- Canonical form of a tool kind.
local M = {}

--- Normalise a kind value: strip whitespace, lowercase.
---
--- Use at every kind comparison or table lookup: the kind tables are keyed
--- lowercase, and a raw `kind` can hold another case (`WebSearch`).
--- `nil` normalises to the empty string, which matches no kind, so callers need
--- no nil check of their own.
--- @param kind string|nil
--- @return string
function M.normalise(kind)
    if not kind then
        return ""
    end
    return vim.trim(kind):lower()
end

--- The base kind vocabulary, taken from the Agent Client Protocol schema.
---
--- Membership separates a base kind from one minted on top of it
--- (`websearch`). Key through `normalise`.
--- @type table<string, boolean>
M.PROTOCOL_KINDS = {
    read = true,
    edit = true,
    delete = true,
    move = true,
    search = true,
    execute = true,
    think = true,
    fetch = true,
    other = true,
    create = true,
    write = true,
}

return M
