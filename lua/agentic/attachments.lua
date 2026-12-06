local FileSystem = require("agentic.utils.file_system")

--- The elements that carry a prompt's attachments (selected code, files,
--- diagnostics) ahead of the typed input, and their parser.
---
--- No row inside an element equals its close tag: every snippet row has a
--- `Line N: ` prefix and diagnostic text is XML-escaped. So `parse` reads
--- back each element that the builders write.
--- @class agentic.Attachments
local M = {}

--- @class agentic.Attachment.Selection
--- @field kind "selection"
--- @field path string Absolute path
--- @field line_start integer 1-indexed
--- @field line_end integer 1-indexed, inclusive
--- @field lines string[]

--- @class agentic.Attachment.File
--- @field kind "file"
--- @field path string Absolute path

--- @class agentic.Attachment.Diagnostic
--- @field kind "diagnostic"
--- @field severity string `ERROR`, `WARN`, `INFO` or `HINT`
--- @field source? string
--- @field code? string
--- @field path string Absolute path, or `<unnamed buffer>`
--- @field line integer 1-indexed
--- @field column integer 1-indexed
--- @field message string

--- @alias agentic.Attachment
--- | agentic.Attachment.Selection
--- | agentic.Attachment.File
--- | agentic.Attachment.Diagnostic

local UNNAMED_BUFFER = "<unnamed buffer>"

--- @type table<string, string>
local ESCAPES = {
    ["&"] = "&amp;",
    ["<"] = "&lt;",
    [">"] = "&gt;",
    ['"'] = "&quot;",
    ["'"] = "&apos;",
}

--- @type table<string, string>
local UNESCAPES = {}
for char, entity in pairs(ESCAPES) do
    UNESCAPES[entity] = char
end

--- @param text string
--- @return string
local function escape_xml(text)
    return (text:gsub("[&<>\"']", ESCAPES))
end

--- @param text string
--- @return string
local function unescape_xml(text)
    return (text:gsub("&%a+;", UNESCAPES))
end

--- The `<selected_code>` element of a selection: its absolute path, first and
--- last line, and its rows, each prefixed with `Line N: `.
--- @param selection agentic.Selection
--- @return string
function M.selection(selection)
    local rows = {
        "<selected_code>",
        ("<path>%s</path>"):format(
            FileSystem.to_absolute_path(selection.file_path)
        ),
        ("<line_start>%d</line_start>"):format(selection.start_line),
        ("<line_end>%d</line_end>"):format(selection.end_line),
        "<snippet>",
    }
    for i, line in ipairs(selection.lines) do
        table.insert(
            rows,
            ("Line %d: %s"):format(selection.start_line + i - 1, line)
        )
    end
    vim.list_extend(rows, { "</snippet>", "</selected_code>" })
    return table.concat(rows, "\n")
end

--- The `<file>` element of a file: its absolute path, on one line.
--- @param path string
--- @return string
function M.file(path)
    return ("<file>%s</file>"):format(FileSystem.to_absolute_path(path))
end

--- @type table<integer, string>
local SEVERITY_LABELS = {
    [vim.diagnostic.severity.ERROR] = "ERROR",
    [vim.diagnostic.severity.WARN] = "WARN",
    [vim.diagnostic.severity.INFO] = "INFO",
    [vim.diagnostic.severity.HINT] = "HINT",
}

--- The `<diagnostic>` element of a diagnostic, its text XML-escaped. A
--- diagnostic of a buffer without a file names `<unnamed buffer>`.
--- @param diagnostic agentic.ui.DiagnosticsList.Diagnostic
--- @return string
function M.diagnostic(diagnostic)
    local path = (diagnostic.file_path or "") == "" and UNNAMED_BUFFER
        or FileSystem.to_absolute_path(diagnostic.file_path)
    local rows = {
        "<diagnostic>",
        ("<severity>%s</severity>"):format(
            SEVERITY_LABELS[diagnostic.severity] or "ERROR"
        ),
    }
    if diagnostic.source then
        table.insert(
            rows,
            ("<source>%s</source>"):format(escape_xml(diagnostic.source))
        )
    end
    if diagnostic.code then
        table.insert(
            rows,
            ("<code>%s</code>"):format(escape_xml(tostring(diagnostic.code)))
        )
    end
    vim.list_extend(rows, {
        ("<file>%s</file>"):format(escape_xml(path)),
        ("<line>%d</line>"):format(diagnostic.lnum + 1),
        ("<column>%d</column>"):format(diagnostic.col + 1),
        ("<message>%s</message>"):format(escape_xml(diagnostic.message)),
        "</diagnostic>",
    })
    return table.concat(rows, "\n")
