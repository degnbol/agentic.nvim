--- @class agentic.ui.ToolCallDiff.DiffBlock
--- @field start_line integer First old row's line in the file before the edit; for no old row, the line the new rows go before
--- @field end_line integer
--- @field new_start integer First new row's line in the file after the edit; for no new row, the line after the removed rows
--- @field old_lines string[]
--- @field new_lines string[]
--- @field unmatched? boolean Set when the source lines do not hold the block, so each side is parsed alone

--- @class agentic.ui.ToolCallDiff.ChangedPair
--- @field old_idx integer|nil Original index in old_lines (nil if pure insertion)
--- @field new_idx integer|nil Original index in new_lines (nil if pure deletion)
--- @field old_line string|nil Old line content
--- @field new_line string|nil New line content

--- @class agentic.ui.ToolCallDiff.FilteredLines
--- @field old_lines string[] Filtered old lines (only changed)
--- @field new_lines string[] Filtered new lines (only changed)
--- @field pairs agentic.ui.ToolCallDiff.ChangedPair[] Paired changed lines with indices

--- @class agentic.ui.ToolCallDiff
local M = {}

local TextMatcher = require("agentic.utils.text_matcher")
local FileSystem = require("agentic.utils.file_system")

--- @param lines string[]
--- @return boolean is_empty
function M.is_empty_lines(lines)
    return #lines == 0 or (#lines == 1 and lines[1] == "")
end

--- `lines` as the text of a line diff: every line ends in a newline, so a
--- change on the last line diffs like one on any other.
--- @param lines string[]
--- @return string
local function diff_text(lines)
    return #lines == 0 and "" or table.concat(lines, "\n") .. "\n"
end

--- The candidate whose `start_line` is nearest `line`.
--- @generic T: { start_line: integer }
--- @param candidates T[] Not empty
--- @param line integer|nil nil takes the first candidate
--- @return T candidate
local function nearest(candidates, line)
    local best = candidates[1]
    if not line then
        return best
    end
    for _, candidate in ipairs(candidates) do
        if
            math.abs(candidate.start_line - line)
            < math.abs(best.start_line - line)
        then
            best = candidate
        end
    end
    return best
end

--- Whether `file_lines` holds `lines` from line `start` on.
--- @param file_lines string[]
--- @param lines string[]
--- @param start integer
--- @return boolean
local function holds(file_lines, lines, start)
    if start < 1 or start + #lines - 1 > #file_lines then
        return false
    end
    for i, line in ipairs(lines) do
        if file_lines[start + i - 1] ~= line then
            return false
        end
    end
    return true
end

