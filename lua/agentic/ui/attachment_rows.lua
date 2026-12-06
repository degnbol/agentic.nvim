local CodeSelection = require("agentic.ui.code_selection")
local FileSystem = require("agentic.utils.file_system")
local TextWrap = require("agentic.utils.text_wrap")
local Treesitter = require("agentic.utils.treesitter")

--- The chat's summary of a prompt's attachments, shown below the prompt.
--- @class agentic.ui.AttachmentRows
local M = {}

--- @param item agentic.Attachment.Selection
--- @param cwd string
--- @return string
local function selection_row(item, cwd)
    --- @type agentic.Selection
    local selection = {
        lines = item.lines,
        start_line = item.line_start,
        end_line = item.line_end,
        file_path = item.path,
        file_type = Treesitter.language_for_path(item.path, item.lines),
    }
    return table.concat(CodeSelection.fence_rows(selection, cwd), "\n")
end

--- @param item agentic.Attachment.File
--- @param cwd string
--- @return string
local function file_row(item, cwd)
    return ("  - @%s"):format(FileSystem.to_smart_path(item.path, cwd))
end

--- @param item agentic.Attachment.Diagnostic
--- @param width integer
--- @param cwd string
--- @return string
local function diagnostic_row(item, width, cwd)
    local row = ("  - [%s] %s:%d:%d - %s"):format(
        item.severity,
        FileSystem.to_smart_path(item.path, cwd),
        item.line,
        item.column,
        (item.message:gsub("\n", " "))
    )
    return TextWrap.truncate_to_width(row, width)
end

--- The sections of the summary, in display order.
local SECTIONS = {
    { kind = "selection", heading = "\n- **Selected code**:\n" },
    { kind = "file", heading = "\n- **Referenced files**:" },
    { kind = "diagnostic", heading = "\n- **Diagnostics**:" },
}

--- The summary rows of a prompt's attachments. Each kind present gets a
--- heading, then its items. A selection is a code block (language detected
--- from its path or lines), a file is `@path`, and a diagnostic is one row.
--- A row may hold newlines.
--- @param items agentic.Attachment[]
--- @param width integer Display width the diagnostic rows are cut to, or below 4 (such as 0) to leave them whole
--- @param cwd string Directory that shown paths are relative to
--- @return string[] rows
function M.rows(items, width, cwd)
    local rows = {}
    for _, section in ipairs(SECTIONS) do
        --- @type string|nil
        local heading = section.heading
        for _, item in ipairs(items) do
            if item.kind == section.kind then
                if heading then
                    table.insert(rows, heading)
                    heading = nil
                end
                if item.kind == "selection" then
                    table.insert(rows, selection_row(item, cwd))
                elseif item.kind == "file" then
                    table.insert(rows, file_row(item, cwd))
                else
                    table.insert(rows, diagnostic_row(item, width, cwd))
                end
            end
        end
    end
    return rows
end

return M
