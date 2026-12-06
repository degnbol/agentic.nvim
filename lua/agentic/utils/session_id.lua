--- @class agentic.utils.SessionId
local M = {}

--- A new pi session id: 8 random hex digits, short enough to type. It is
--- unique only by chance; nothing checks that pi has no session by it.
--- @return string id
function M.new()
    return vim.text.hexencode(assert(vim.uv.random(4))):lower()
end

return M
