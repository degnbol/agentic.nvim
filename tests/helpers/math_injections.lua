--- Fixed markdown_inline injections queries, so tests of which `$` pairs
--- are math do not depend on the queries installed on the machine.
local M = {}

local SKIP_UPPERCASE = [[
((latex_block) @injection.content
  (#not-lua-match? @injection.content "^%$%u")
  (#set! injection.language "latex")
  (#set! injection.include-children))
]]

--- Replace the markdown_inline injections query with one that injects no
--- math starting with `$` and an uppercase letter, such as the span
--- `$HOME or $` in `$HOME or $PATH`.
--- @return fun() restore sets the query back to the runtime files
function M.skip_uppercase_math()
    vim.treesitter.query.set("markdown_inline", "injections", SKIP_UPPERCASE)
    return function()
        vim.treesitter.query.set(
            "markdown_inline",
            "injections",
            nil --[[@as string]]
        )
    end
end

return M
