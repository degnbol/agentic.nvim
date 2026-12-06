local AttachmentRows = require("agentic.ui.attachment_rows")
local Attachments = require("agentic.attachments")
local CanonicalToolCall = require("agentic.canonical_tool_call")
local Config = require("agentic.config")
local Glyphs = require("agentic.glyphs")
local Json = require("agentic.utils.json")
local Payloads = require("agentic.payloads")
local PiAgents = require("agentic.pi.pi_agents")
local PiPermission = require("agentic.pi.pi_permission")
local PiSystemPrompt = require("agentic.pi.pi_system_prompt")
local PiToolCalls = require("agentic.pi.pi_tool_calls")

--- A pi session branch written into a chat, with the writer calls of the
--- live events. pi's session entries:
--- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session.md
--- @class agentic.pi.PiTranscript
local M = {}

--- The payload of a prompt in the chat.
--- @class agentic.PromptPayload
--- @field text string The prompt's input as the chat shows it
--- @field entry_id? string pi's id of the prompt's user entry
--- @field entry_backed? boolean pi wrote a user entry for the prompt

--- @class agentic.pi.PiTranscript.ReplayOpts
--- @field cwd string Absolute working directory of the session
--- @field section_keys table<string, string[]> The section keys of each system message, by entry id (`section_keys`)
--- @field system_prompt_preset fun(model: string|nil): string|nil The preset prompt of a model `<provider>/<id>`
--- @field on_tool_call fun(block: agentic.ui.MessageWriter.ToolCallBlock) Called with a call's tracked block after its result is written

--- The entries on the parent chain from `leaf_id` to the root.
--- @param entries table[] pi's session entries, each with `id` and `parentId`
--- @param leaf_id string|nil
--- @return table[] branch Root first; empty without a leaf
function M.branch(entries, leaf_id)
    local by_id = {}
    for _, entry in ipairs(entries) do
        by_id[entry.id] = entry
    end
    local chain = {}
    local entry = leaf_id and by_id[leaf_id]
    while entry do
        table.insert(chain, entry)
        entry = by_id[Json.present(entry.parentId)]
    end
    local branch = {}
    for i = #chain, 1, -1 do
        table.insert(branch, chain[i])
    end
    return branch
end

--- The keys of each system message's `sections`, in the order the JSON text
--- has them.
--- @param entries table[] `data.entries` decoded from `line`, unchanged
--- @param line string pi's `get_entries` response
--- @return table<string, string[]> keys By entry id
function M.section_keys(entries, line)
    local keys = {}
    --- @type integer[]|nil
    local starts
    for i, entry in ipairs(entries) do
        if entry.type == "message" and entry.message.role == "system" then
            starts = starts or Json.elements(line, { "data", "entries" }) or {}
            keys[entry.id] = starts[i]
                    and Json.object_keys(
                        line,
                        { "message", "sections" },
                        starts[i]
                    )
                or {}
        end
    end
    return keys
end

--- The text of a user message's content: a string, or its text blocks
--- joined by newlines.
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

