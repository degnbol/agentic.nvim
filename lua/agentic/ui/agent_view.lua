local Payloads = require("agentic.payloads")
local CanonicalToolCall = require("agentic.canonical_tool_call")
local ChatBuffer = require("agentic.ui.chat_buffer")
local MessageWriter = require("agentic.ui.message_writer")
local ResponseBoundary = require("agentic.response_boundary")
local TailLines = require("agentic.ui.tail_lines")

--- One agent's chat-style buffer, with what writes to it.
--- @class agentic.ui.AgentView
--- @field bufnr integer
--- @field writer agentic.ui.MessageWriter
--- @field tail_lines agentic.ui.TailLines
--- @field response_boundary agentic.ResponseBoundary
local AgentView = {}
AgentView.__index = AgentView

--- @param bufnr integer A chat-style buffer
--- @param run_clocks agentic.ui.RunClocks|nil nil shows no run times
--- @return agentic.ui.AgentView
function AgentView:new(bufnr, run_clocks)
    return setmetatable({
        bufnr = bufnr,
        tail_lines = TailLines:new(bufnr),
        writer = MessageWriter:new(bufnr, run_clocks),
        response_boundary = ResponseBoundary:new(),
    }, self)
end

--- Forget all that was written and start the buffer again as a chat buffer,
--- ready for its text to be rewritten whole. The text stays.
function AgentView:restart()
    self.writer:reset()
    ChatBuffer.start(self.bufnr)
end

--- Write `**Loaded <name>** · <id>`, plus ` · <thought level>` for the current
--- model, and the model's description: a marker whose place in the scrollback shows
--- from where on the model runs. Buffer only, so a replay does not restore it.
--- @param options agentic.AgentConfigOptions
--- @param model_id string|nil Nil writes nothing
--- @param fallback agentic.AgentConfigOptions|nil Names and describes a model `options` lists without a description
function AgentView:announce_model(options, model_id, fallback)
    if not model_id then
        return
    end

    local name, description = options:model_display(model_id, fallback)

    local lines = {
        options:model_title(string.format("**Loaded %s**", name), model_id),
    }
    if description and description ~= "" then
        table.insert(lines, description)
    end

    self.writer:write_message(Payloads.text_chunk(lines))
end

--- Write a new tool call's block.
--- @param call agentic.ui.MessageWriter.ToolCallBlock
--- @return agentic.ui.MessageWriter.ToolCallBlock written The normalised block, pending when `call` has no status
function AgentView:write_tool_call(call)
    local written = CanonicalToolCall.normalise(call, call.kind)
    -- ACP leaves `status` optional on a new call, defaulting to pending
    -- (https://agentclientprotocol.com/protocol/v2/tool-calls#status).
    written.status = written.status or "pending"
    self.writer:write_tool_call_block(written)
    self.tail_lines:reposition()
    return written
end

--- Apply an update to its call's block. An update without a kind is
--- normalised as the block's kind. A block keeps its first rejection line.
--- @param update agentic.ui.MessageWriter.ToolCallBase
--- @return agentic.ui.MessageWriter.ToolCallBase applied The normalised update
function AgentView:update_tool_call(update)
    local existing = self.writer.tool_call_blocks[update.tool_call_id]
    local applied = CanonicalToolCall.normalise(
        update,
        update.kind or (existing and existing.kind)
    )
    -- A provider reports the most specific reason first.
    if existing and existing.rejection then
        applied.rejection = nil
    end
    self.writer:update_tool_call_block(applied)
    self.tail_lines:reposition()
    return applied
end

return AgentView
