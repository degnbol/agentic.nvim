--- @class agentic.ui.ToolCallDiff.DiffBlock
--- @field start_line integer First old row's line in the file before the edit; for no old row, the line the new rows go before
--- @field end_line integer
--- @field new_start integer First new row's line in the file after the edit; for no new row, the line after the removed rows
--- @field old_lines string[]
--- @field new_lines string[]
--- @field unmatched? boolean Set when start_line/end_line index no real source

--- @class agentic.ui.ToolCallDiff.ChangedPair
--- @field old_idx integer|nil Original index in old_lines (nil if pure insertion)
--- @field new_idx integer|nil Original index in new_lines (nil if pure deletion)
--- @field old_line string|nil Old line content
--- @field new_line string|nil New line content

--- @class agentic.ui.ToolCallDiff.FilteredLines
--- @field old_lines string[] Filtered old lines (only changed)
--- @field new_lines string[] Filtered new lines (only changed)
--- @field pairs agentic.ui.ToolCallDiff.ChangedPair[] Paired changed lines with indices

--- @class agentic.ui.ToolCallDiff.ExtractOpts
--- @field path string
--- @field new_text string[]
--- @field old_text? string[]
--- @field replace_all? boolean
--- @field strict? boolean When true, don't return fallback blocks if match fails

--- @class agentic.ui.ToolCallDiff
local M = {}

local TextMatcher = require("agentic.utils.text_matcher")
local FileSystem = require("agentic.utils.file_system")

--- @param lines string[]
--- @return boolean is_empty
function M.is_empty_lines(lines)
    return #lines == 0 or (#lines == 1 and lines[1] == "")
end

--- @param opts agentic.ui.ToolCallDiff.ExtractOpts
--- @return agentic.ui.ToolCallDiff.DiffBlock[] diff_blocks
--- @return string[] source_lines Content the blocks' line numbers index into
function M.extract_diff_blocks(opts)
    --- @type agentic.ui.ToolCallDiff.DiffBlock[]
    local diff_blocks = {}

    if not opts.path or opts.path == "" or not opts.new_text then
        return diff_blocks, {}
    end

    local old_lines = M.normalize_to_lines(opts.old_text)
    local new_lines = M.normalize_to_lines(opts.new_text)

    local abs_path = FileSystem.to_absolute_path(opts.path)
    local source_lines = FileSystem.read_from_buffer_or_disk(abs_path) or {}

    -- When old_text is nil/empty but file exists, treat as full file replacement
    if M.is_empty_lines(old_lines) and #source_lines > 0 then
        old_lines = source_lines
    end

    if M.is_empty_lines(old_lines) then
        -- Both empty: nothing to diff (e.g. Write tool initial call with empty content)
        if not M.is_empty_lines(new_lines) then
            table.insert(diff_blocks, M._create_new_file_diff_block(new_lines))
        end
    else
        local blocks =
            M.match_or_substring_fallback(source_lines, old_lines, new_lines)

        -- Buffer may lag disk (autoread). Retry once against fresh disk content.
        if not blocks then
            local disk_lines = FileSystem.read_from_disk(abs_path)
            if disk_lines and #disk_lines > 0 then
                blocks = M.match_or_substring_fallback(
                    disk_lines,
                    old_lines,
                    new_lines
                )
                -- The returned coordinates now index disk, not the buffer.
                if blocks then
                    source_lines = disk_lines
                end
            end
        end

        -- The edit may already be applied: the file holds `new_lines`.
        if not blocks then
            local pre_edit_lines
            blocks, pre_edit_lines =
                M.unapply(source_lines, old_lines, new_lines, opts.replace_all)
            source_lines = pre_edit_lines or source_lines
        end

        if blocks then
            if opts.replace_all then
                vim.list_extend(diff_blocks, blocks)
            else
                table.insert(diff_blocks, blocks[1])
            end
        end
    end

    return M.minimize_diff_blocks(diff_blocks), source_lines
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
        local old_string = table.concat(diff_block.old_lines, "\n")
        local new_string = table.concat(diff_block.new_lines, "\n")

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

    local old_string = table.concat(old_lines, "\n")
    local new_string = table.concat(new_lines, "\n")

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

--- Try fuzzy match for all occurrences, fallback to substring replacement for single-line cases
--- @param file_lines string[]
--- @param old_lines string[]
--- @param new_lines string[]
--- @return agentic.ui.ToolCallDiff.DiffBlock[]|nil blocks Nil if no match
function M.match_or_substring_fallback(file_lines, old_lines, new_lines)
    local matches = TextMatcher.find_all_matches(file_lines, old_lines)
    -- Each match above another shifts its post-edit line by this much.
    local line_delta = #new_lines - #old_lines

    if #matches > 0 then
        --- @type agentic.ui.ToolCallDiff.DiffBlock[]
        local blocks = {}
        for i, match in ipairs(matches) do
            table.insert(blocks, {
                start_line = match.start_line,
                end_line = match.end_line,
                new_start = match.start_line + (i - 1) * line_delta,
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
        for i, match in ipairs(prefix_matches) do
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
                new_start = match.start_line + (i - 1) * line_delta,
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

--- Undo an applied edit: put `old_lines` back where the file holds
--- `new_lines`.
--- @param file_lines string[] the file after the edit
--- @param old_lines string[]
--- @param new_lines string[]
--- @param all boolean|nil undo at every place the file holds `new_lines`, else at its only place
--- @return agentic.ui.ToolCallDiff.DiffBlock[]|nil blocks One per place. nil when `new_lines` is empty, not in the file, or, without `all`, in it more than once
--- @return string[]|nil pre_edit_lines The file before the edit. nil when `blocks` is nil
function M.unapply(file_lines, old_lines, new_lines, all)
    if M.is_empty_lines(new_lines) then
        return nil, nil
    end
    local matches = TextMatcher.find_all_matches(file_lines, new_lines)
    if #matches == 0 or (not all and #matches > 1) then
        return nil, nil
    end

    --- @type agentic.ui.ToolCallDiff.DiffBlock[]
    local blocks = {}
    --- @type string[]
    local pre_edit_lines = {}
    local next_line = 1
    for _, match in ipairs(matches) do
        vim.list_extend(
            pre_edit_lines,
            file_lines,
            next_line,
            match.start_line - 1
        )
        local start_line = #pre_edit_lines + 1
        vim.list_extend(pre_edit_lines, old_lines)
        table.insert(blocks, {
            start_line = start_line,
            end_line = start_line + #old_lines - 1,
            new_start = match.start_line,
            old_lines = old_lines,
            new_lines = new_lines,
        })
        next_line = match.end_line + 1
    end
    vim.list_extend(pre_edit_lines, file_lines, next_line, #file_lines)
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
