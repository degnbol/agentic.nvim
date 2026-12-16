--- Unified diff text, as `diff -u` and `git diff` write it.
--- @class agentic.utils.UnifiedDiff
local M = {}

--- One hunk of a unified diff.
--- @class agentic.utils.UnifiedDiff.Hunk
--- @field old_lines string[] Context and removed lines, without their prefix
--- @field new_lines string[] Context and added lines, without their prefix
--- @field old_start? integer Line of the first old line in the file before the change; for no old line, the line the new lines go before
--- @field new_start? integer Line of the first new line in the file after the change; for no new line, the line after the removed lines

--- The start of one side of a hunk header, as `Hunk` holds it: a side of
--- count 0 is written as the line before it.
--- @param start string
--- @param count string Empty when the header gives none, which means 1
--- @return integer start
--- @return integer count
local function side(start, count)
    local n = tonumber(count) or 1
    return tonumber(start) + (n == 0 and 1 or 0), n
end

--- The hunks of a unified diff, in order. A hunk's line counts decide where
--- it ends, so a removed line that starts with `--` is not read as a header.
--- @param text string
--- @return agentic.utils.UnifiedDiff.Hunk[] hunks
function M.hunks(text)
    local hunks = {} --- @type agentic.utils.UnifiedDiff.Hunk[]
    local hunk --- @type agentic.utils.UnifiedDiff.Hunk|nil
    local old_left, new_left = 0, 0
    for _, line in ipairs(vim.split(text, "\n", { plain = true })) do
        local prefix, rest = line:sub(1, 1), line:sub(2)
        -- An empty line is a context line whose space was trimmed.
        local is_body = prefix == " "
            or prefix == ""
            or prefix == "-"
            or prefix == "+"
        if hunk and (old_left > 0 or new_left > 0) and is_body then
            if prefix ~= "+" then
                table.insert(hunk.old_lines, rest)
                old_left = old_left - 1
            end
            if prefix ~= "-" then
                table.insert(hunk.new_lines, rest)
                new_left = new_left - 1
            end
        elseif prefix ~= "\\" then
            local old_start, old_count, new_start, new_count =
                line:match("^@@ %-(%d+),?(%d*) %+(%d+),?(%d*) @@")
            if old_start then
                hunk = { old_lines = {}, new_lines = {} }
                hunk.old_start, old_left = side(old_start, old_count)
                hunk.new_start, new_left = side(new_start, new_count)
                table.insert(hunks, hunk)
            end
        end
    end
    return hunks
end

return M