--- `file_lines` with the lines from each place's `first` to its `last`
--- replaced by its `lines`.
--- @param file_lines string[]
--- @param places { first: integer, last: integer, lines: string[] }[] In file order; `last` is `first - 1` to insert before `first`
--- @return string[]|nil spliced nil when two places overlap or are out of order
--- @return integer[] starts Line in `spliced` of each place's first line
local function splice(file_lines, places)
    local spliced, starts = {}, {}
    local next_line = 1
    for _, place in ipairs(places) do
        if place.first < next_line then
            return nil, {}
        end
        vim.list_extend(spliced, file_lines, next_line, place.first - 1)
        table.insert(starts, #spliced + 1)
        vim.list_extend(spliced, place.lines)
        next_line = place.last + 1
    end
    vim.list_extend(spliced, file_lines, next_line, #file_lines)
    return spliced, starts
end

--- The diff blocks of hunks that carry their starts, without reading a file.
--- @param hunks agentic.utils.UnifiedDiff.Hunk[] Each with `old_start` and `new_start`
--- @return agentic.ui.ToolCallDiff.DiffBlock[] blocks Changed lines only, by `start_line`
function M.positioned_blocks(hunks)
    local blocks = vim.tbl_map(function(hunk)
        --- @type agentic.ui.ToolCallDiff.DiffBlock
        local block = {
            start_line = hunk.old_start,
            end_line = hunk.old_start + #hunk.old_lines - 1,
            new_start = hunk.new_start,
            old_lines = hunk.old_lines,
            new_lines = hunk.new_lines,
        }
        return block
    end, hunks)
    return M.minimize_diff_blocks(blocks)
end

--- The file before the hunks were applied, given the file now. The file is
--- before the edit when it holds every old side at its `old_start`, and
--- after it when it holds every new side at its `new_start`. Both can be
--- true, as for an append, so `applied` says which to check first.
--- @param file_lines string[]
--- @param hunks agentic.utils.UnifiedDiff.Hunk[] Each with `old_start` and `new_start`, in file order
--- @param applied boolean The edit is known to have run
--- @return string[]|nil pre_edit_lines nil when the file is in neither state
function M.pre_edit_lines(file_lines, hunks, applied)
    local function holds_old()
        return vim.iter(hunks):all(function(hunk)
            return holds(file_lines, hunk.old_lines, hunk.old_start)
        end)
    end
    if not applied and holds_old() then
        return file_lines
    end
    local holds_new = vim.iter(hunks):all(function(hunk)
        return holds(file_lines, hunk.new_lines, hunk.new_start)
    end)
    if holds_new then
        local places = vim.tbl_map(function(hunk)
            return {
                first = hunk.new_start,
                last = hunk.new_start + #hunk.new_lines - 1,
                lines = hunk.old_lines,
            }
        end, hunks)
        return (splice(file_lines, places))
    end
    if applied and holds_old() then
        return file_lines
    end
    return nil
end

--- Set each block's `new_start` from its `start_line` and the line count
--- change of the blocks above it.
--- @param blocks agentic.ui.ToolCallDiff.DiffBlock[] Sorted in place by `start_line`
local function shift_new_starts(blocks)
    table.sort(blocks, function(a, b)
        return a.start_line < b.start_line
    end)
    local shift = 0
    for _, block in ipairs(blocks) do
        block.new_start = block.start_line + shift
        shift = shift + #block.new_lines - #block.old_lines
    end
end

--- One block per hunk where `file_lines` holds its old side; with several
--- places, the nearest the hunk's `old_start`, else the first.
--- @param file_lines string[]
--- @param hunks agentic.utils.UnifiedDiff.Hunk[]
--- @return agentic.ui.ToolCallDiff.DiffBlock[]|nil blocks nil when an old side is empty or not in the file, or two places overlap
local function search(file_lines, hunks)
    --- @type agentic.ui.ToolCallDiff.DiffBlock[]
    local blocks = {}
    for _, hunk in ipairs(hunks) do
        local found = not M.is_empty_lines(hunk.old_lines)
            and M.match_or_substring_fallback(
                file_lines,
                hunk.old_lines,
                hunk.new_lines
            )
        if not found then
            return nil
        end
        table.insert(blocks, nearest(found, hunk.old_start))
    end
    shift_new_starts(blocks)
    for i = 2, #blocks do
        if blocks[i].start_line <= blocks[i - 1].end_line then
            return nil
        end
    end
    return blocks
end

--- `fn` of the buffer lines, else of the file on disk, which the buffer
--- can lag (autoread).
--- @generic T
--- @param abs_path string
--- @param buffer_lines string[]
--- @param fn fun(lines: string[]): T|nil
--- @return T|nil result
--- @return string[] lines The lines `fn` gave `result` for; `buffer_lines` when `result` is nil
local function with_disk_retry(abs_path, buffer_lines, fn)
    local result = fn(buffer_lines)
    if result ~= nil then
        return result, buffer_lines
    end
    local disk_lines = FileSystem.read_from_disk(abs_path)
    if disk_lines and #disk_lines > 0 then
        result = fn(disk_lines)
        if result ~= nil then
            return result, disk_lines
        end
    end
    return nil, buffer_lines
end

--- Find the hunks by their text: their old sides in the buffer or on disk,
--- else their new sides in the buffer, an edit already applied.
--- @param abs_path string
--- @param buffer_lines string[]
--- @param hunks agentic.utils.UnifiedDiff.Hunk[]
--- @return agentic.ui.ToolCallDiff.DiffBlock[]|nil blocks nil when a hunk is not found
--- @return string[]|nil source_lines The file before the edit, which the blocks index into
local function locate(abs_path, buffer_lines, hunks)
    local blocks, source_lines = with_disk_retry(
        abs_path,
        buffer_lines,
        function(lines)
            return search(lines, hunks)
        end
    )
    if blocks then
        return M.minimize_diff_blocks(blocks), source_lines
    end
    local unapplied, pre_edit_lines = M.unapply(buffer_lines, hunks)
    if not unapplied then
        return nil, nil
    end
    return M.minimize_diff_blocks(unapplied), pre_edit_lines
end

--- The diff blocks of a call's hunks in the file at `path`, and the file
--- they index into. Hunks with starts are placed by them, and the file gives
--- context when it holds them at their starts (`pre_edit_lines`); else the
--- hunks are found by their text, and failing that keep their starts as
--- `unmatched` blocks. Hunks without starts are found by their text. A hunk
--- without starts or old lines is a whole-file write.
--- @param hunks agentic.utils.UnifiedDiff.Hunk[]
--- @param path string
--- @param applied boolean The edit is known to have run
--- @return agentic.ui.ToolCallDiff.DiffBlock[] blocks Changed lines only, by `start_line`; empty when a hunk without starts is not found
--- @return string[] source_lines The file before the edit; empty for a created file or for `unmatched` blocks; the buffer's lines when a hunk without starts is not found
function M.diff_blocks(hunks, path, applied)
    if path == "" then
        return {}, {}
    end
    local abs_path = FileSystem.to_absolute_path(path)
    local buffer_lines = FileSystem.read_from_buffer_or_disk(abs_path) or {}

    local positioned = vim.iter(hunks):all(function(hunk)
        return hunk.old_start ~= nil and hunk.new_start ~= nil
    end)
    if positioned then
        local pre_edit_lines = with_disk_retry(
            abs_path,
            buffer_lines,
            function(lines)
                return M.pre_edit_lines(lines, hunks, applied)
            end
        )
        if pre_edit_lines then
            return M.positioned_blocks(hunks), pre_edit_lines
        end
        local found, source_lines = locate(abs_path, buffer_lines, hunks)
        if found then
            return found, source_lines --[[@as string[] ]]
        end
        local blocks = M.positioned_blocks(hunks)
        for _, block in ipairs(blocks) do
            block.unmatched = true
        end
        return blocks, {}
    end

    local sides = vim.tbl_map(function(hunk)
        local old_lines = M.normalize_to_lines(hunk.old_lines)
        --- @type agentic.utils.UnifiedDiff.Hunk
        local normalised = {
            old_lines = M.is_empty_lines(old_lines) and buffer_lines
                or old_lines,
            new_lines = M.normalize_to_lines(hunk.new_lines),
        }
        return normalised
    end, hunks)
    local is_create = vim.iter(sides):all(function(hunk)
        return M.is_empty_lines(hunk.old_lines)
    end)
    if is_create then
        local blocks = {}
        for _, hunk in ipairs(sides) do
            if not M.is_empty_lines(hunk.new_lines) then
                table.insert(
                    blocks,
                    M._create_new_file_diff_block(hunk.new_lines)
                )
            end
        end
        return M.minimize_diff_blocks(blocks), {}
    end
    local found, source_lines = locate(abs_path, buffer_lines, sides)
    return found or {}, source_lines or buffer_lines
end

--- Convert a hunk to a minimized diff block
--- @param diff_block agentic.ui.ToolCallDiff.DiffBlock
--- @param hunk integer[]
--- @return agentic.ui.ToolCallDiff.DiffBlock
local function hunk_to_block(diff_block, hunk)
    local start_a, count_a, start_b, count_b = unpack(hunk)

    --- @type number
    local start_line
    --- @type number
    local end_line
    --- @type number
    local new_start
    --- @type string[]
    local old_lines
    --- @type string[]
    local new_lines

    if count_a > 0 then
        local end_a = math.min(start_a + count_a - 1, #diff_block.old_lines)
        old_lines = vim.list_slice(diff_block.old_lines, start_a, end_a)
        start_line = diff_block.start_line + start_a - 1
        end_line = start_line + count_a - 1
    else
        -- Pure insertion: position before which to insert
        old_lines = {}
        start_line = diff_block.start_line + start_a
        end_line = start_line - 1
    end

    if count_b > 0 then
        local end_b = math.min(start_b + count_b - 1, #diff_block.new_lines)
        new_lines = vim.list_slice(diff_block.new_lines, start_b, end_b)
        new_start = diff_block.new_start + start_b - 1
    else
        -- Pure deletion: start_b is the new row the removed rows follow
        new_lines = {}
        new_start = diff_block.new_start + start_b
    end

    --- @type agentic.ui.ToolCallDiff.DiffBlock
    local result = {
        start_line = start_line,
        end_line = end_line,
        new_start = new_start,
        old_lines = old_lines,
        new_lines = new_lines,
    }

    return result
end

--- Split each diff block into blocks of its changed lines only. Drops blocks
--- with no change. The result is sorted by `start_line`.
--- @param diff_blocks agentic.ui.ToolCallDiff.DiffBlock[]
--- @return agentic.ui.ToolCallDiff.DiffBlock[]
function M.minimize_diff_blocks(diff_blocks)
    --- @type agentic.ui.ToolCallDiff.DiffBlock[]
    local minimized = {}

    for _, diff_block in ipairs(diff_blocks) do
        local old_string = diff_text(diff_block.old_lines)
        local new_string = diff_text(diff_block.new_lines)

        if old_string ~= new_string then
            if #diff_block.old_lines == 1 and #diff_block.new_lines == 1 then
                -- Fast path for single-line blocks
                table.insert(minimized, diff_block)
            else
                local patch = vim.text.diff(old_string, new_string, {
                    algorithm = "histogram",
                    result_type = "indices",
                    ctxlen = 0,
                }) --[[@as integer[][] ]]

                if #patch > 0 then
                    for _, hunk in ipairs(patch) do
                        table.insert(minimized, hunk_to_block(diff_block, hunk))
                    end
                else
                    -- Edge case: vim.text.diff returns empty patch but strings differ
                    table.insert(minimized, diff_block)
                end
            end
        end
    end

    table.sort(minimized, function(a, b)
        return a.start_line < b.start_line
    end)

    return minimized
end

--- Create a diff block for a new file
--- @param new_lines string[]
--- @return agentic.ui.ToolCallDiff.DiffBlock
function M._create_new_file_diff_block(new_lines)
    return {
        start_line = 1,
        end_line = math.max(1, #new_lines),
        new_start = 1,
        old_lines = {},
        new_lines = new_lines,
    }
end

--- Add a deletion pair to the result
--- @param result agentic.ui.ToolCallDiff.FilteredLines
--- @param old_idx integer
--- @param old_line string
local function add_deletion(result, old_idx, old_line)
    table.insert(result.old_lines, old_line)
    table.insert(result.pairs, {
        old_idx = old_idx,
        new_idx = nil,
        old_line = old_line,
        new_line = nil,
    })
end

--- Add an insertion pair to the result
--- @param result agentic.ui.ToolCallDiff.FilteredLines
--- @param new_idx integer
--- @param new_line string
local function add_insertion(result, new_idx, new_line)
    table.insert(result.new_lines, new_line)
    table.insert(result.pairs, {
        old_idx = nil,
        new_idx = new_idx,
        old_line = nil,
        new_line = new_line,
    })
end

--- Add a modification pair to the result
--- @param result agentic.ui.ToolCallDiff.FilteredLines
--- @param old_idx integer
--- @param new_idx integer
--- @param old_line string
--- @param new_line string
local function add_modification(result, old_idx, new_idx, old_line, new_line)
    table.insert(result.old_lines, old_line)
    table.insert(result.new_lines, new_line)
    table.insert(result.pairs, {
        old_idx = old_idx,
        new_idx = new_idx,
        old_line = old_line,
        new_line = new_line,
    })
end

--- Filter unchanged lines from old/new arrays, returning only changed pairs
--- @param old_lines string[]
--- @param new_lines string[]
--- @return agentic.ui.ToolCallDiff.FilteredLines
function M.filter_unchanged_lines(old_lines, new_lines)
    --- @type agentic.ui.ToolCallDiff.FilteredLines
    local result = { old_lines = {}, new_lines = {}, pairs = {} }

    local old_string = diff_text(old_lines)
    local new_string = diff_text(new_lines)

    if old_string == new_string then
        return result
    end

    local patch = vim.text.diff(old_string, new_string, {
        algorithm = "histogram",
        result_type = "indices",
        ctxlen = 0,
    }) --[[@as integer[][] ]]

    for _, hunk in ipairs(patch) do
        local start_a, count_a, start_b, count_b = unpack(hunk)
        local pair_count = math.min(count_a, count_b)

        -- Paired modifications: only include if lines differ
        for i = 0, pair_count - 1 do
            local old_line = old_lines[start_a + i]
            local new_line = new_lines[start_b + i]
            if old_line ~= new_line then
                add_modification(
                    result,
                    start_a + i,
                    start_b + i,
                    old_line,
                    new_line
                )
            end
        end

        -- Remaining deletions (old lines without corresponding new lines)
        for i = pair_count, count_a - 1 do
            add_deletion(result, start_a + i, old_lines[start_a + i])
        end

        -- Remaining insertions (new lines without corresponding old lines)
        for i = pair_count, count_b - 1 do
            add_insertion(result, start_b + i, new_lines[start_b + i])
        end
    end

    return result
end

--- Normalize lines array, handling nil and vim.NIL.
--- Adapters pre-split ACP text with vim.split, which produces a trailing ""
--- from \n-terminated content. Strip it to match Neovim buffer representation
--- (nvim_buf_get_lines doesn't include a trailing empty line for the final \n).
---
--- Single-strip contract: only removes one trailing "" (e.g. {"a", ""} → {"a"}).
--- Does NOT collapse multiple trailing empties ({"a", "", ""} → {"a", ""}).
--- Input is expected to be adapter-split, with at most one trailing "".
---
--- When no modification is needed the original table reference is returned.
--- Callers must not mutate the result; clone it first if mutation is required.
--- @param lines string[]|nil
--- @return string[]
function M.normalize_to_lines(lines)
    if not lines or lines == vim.NIL then
        return {}
    end
    --- @cast lines string[]

    if #lines > 0 and lines[#lines] == "" then
        return vim.list_slice(lines, 1, #lines - 1) --[[@as string[] ]]
    end

    return lines
end

--- Every place `file_lines` holds `old_lines`: fuzzy matches, else matches
--- of a partial last line, else, for one line each, substring matches. Each
--- block's `new_start` is its `start_line`, as if it were the only change.
--- @param file_lines string[]
--- @param old_lines string[]
--- @param new_lines string[]
--- @return agentic.ui.ToolCallDiff.DiffBlock[]|nil blocks Nil if no match
function M.match_or_substring_fallback(file_lines, old_lines, new_lines)
    local matches = TextMatcher.find_all_matches(file_lines, old_lines)

    if #matches > 0 then
        --- @type agentic.ui.ToolCallDiff.DiffBlock[]
        local blocks = {}
        for _, match in ipairs(matches) do
            table.insert(blocks, {
                start_line = match.start_line,
                end_line = match.end_line,
                new_start = match.start_line,
                old_lines = old_lines,
                new_lines = new_lines,
            })
        end
        return blocks
    end

    -- Fallback: prefix boundary matching (ACP may send partial last line)
    local prefix_matches =
        TextMatcher.find_all_prefix_boundary_matches(file_lines, old_lines)

    if #prefix_matches > 0 then
        --- @type agentic.ui.ToolCallDiff.DiffBlock[]
        local blocks = {}
        for _, match in ipairs(prefix_matches) do
            -- Expand partial last line to full file line
            local expanded_old = vim.list_extend({}, old_lines)
            local expanded_new = vim.list_extend({}, new_lines)
            expanded_old[#expanded_old] = expanded_old[#expanded_old]
                .. match.suffix
            if #expanded_new > 0 then
                expanded_new[#expanded_new] = expanded_new[#expanded_new]
                    .. match.suffix
            end

            table.insert(blocks, {
                start_line = match.start_line,
                end_line = match.end_line,
                new_start = match.start_line,
                old_lines = expanded_old,
                new_lines = expanded_new,
            })
        end
        return blocks
    end

    if #old_lines == 1 and #new_lines == 1 then
        local blocks = M._find_substring_replacements(
            file_lines,
            old_lines[1],
            new_lines[1]
        )
        return #blocks > 0 and blocks or nil
    end

    return nil
end

--- Undo an applied edit: put each hunk's old lines back where the file
--- holds its new lines. With several places, a hunk takes the nearest its
--- `new_start`; without a start, it needs exactly one.
--- @param file_lines string[] the file after the edit
--- @param hunks agentic.utils.UnifiedDiff.Hunk[]
--- @return agentic.ui.ToolCallDiff.DiffBlock[]|nil blocks One per hunk, by `start_line`. nil when a new side is empty, not in the file, in it more than once without a start, or overlaps another
--- @return string[]|nil pre_edit_lines The file before the edit. nil when `blocks` is nil
function M.unapply(file_lines, hunks)
    local places = {}
    for _, hunk in ipairs(hunks) do
        if M.is_empty_lines(hunk.new_lines) then
            return nil, nil
        end
        local matches = TextMatcher.find_all_matches(file_lines, hunk.new_lines)
        if #matches == 0 or (not hunk.new_start and #matches > 1) then
            return nil, nil
        end
        local match = nearest(matches, hunk.new_start)
        table.insert(places, {
            first = match.start_line,
            last = match.end_line,
            lines = hunk.old_lines,
            hunk = hunk,
        })
    end
    table.sort(places, function(a, b)
        return a.first < b.first
    end)

    local pre_edit_lines, starts = splice(file_lines, places)
    if not pre_edit_lines then
        return nil, nil
    end
    --- @type agentic.ui.ToolCallDiff.DiffBlock[]
    local blocks = {}
    for i, place in ipairs(places) do
        table.insert(blocks, {
            start_line = starts[i],
            end_line = starts[i] + #place.lines - 1,
            new_start = place.first,
            old_lines = place.lines,
            new_lines = place.hunk.new_lines,
        })
    end
    return blocks, pre_edit_lines
end

--- Find all substring replacement occurrences in file lines
--- @param file_lines string[]
--- @param search_text string
--- @param replace_text string
--- @return agentic.ui.ToolCallDiff.DiffBlock[] diff_blocks Empty if no matches
function M._find_substring_replacements(file_lines, search_text, replace_text)
    local diff_blocks = {}

    for line_idx, line_content in ipairs(file_lines) do
        if line_content:find(search_text, 1, true) then
            local escaped_search =
                search_text:gsub("[%(%)%.%%%+%-%*%?%[%]%^%$]", "%%%1")
            -- Use function replacement to ensure literal text (no pattern interpretation)
            local modified_line = line_content:gsub(escaped_search, function()
                return replace_text
            end, 1)

            --- @type agentic.ui.ToolCallDiff.DiffBlock
            local block = {
                start_line = line_idx,
                end_line = line_idx,
                new_start = line_idx,
                old_lines = { line_content },
                new_lines = { modified_line },
            }

            table.insert(diff_blocks, block)
        end
    end

    return diff_blocks
end

return M