end

--- The value of the first `<tag>` child in an element's body.
--- @param body string
--- @param tag string
--- @return string|nil
local function child(body, tag)
    return body:match(("<%s>(.-)</%s>"):format(tag, tag))
end

--- @param rows string[] The rows between `<selected_code>` and its close tag
--- @return agentic.Attachment.Selection|nil nil when a part is missing
local function parse_selection(rows)
    local open, close
    for k, row in ipairs(rows) do
        if not open and row == "<snippet>" then
            open = k
        elseif open and row == "</snippet>" then
            close = k
            break
        end
    end
    if not close then
        return nil
    end
    local head = table.concat(rows, "\n", 1, open - 1)
    local path = child(head, "path")
    local line_start = tonumber(child(head, "line_start"))
    local line_end = tonumber(child(head, "line_end"))
    if not (path and line_start and line_end) then
        return nil
    end
    local lines = {}
    for k = open + 1, close - 1 do
        table.insert(lines, (rows[k]:gsub("^Line %d+: ", "", 1)))
    end
    --- @type agentic.Attachment.Selection
    local item = {
        kind = "selection",
        path = path,
        line_start = line_start --[[@as integer]],
        line_end = line_end --[[@as integer]],
        lines = lines,
    }
    return item
end

--- @param rows string[] The rows between `<diagnostic>` and its close tag
--- @return agentic.Attachment.Diagnostic|nil nil when a part is missing
local function parse_diagnostic(rows)
    local body = table.concat(rows, "\n")
    local severity = child(body, "severity")
    local path = child(body, "file")
    local line = tonumber(child(body, "line"))
    local column = tonumber(child(body, "column"))
    local message = child(body, "message")
    if not (severity and path and line and column and message) then
        return nil
    end
    local source = child(body, "source")
    local code = child(body, "code")
    --- @type agentic.Attachment.Diagnostic
    local item = {
        kind = "diagnostic",
        severity = severity,
        source = source and unescape_xml(source),
        code = code and unescape_xml(code),
        path = unescape_xml(path),
        line = line --[[@as integer]],
        column = column --[[@as integer]],
        message = unescape_xml(message),
    }
    return item
end

--- @type table<string, fun(rows: string[]): agentic.Attachment|nil>
local MULTILINE_PARSERS = {
    selected_code = parse_selection,
    diagnostic = parse_diagnostic,
}

--- The element that starts at row `i`.
--- @param rows string[]
--- @param i integer
--- @return agentic.Attachment|nil item nil when no whole element starts there
--- @return integer next The row after the element
local function read_element(rows, i)
    local path = rows[i]:match("^<file>(.*)</file>$")
    if path then
        return { kind = "file", path = path }, i + 1
    end
    local tag = rows[i]:match("^<([%l_]+)>$")
    local parse = MULTILINE_PARSERS[tag]
    if not parse then
        return nil, i
    end
    local close = ("</%s>"):format(tag)
    for j = i + 1, #rows do
        if rows[j] == close then
            return parse(vim.list_slice(rows, i + 1, j - 1)), j + 1
        end
    end
    return nil, i
end

--- Split a message into its leading attachment elements and the input
--- after them. Elements are read from the start and separated by blank
--- lines. A close tag counts only as a whole row. The input begins at the
--- first text that is not a whole element and is not searched, so an element
--- written in the input stays input. An input that itself starts with an
--- element is taken as one.
--- @param text string
--- @return { input: string, items: agentic.Attachment[] }
function M.parse(text)
    local rows = vim.split(text, "\n", { plain = true })
    --- @type agentic.Attachment[]
    local items = {}
    local i = 1
    while i <= #rows do
        if rows[i] == "" then
            i = i + 1
        else
            local item, next = read_element(rows, i)
            if not item then
                break
            end
            table.insert(items, item)
            i = next
        end
    end
    return { input = table.concat(rows, "\n", i), items = items }
end

return M
