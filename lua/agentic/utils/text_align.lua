--- Positions in one text mapped onto another text that differs by edits,
--- such as a formatter's layout of it.
--- @class agentic.utils.TextAlign
local M = {}

--- `text` as one line per byte, each the byte's decimal value, so that a
--- line diff aligns the bytes.
--- @param text string
--- @return string
local function byte_lines(text)
    return (
        text:gsub(".", function(char)
            return char:byte() .. "\n"
        end)
    )
end

--- The target span of each byte of `source`, from a diff of the bytes. An
--- unchanged byte spans its target byte. A changed byte spans the target
--- bytes of its hunk, cut at the line breaks in them: its start comes after
--- the last line break, its end before the first, so that a range never
--- reaches over a line break that the target inserted.
--- @param source string
--- @param target string
--- @return table<integer, integer> starts 0-indexed source byte -> 0-indexed target byte
--- @return table<integer, integer> ends 0-indexed source byte -> 0-indexed target byte, exclusive
local function byte_spans(source, target)
    local hunks = vim.text.diff(byte_lines(source), byte_lines(target), {
        result_type = "indices",
    }) --[[@as integer[][] ]]
    local starts, ends = {}, {}
    local i, j = 0, 0

    --- Map the source bytes up to `stop` one to one.
    --- @param stop integer 0-indexed, exclusive
    local function unchanged_until(stop)
        while i < stop do
            starts[i], ends[i] = j, j + 1
            i, j = i + 1, j + 1
        end
    end

    for _, hunk in ipairs(hunks) do
        local source_start, source_count, target_start, target_count =
            unpack(hunk)
        -- A hunk with a count of zero names the line before the change.
        unchanged_until(source_count > 0 and source_start - 1 or source_start)
        local first = target_count > 0 and target_start - 1 or target_start
        local changed = target:sub(first + 1, first + target_count)
        local after_last_break = changed:match(".*\n()")
        local first_break = changed:find("\n", 1, true)
        local start = after_last_break and first + after_last_break - 1 or first
        local stop = first_break and first + first_break - 1
            or first + target_count
        for _ = 1, source_count do
            starts[i], ends[i] = start, stop
            i = i + 1
        end
        j = first + target_count
    end
    unchanged_until(#source)
    return starts, ends
end

--- The byte range of one character of `text` at byte `at`: the character
--- that starts there, else the one that ends there, skipping a line break.
--- Empty when neither is a character other than a line break.
--- @param text string
--- @param at integer 0-indexed byte
--- @return integer[] range `{ start, end }` 0-indexed, end exclusive
local function one_cell(text, at)
    if at < #text and text:sub(at + 1, at + 1) ~= "\n" then
        return { at, at + 1 + vim.str_utf_end(text, at + 1) }
    end
    if at > 0 and text:sub(at, at) ~= "\n" then
        return { at - 1 + vim.str_utf_start(text, at), at }
    end
    return { at, at }
end

--- Map byte ranges of `source` onto `target`. Unchanged bytes map one to
--- one. A range's start maps through its first byte and its end through its
--- last byte; in a changed run they move out to the edges of the run's
--- target text, but not over a line break in it. A range clamps to
--- `source`. A range that maps to no byte covers one character next to
--- where it lands.
--- @param source string
--- @param target string
--- @param ranges integer[][] Each `{ start, end }` in 0-indexed bytes of `source`, end exclusive
--- @return integer[][] ranges Each `{ start, end }` in 0-indexed bytes of `target`, end exclusive, in the order of `ranges`
function M.map_ranges(source, target, ranges)
    local starts, ends = byte_spans(source, target)
    return vim.tbl_map(function(range)
        local first = math.min(math.max(range[1], 0), #source)
        local stop = math.min(math.max(range[2], first), #source)
        local mapped_first = first < #source and starts[first] or #target
        local mapped_stop = stop > first and ends[stop - 1] or mapped_first
        if mapped_stop <= mapped_first then
            return one_cell(target, mapped_first)
        end
        return { mapped_first, mapped_stop }
    end, ranges)
end

return M
