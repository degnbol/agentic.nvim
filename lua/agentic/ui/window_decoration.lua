--- Window decoration: per-buffer header state, the winbars it renders, and
--- buffer naming.

local Chunks = require("agentic.ui.chunks")
local Config = require("agentic.config")
local Glyphs = require("agentic.glyphs")
local Logger = require("agentic.utils.logger")
local Theme = require("agentic.theme")

--- @class agentic.ui.WindowDecoration
local WindowDecoration = {}

--- @type agentic.ui.ChatWidget.Headers
local WINDOW_HEADERS = {
    agent = { icon = Glyphs.AGENT, title = "Agentic Chat" },
    subagent = { icon = Glyphs.AGENT, title = "Agent" },
    input = { icon = "󰦨", title = "Prompt" },
    code = { icon = "󰪸", title = "Selected Code Snippets" },
    files = { icon = "󰏢", title = "File Injections" }, -- nf-md-paperclip
    diagnostics = { icon = "󰀪", title = "Diagnostics" }, -- nf-md-alert_outline
    activity = { icon = "󱀲", title = "File Activity" }, -- nf-md-file_multiple_outline
    info = { icon = Glyphs.INFO, title = "Session" },
    todos = { icon = "󰄵", title = "Tasks list" }, -- nf-md-checkbox_marked_outline
    agents = { icon = Glyphs.COMMAND.agents, title = "Agents" },
}

--- @alias agentic.ui.HeaderState "running"|"waiting"|"idle"

--- The state a header shows after its title: a running turn, else agents it
--- spawned at work, else an unseen turn end. Nil without one.
--- @param parts agentic.ui.ChatWidget.HeaderParts
--- @return agentic.ui.HeaderState|nil state
function WindowDecoration.header_state(parts)
    if parts.running then
        return "running"
    elseif parts.waiting then
        return "waiting"
    elseif parts.idle then
        return "idle"
    end
    return nil
end

--- @type table<agentic.ui.HeaderState, string|nil>
local STATE_HL = {
    idle = Theme.HL_GROUPS.HEADER_ATTENTION,
}

--- The header laid out as chunks: `<icon> <title> <state glyph> · <context>`.
--- An unset or empty part has no chunk. Each chunk after the first starts
--- with its separator (" ", or " · " for the context). Only a state glyph
--- that asks for the user has a highlight group.
--- @param parts agentic.ui.ChatWidget.HeaderParts
--- @return agentic.ui.Chunk[] chunks
function WindowDecoration.header_chunks(parts)
    --- @type agentic.ui.Chunk[]
    local chunks = {}
    local function add(text, separator, hl_group)
        if text and text ~= "" then
            local prefix = #chunks > 0 and separator or ""
            table.insert(chunks, { prefix .. text, hl_group })
        end
    end
    local state = WindowDecoration.header_state(parts)
    add(parts.icon, " ")
    add(parts.title, " ")
    add(Glyphs.HEADER_STATE[state], " ", STATE_HL[state])
    add(parts.context, " · ")
    return chunks
end

--- Header text: the concatenated `header_chunks`.
--- @param parts agentic.ui.ChatWidget.HeaderParts
--- @return string header_text
local function concat_header_parts(parts)
    return Chunks.text(WindowDecoration.header_chunks(parts))
end

--- A copy of a panel's default header.
--- @param panel agentic.ui.ChatWidget.PanelNames|nil
--- @return agentic.ui.ChatWidget.HeaderParts
function WindowDecoration.default_header(panel)
    return vim.deepcopy(WINDOW_HEADERS[panel]) or { title = "" }
end

--- The header state of an Agentic buffer, `vim.b[bufnr].agentic_header`, or
--- its panel's default when none is set. A copy: write it back with
--- `set_header`.
--- @param bufnr integer
--- @return agentic.ui.ChatWidget.HeaderParts
function WindowDecoration.get_header(bufnr)
    return vim.b[bufnr].agentic_header
        or WindowDecoration.default_header(vim.b[bufnr].agentic_window)
end

--- Announce an Agentic buffer's header with the `AgenticHeadersChanged` User
--- autocmd, and render it.
--- @param bufnr integer
function WindowDecoration.show_header(bufnr)
    vim.api.nvim_exec_autocmds("User", {
        pattern = "AgenticHeadersChanged",
        data = { buf = bufnr },
    })
    WindowDecoration.render_header(bufnr)
end

--- Store an Agentic buffer's header state and show it (`show_header`).
--- @param bufnr integer
--- @param header agentic.ui.ChatWidget.HeaderParts
function WindowDecoration.set_header(bufnr, header)
    vim.b[bufnr].agentic_header = header
    WindowDecoration.show_header(bufnr)
end

--- Set one state fact of an Agentic buffer's header, as `set_header` does.
--- A no-op when the fact already holds.
--- @param bufnr integer
--- @param fact "running"|"waiting"|"idle"
--- @param value boolean
function WindowDecoration.set_header_fact(bufnr, fact, value)
    local header = WindowDecoration.get_header(bufnr)
    if (header[fact] or false) == value then
        return
    end
    header[fact] = value or nil
    WindowDecoration.set_header(bufnr, header)
end

--- Resolves the final header text applying user customization
--- @param dynamic_header agentic.ui.ChatWidget.HeaderParts Runtime header parts
--- @param window_name string Window name for Config.headers lookup and error messages
--- @return string|nil header_text The resolved header text or nil for empty
--- @return string|nil error_message Error message if user function failed
local function resolve_header_text(dynamic_header, window_name)
    local user_header = Config.headers and Config.headers[window_name]
    if user_header == nil then
        return concat_header_parts(dynamic_header), nil
    end

    if type(user_header) == "function" then
        local ok, result = pcall(user_header, dynamic_header)
        if not ok then
            return concat_header_parts(dynamic_header),
                string.format(
                    "Error in custom header function for '%s': %s",
                    window_name,
                    result
                )
        end
        if result == nil or result == "" then
            return nil, nil -- User explicitly wants no header
        end
        if type(result) ~= "string" then
            return concat_header_parts(dynamic_header),
                string.format(
                    "Custom header function for '%s' must return string|nil, got %s",
                    window_name,
                    type(result)
                )
        end
        return result, nil
    end

    if type(user_header) == "table" then
        local merged = vim.tbl_extend("force", dynamic_header, user_header) --[[@as agentic.ui.ChatWidget.HeaderParts]]
        return concat_header_parts(merged), nil
    end

    return concat_header_parts(dynamic_header),
        string.format(
            "Header for '%s' must be function|table|nil, got %s",
            window_name,
            type(user_header)
        )
end

--- Render an Agentic buffer's header as the winbar of every window showing
--- it, set with local scope so it leaves with the buffer.
--- @param bufnr integer
function WindowDecoration.render_header(bufnr)
    if not Config.winbar then
        return
    end

    local header_text, err = resolve_header_text(
        WindowDecoration.get_header(bufnr),
        vim.b[bufnr].agentic_window
    )
    if err then
        Logger.notify(err)
    end
    -- Escape % to %% for statusline format.
    local winbar = header_text and header_text:gsub("%%", "%%%%") or ""

    for _, winid in ipairs(vim.fn.win_findbuf(bufnr)) do
        vim.api.nvim_set_option_value(
            "winbar",
            winbar,
            { win = winid, scope = "local" }
        )
    end
end

return WindowDecoration