--- The id of the `index`-th user entry of `branch`, when its text ends
--- with `input`: the chat shows a prompt's input without what the plugin
--- put before it.
--- @param branch table[] A session's active branch (`branch`)
--- @param index integer
--- @param input string The prompt's input as the chat shows it
--- @return string|nil entry_id Nil when there is no such entry or its text does not match
function M.user_entry_id(branch, index, input)
    local users = vim.tbl_filter(function(entry)
        return entry.type == "message" and entry.message.role == "user"
    end, branch)
    local entry = users[index]
    if not entry then
        return nil
    end
    -- `sub(-0)` is the whole text, so an empty input needs its own case.
    local text = content_text(entry.message.content)
    if input == "" or text:sub(-#input) == input then
        return entry.id
    end
    return nil
end

--- A diff of an edit's arguments, for an edit whose result has no patch:
--- the file is not read, as it may have changed since. Every `oldText` is
--- one side and every `newText` the other, each joined in order, without
--- the lines around them.
--- @param args table The edit call's arguments: `{ path, edits = { { oldText, newText }, ... } }`
--- @return agentic.ui.MessageWriter.ToolCallDiff|nil diff Nil without edits
local function arguments_diff(args)
    if type(args.edits) ~= "table" or #args.edits == 0 then
        return nil
    end
    --- @type agentic.ui.MessageWriter.ToolCallDiff
    local diff = { old = {}, new = {} }
    for _, edit in ipairs(args.edits) do
        for side, text in pairs({ old = edit.oldText, new = edit.newText }) do
            if type(text) == "string" then
                vim.list_extend(
                    diff[side],
                    vim.split(text, "\n", { plain = true })
                )
            end
        end
    end
    return diff
end

--- The block of an assistant message's tool call, normalised as a live
--- call's. An edit gets its diff here, as a diff is not changed once
--- written: from its result's patch, else from its arguments.
--- @param call table A `toolCall` content block
--- @param result table|nil The call's `toolResult` message
--- @param cwd string
--- @return agentic.ui.MessageWriter.ToolCallBlock
local function call_block(call, result, cwd)
    local args = type(call.arguments) == "table" and call.arguments or {}
    local block = PiToolCalls.from_start({
        toolCallId = call.id,
        toolName = call.name,
        args = args,
    }, cwd)
    if call.name == "edit" then
        local patch = result
            and Json.present(vim.tbl_get(result, "details", "patch"))
        block.diff = type(patch) == "string" and PiToolCalls.patch_diff(patch)
            or arguments_diff(args)
    end
    return CanonicalToolCall.normalise(block, block.kind)
end

--- `<provider>/<id>` of the model of the first assistant message after
--- `branch[i]`.
--- @param branch table[]
--- @param i integer
--- @return string|nil model Nil when no assistant message follows, or it names no model
local function next_model(branch, i)
    for j = i + 1, #branch do
        local message = branch[j].type == "message" and branch[j].message
        if message and message.role == "assistant" then
            if
                type(message.provider) ~= "string"
                or type(message.model) ~= "string"
            then
                return nil
            end
            return message.provider .. "/" .. message.model
        end
    end
    return nil
end

--- Write a pi session branch into `writer` as the live events of its
--- entries would have:
--- - a user message as a prompt: its input under its attachment rows, an
---   `agentic.PromptPayload` with its entry id, and the author that an
---   author entry right before it names;
--- - an assistant message's text, thinking and tool calls in order; a tool
---   result updates its call's block;
--- - a system message; the branch's first is the leading one, with the
---   preset of the model of the next assistant message, as the leading
---   prompt goes to that model;
--- - agent notes, permission decisions, compactions and names.
---
--- Other entries have no live rendering and are skipped. Notices are
--- written mid-turn and the thought run is flushed at the end.
--- @param writer agentic.ui.MessageWriter
--- @param branch table[] Session entries, root first (`branch`)
--- @param opts agentic.pi.PiTranscript.ReplayOpts
function M.replay(writer, branch, opts)
    --- @type table<string, table>
    local results = {}
    --- @type table<string, string>
    local authors = {}
    for _, entry in ipairs(branch) do
        if entry.type == "message" and entry.message.role == "toolResult" then
            results[entry.message.toolCallId] = entry.message
        elseif
            entry.type == "custom"
            and entry.customType == PiAgents.PROMPT_AUTHOR_ENTRY
        then
            authors[entry.id] = entry.data.author
        end
    end
    --- @type agentic.pi.PiSystemPrompt.FileCopy[]
    local file_copies = {}
    local leading = true

    for i, entry in ipairs(branch) do
        local message = entry.type == "message" and entry.message or {}
        if message.role == "user" then
            local parsed = Attachments.parse(content_text(message.content))
            --- @type agentic.PromptPayload
            local payload = { text = parsed.input, entry_id = entry.id }
            writer:write_user_prompt(
                parsed.input,
                AttachmentRows.rows(
                    parsed.items,
                    Config.windows.wrap_width,
                    opts.cwd
                ),
                authors[Json.present(entry.parentId)],
                payload
            )
        elseif message.role == "assistant" then
            for _, part in ipairs(message.content) do
                if part.type == "text" then
                    writer:write_message(Payloads.text_chunk(part.text))
                elseif part.type == "thinking" then
                    writer:write_thought_chunk(
                        Payloads.text_chunk(part.thinking)
                    )
                elseif part.type == "toolCall" then
                    writer:write_tool_call_block(
                        call_block(part, results[part.id], opts.cwd)
                    )
                end
            end
        elseif message.role == "toolResult" then
            local id = message.toolCallId
            local tracker = writer.tool_call_blocks[id]
            if tracker then
                local update = PiToolCalls.from_end({
                    toolCallId = id,
                    toolName = message.toolName,
                    result = {
                        content = message.content,
                        details = message.details,
                    },
                    isError = message.isError,
                    durationMs = message.durationMs,
                })
                writer:update_tool_call_block(
                    CanonicalToolCall.normalise(update, tracker.kind)
                )
                opts.on_tool_call(writer.tool_call_blocks[id])
            end
        elseif message.role == "system" then
            writer:write_system_message(
                PiSystemPrompt.system_message(
                    message,
                    opts.section_keys[entry.id] or {},
                    leading,
                    file_copies,
                    leading and opts.system_prompt_preset(next_model(branch, i))
                        or nil
                )
            )
            leading = false
        elseif
            entry.type == "custom_message"
            and PiAgents.NOTE_TYPES[entry.customType]
        then
            local details = entry.details or {}
            writer:write_agent_note({
                customType = entry.customType,
                from = details.from,
                text = details.text,
            }, true)
        elseif
            entry.type == "custom"
            and entry.customType == PiSystemPrompt.FILE_COPIES_ENTRY
        then
            file_copies = entry.data.files
        elseif
            entry.type == "custom"
            and entry.customType == PiPermission.DECISION_ENTRY
        then
            local record = entry.data --[[@as agentic.pi.PiPermission.Decision]]
            if writer.tool_call_blocks[record.toolCallId] then
                local fields = {
                    tool_call_id = record.toolCallId,
                    causes = record.causes,
                    shell_facts = PiPermission.shell_facts(record),
                }
                writer:update_tool_call_block(
                    fields --[[@as agentic.ui.MessageWriter.ToolCallBase]]
                )
            end
        elseif entry.type == "compaction" then
            local summary = Json.present(
                vim.tbl_get(entry, "details", "summary")
            ) or entry.summary
            writer:write_notice({
                glyph = Glyphs.COMMAND.compact,
                title = "Conversation compacted",
                fold_body = vim.split(
                    vim.trim(summary),
                    "\n",
                    { plain = true }
                ),
                mid_turn = true,
            })
        elseif entry.type == "session_info" then
            local name = Json.present(entry.name)
            if type(name) == "string" and name ~= "" then
                writer:write_notice({
                    glyph = Glyphs.COMMAND.rename,
                    title = name,
                    mid_turn = true,
                })
            end
        end
    end
    writer:flush_thought_run()
end

return M
