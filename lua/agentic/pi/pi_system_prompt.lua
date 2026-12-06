local Json = require("agentic.utils.json")
local MarkdownGuard = require("agentic.utils.markdown_guard")

--- The text of pi's system messages, as pi gives it to a model.
--- See https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/message-types.md
--- @class agentic.pi.PiSystemPrompt
local M = {}

--- The custom entry type whose `data.files` lists the file copies in the
--- system prompt (`pi/prompt.ts`).
M.FILE_COPIES_ENTRY = "agentic-file-copies"

--- A text in the system prompt that is a copy of a file.
--- @class agentic.pi.PiSystemPrompt.FileCopy
--- @field path string Absolute path of the file
--- @field text string The file's text as the prompt holds it

--- The text of a system message's `content`: a string, or the text of its
--- text blocks joined by newlines.
--- @param content string|table[]
--- @return string
local function content_text(content)
    if type(content) == "string" then
        return content
    end
    local texts = {}
    for _, block in ipairs(content) do
        if block.type == "text" then
            table.insert(texts, block.text)
        end
    end
    return table.concat(texts, "\n")
end

--- The text of a pi system message. A leading message is the whole prompt:
--- its content, then each section that is not null (pi-ai's
--- `getSystemMessageText`). A later message is a change: its content, then
--- each section framed by name, a null one as removed (pi-ai's
--- `renderSystemMessageUpdate`). Parts are joined by a blank line.
--- @param message table A pi `SystemMessage`
--- @param keys string[] The keys of `message.sections` in their order, which pi keeps and a decoded table does not
--- @param leading boolean The session's first system message
--- @return string
function M.text(message, keys, leading)
    local parts = { content_text(message.content or "") }
    local sections = message.sections or {}
    for _, name in ipairs(keys) do
        local value = Json.present(sections[name])
        if leading then
            table.insert(parts, value or "")
        else
            table.insert(
                parts,
                value
                        and string.format(
                            'Updated system prompt section "%s":\n\n%s',
                            name,
                            value
                        )
                    or string.format(
                        'Removed system prompt section "%s".',
                        name
                    )
            )
        end
    end
    return table.concat(
        vim.tbl_filter(function(part)
            return part ~= ""
        end, parts),
        "\n\n"
    )
end

--- `text` with each file copy replaced by the file's path as a code span,
--- `~` for the home directory. The copies are searched for in the order
--- given, each after the one before; a copy that is not found, or empty, is
--- not replaced.
--- @param text string
--- @param copies agentic.pi.PiSystemPrompt.FileCopy[] In the order the text has them
--- @return string
function M.mark_files(text, copies)
    local parts = {}
    local from = 1
    for _, copy in ipairs(copies) do
        local first, last = text:find(copy.text, from, true)
        if copy.text ~= "" and first then
            table.insert(parts, text:sub(from, first - 1))
            table.insert(
                parts,
                MarkdownGuard.whole_within(
                    vim.fn.fnamemodify(copy.path, ":~"),
                    math.huge
                )
            )
            from = last + 1
        end
    end
    table.insert(parts, text:sub(from))
    return table.concat(parts)
end

--- The names of pi tools.
--- @param tools table[]|nil pi `Tool` objects
--- @return string[]
local function tool_names(tools)
    return vim.tbl_map(function(tool)
        return tool.name
    end, tools or {})
end

--- A pi system message as an `agentic.SystemMessage`: its `text`, with each
--- file copy marked (`mark_files`), and the tools it adds and removes.
--- @param message table A pi `SystemMessage`
--- @param keys string[] See `text`
--- @param leading boolean See `text`
--- @param file_copies agentic.pi.PiSystemPrompt.FileCopy[] See `mark_files`
--- @param preset string|nil Name of the preset prompt the provider puts before the text; kept only on a leading message
--- @return agentic.SystemMessage
function M.system_message(message, keys, leading, file_copies, preset)
    --- @type agentic.SystemMessage
    local system = {
        text = M.mark_files(M.text(message, keys, leading), file_copies),
        update = not leading,
        preset = leading and preset or nil,
        tools_added = tool_names(message.toolsAdded),
        tools_removed = tool_names(message.toolsRemoved),
    }
    return system
end

return M
