local FileSystem = require("agentic.utils.file_system")

--- @class agentic.Payloads
local M = {}

--- A chunk that holds `text`.
--- @param text string|string[] The text, or its lines
--- @return agentic.MessageChunk
function M.text_chunk(text)
    if type(text) == "table" then
        text = table.concat(text, "\n")
    end
    --- @cast text string
    --- @type agentic.MessageChunk
    local chunk = { content = { type = "text", text = text } }
    return chunk
end

--- @param path string
--- @return agentic.Content
function M.create_file_content(path)
    local abs_path = FileSystem.to_absolute_path(path)
    local uri = "file://" .. abs_path
    local ext = FileSystem.get_file_extension(path)

    local mime = FileSystem.IMAGE_MIMES[ext]

    if mime then
        --- @type agentic.ImageContent
        local content = {
            type = "image",
            mimeType = mime,
            uri = uri,
            data = FileSystem.read_file_base64(abs_path),
        }

        return content
    end

    mime = FileSystem.AUDIO_MIMES[ext]

    if mime then
        --- @type agentic.AudioContent
        local content = {
            type = "audio",
            mimeType = mime,
            uri = uri,
            data = FileSystem.read_file_base64(abs_path),
        }

        return content
    end

    return M.create_resource_link_content(path)
end

--- @param path string
--- @return agentic.ResourceLinkContent
function M.create_resource_link_content(path)
    local uri = "file://" .. FileSystem.to_absolute_path(path)
    local name = vim.fs.basename(path)

    --- @type agentic.ResourceLinkContent
    local resource = {
        type = "resource_link",
        uri = uri,
        name = name,
    }

    return resource
end

return M

--- A part of an agent's message or thinking, as it streams in.
--- @class agentic.MessageChunk
--- @field content agentic.Content
--- @field messageId? string|vim.NIL Id of the model response the chunk belongs to

--- @class agentic.ResourceLinkContent
--- @field type "resource_link"
--- @field uri string
--- @field name string
--- @field description? string
--- @field mimeType? string
--- @field size? number
--- @field title? string

--- @class agentic.TextContent
--- @field type "text"
--- @field text string

--- @class agentic.ImageContent
--- @field type "image"
--- @field data string
--- @field mimeType string
--- @field uri? string

--- @class agentic.AudioContent
--- @field type "audio"
--- @field data string
--- @field mimeType string

--- @alias agentic.Content
--- | agentic.TextContent
--- | agentic.ImageContent
--- | agentic.AudioContent
--- | agentic.ResourceLinkContent
