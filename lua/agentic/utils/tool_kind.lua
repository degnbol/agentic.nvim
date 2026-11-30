--- Canonical form of a tool kind.
local M = {}

--- Normalise a kind value: strip whitespace, lowercase.
---
--- Use at every kind comparison or table lookup: the base vocabulary
--- (`PROTOCOL_KINDS`) is lowercase, but kinds minted on top of it are
--- CamelCase (`SubAgent`, `WebSearch`), so a raw `kind` is only comparable
--- once it has been through here.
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

--- The base kind vocabulary, taken from the Agent Client Protocol schema —
--- the values `PiToolCalls.kind` assigns, as against the CamelCase ones
--- minted on top.
---
--- Membership separates a base kind from a minted one. Key through
--- `normalise`.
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
    switch_mode = true,
}

return M
