local BufHelpers = require("agentic.utils.buf_helpers")
local Config = require("agentic.config")
local FileSystem = require("agentic.utils.file_system")
local SessionRegistry = require("agentic.session_registry")
local States = require("agentic.states")
local Logger = require("agentic.utils.logger")

--- In-process LSP server providing completion for the AgenticInput buffer.
--- Declares `/`, `@` and `:` as trigger characters so any LSP-aware completion
--- framework (blink.cmp, nvim-cmp, built-in) picks them up automatically.
--- `:` only completes inside a command name.
--- @class agentic.completion.LspServer
local M = {}

--- LSP CompletionItemKind values (from LSP spec)
local CompletionItemKind = {
    Text = 1,
    Function = 3,
    Field = 5,
    Module = 9,
    Keyword = 14,
    File = 17,
    Folder = 19,
}

--- Commands one `:`-separated level below `namespace`. Commands with a
--- further `:` collapse into one entry per sub-namespace, e.g. `skill:` for
--- all `skill:*` commands.
--- @param commands agentic.SlashCommand[]
--- @param namespace string prefix ending in `:`, or "" for the top level
--- @return agentic.SlashCommand[] candidates `word` is a full command name, or a sub-namespace ending in `:` whose `menu` is its command count
local function segment_candidates(commands, namespace)
    --- @type agentic.SlashCommand[]
    local candidates = {}
    --- @type table<string, { entry: agentic.SlashCommand, n: integer }>
    local groups = {}
    for _, cmd in ipairs(commands) do
        if vim.startswith(cmd.word, namespace) then
            local segment = cmd.word:sub(#namespace + 1):match("^[^:]*:")
            if not segment then
                table.insert(candidates, cmd)
            else
                local group = groups[segment]
                if not group then
                    group = {
                        entry = {
                            word = namespace .. segment,
                            menu = "",
                            info = "",
                        },
                        n = 0,
                    }
                    groups[segment] = group
                    table.insert(candidates, group.entry)
                end
                group.n = group.n + 1
                group.entry.menu = group.n
                    .. (group.n == 1 and " command" or " commands")
            end
        end
    end
    return candidates
end

--- blink.cmp score offset for a deeper command matched by its last
--- segment, so that it ranks below the commands one level down on an equal
--- match.
local DEEP_COMMAND_SCORE_OFFSET = -3

--- Completion items for the commands one level below the namespace in
--- `typed`. Once a segment is partly typed, the deeper commands are also
--- offered, matched by their last segment and scored lower: `impl` finds
--- `skill:implement`. Each item replaces `range`: as a command, with `/` and
--- the full name; as a word, with the full name, or for a deeper command its
--- last segment (`implement`).
--- @param commands agentic.SlashCommand[]
--- @param typed string command name text before the cursor
--- @param range table LSP range the item replaces
--- @param as_command boolean insert a `/command`, not a word
--- @param score_offset integer|nil blink.cmp score adjustment
--- @return table[]
local function command_items(commands, typed, range, as_command, score_offset)
    local insert_prefix = as_command and "/" or ""
    local namespace = typed:match("^(.*:)") or ""
    --- @type table[]
    local items = {}
    for _, cmd in ipairs(segment_candidates(commands, namespace)) do
        local name = cmd.word:sub(#namespace + 1)
        table.insert(items, {
            label = name,
            kind = vim.endswith(name, ":") and CompletionItemKind.Module
                or CompletionItemKind.Keyword,
            detail = cmd.menu,
            filterText = name,
            score_offset = score_offset,
            textEdit = { range = range, newText = insert_prefix .. cmd.word },
        })
    end
    if #typed == #namespace then
        return items
    end
    -- As words, a deeper `skill:plan` and a top-level `plan` insert the same.
    --- @type table<string, boolean>
    local inserted = {}
    for _, item in ipairs(items) do
        inserted[item.textEdit.newText] = true
    end
    for _, cmd in ipairs(commands) do
        local name = cmd.word:sub(#namespace + 1)
        local segment = name:match("[^:]*$")
        local new_text = as_command and "/" .. cmd.word or segment
        if
            vim.startswith(cmd.word, namespace)
            and name:find(":")
            and not inserted[new_text]
        then
            inserted[new_text] = true
            table.insert(items, {
                label = as_command and name or segment,
                kind = CompletionItemKind.Keyword,
                detail = cmd.menu,
                filterText = segment,
                score_offset = (score_offset or 0) + DEEP_COMMAND_SCORE_OFFSET,
                textEdit = { range = range, newText = new_text },
            })
        end
    end
    return items
end

--- Build slash command completion items from the stored commands.
--- @param bufnr integer
--- @param line_text string
--- @param cursor_col integer 0-indexed column
--- @param cursor_line integer 0-indexed line
--- @return table[]
local function get_slash_completions(bufnr, line_text, cursor_col, cursor_line)
    local before_cursor = line_text:sub(1, cursor_col)

    -- Find `/` at line start or preceded by whitespace, no spaces and no
    -- further `/` after — command names never contain `/`, so paths like
    -- `/tmp/foo` must not trigger slash command completion.
    local slash_match = before_cursor:match("^/[^%s/]*$")
        or before_cursor:match("[%s]/[^%s/]*$")

    if not slash_match then
        return {}
    end

    -- Find the `/` position (0-indexed column)
    local slash_byte_pos = before_cursor:reverse():find("/")
    local slash_col = cursor_col - slash_byte_pos

    -- Read from specific buffer, not vim.b[0], to be robust in LSP context
    return command_items(
        States.getSlashCommands(bufnr),
        before_cursor:sub(slash_col + 2),
        {
            start = { line = cursor_line, character = slash_col },
            ["end"] = { line = cursor_line, character = cursor_col },
        },
        true,
        5
    )
end

--- Build slash command items matched by bare word (no `/` prefix).
--- Lets users type "py" and see "pymol" in the menu, inserting "pymol".
--- @param bufnr integer
--- @param line_text string
--- @param cursor_col integer 0-indexed column
--- @param cursor_line integer 0-indexed line
--- @return table[]
local function get_slash_word_completions(
    bufnr,
    line_text,
    cursor_col,
    cursor_line
)
    local before_cursor = line_text:sub(1, cursor_col)

    -- Extract the current word: contiguous non-whitespace at end, no `/` or `@`
    local word = before_cursor:match("[%s]([^%s/@]+)$")
        or before_cursor:match("^([^%s/@]+)$")

    if not word or #word < 2 then
        return {}
    end

    return command_items(States.getSlashCommands(bufnr), word, {
        start = { line = cursor_line, character = cursor_col - #word },
        ["end"] = { line = cursor_line, character = cursor_col },
    }, false)
end

--- Entries to hide from @ directory listings.
local DIR_EXCLUDE = {
    [".git"] = true,
    [".DS_Store"] = true,
}

--- Sort key: non-dot before dot, dirs before files, then alphabetical.
--- @param name string
--- @param is_dir boolean
--- @return string
local function file_sort_key(name, is_dir)
    local dot = name:sub(1, 1) == "." and "1" or "0"
    local kind = is_dir and "0" or "1"
    return dot .. kind .. name:lower()
end

--- Build file completion items by listing one directory level at a time.
--- Typing `@` lists the session cwd of `bufnr`, which the agent resolves `@`
--- paths against. Picking a directory inserts `@dir/`, which re-triggers via
--- the `/` trigger character and lists the next level. A `~/` or absolute
--- prefix lists that directory. The inserted text keeps the typed prefix.
---
--- This deliberately reimplements directory listing (~30 lines) rather than
--- delegating to blink.cmp's path source, so the plugin stays framework-agnostic
--- (works with blink.cmp, nvim-cmp, or built-in completion via standard LSP).
--- @param bufnr integer
--- @param line_text string
--- @param cursor_col integer 0-indexed column
--- @param cursor_line integer 0-indexed line
--- @return table[]
local function get_file_completions(bufnr, line_text, cursor_col, cursor_line)
    if not Config.mention_completion.enabled then
        return {}
    end

    local before_cursor = line_text:sub(1, cursor_col)

    -- Find @ preceded by whitespace or at line start, no spaces after
    local at_match = before_cursor:match("^@[^%s]*$")
        or before_cursor:match("[%s]@[^%s]*$")

    if not at_match then
        return {}
    end

    -- Find the @ position (0-indexed column)
    local at_byte_pos = before_cursor:reverse():find("@")
    local at_col = cursor_col - at_byte_pos

    -- Extract path typed after @, split into directory prefix and partial name
    local typed = before_cursor:sub(at_col + 2) -- skip past @
    local dir_prefix = typed:match("^(.*/)") or ""
    local scan_dir =
        FileSystem.resolve(dir_prefix, SessionRegistry.cwd_of_buf(bufnr))

    local handle = vim.uv.fs_scandir(scan_dir)
    if not handle then
        return {}
    end

    --- @type table[]
    local items = {}
    while true do
        local name, entry_type = vim.uv.fs_scandir_next(handle)
        if not name then
            break
        end
        if DIR_EXCLUDE[name] then
            -- skip
        else
            local is_dir = entry_type == "directory"
            if entry_type == "link" then
                local stat = vim.uv.fs_stat(vim.fs.joinpath(scan_dir, name))
                is_dir = stat and stat.type == "directory" or false
            end

            local full_path = dir_prefix .. name
            local suffix = is_dir and "/" or ""

            table.insert(items, {
                label = name .. suffix,
                kind = is_dir and CompletionItemKind.Folder
                    or CompletionItemKind.File,
                filterText = full_path .. suffix,
                sortText = file_sort_key(name, is_dir),
                score_offset = 5,
                textEdit = {
                    range = {
                        start = { line = cursor_line, character = at_col },
                        ["end"] = { line = cursor_line, character = cursor_col },
                    },
                    newText = "@" .. full_path .. suffix,
                },
            })
        end
    end

    table.sort(items, function(a, b)
        return a.sortText < b.sortText
    end)

    return items
end

--- Minimum word length for buffer word completions.
local MIN_WORD_LEN = 4

--- Extract unique words from the chat buffer for completion.
--- @param bufnr integer input buffer number
--- @param line_text string current input line
--- @param cursor_col integer 0-indexed column
--- @param cursor_line integer 0-indexed line
--- @return table[]
local function get_buffer_word_completions(
    bufnr,
    line_text,
    cursor_col,
    cursor_line
)
    local before_cursor = line_text:sub(1, cursor_col)

    -- Extract current word prefix (letters, digits, underscores, hyphens)
    local prefix = before_cursor:match("[%w_%-]+$")
    if not prefix or #prefix < 2 then
        return {}
    end

    local prefix_col = cursor_col - #prefix

    local chat_bufnr = States.getChatBufnr(bufnr)
    if not chat_bufnr or not vim.api.nvim_buf_is_valid(chat_bufnr) then
        return {}
    end

    local chat_lines = vim.api.nvim_buf_get_lines(chat_bufnr, 0, -1, false)
    local seen = {}
    --- @type table[]
    local items = {}

    for _, chat_line in ipairs(chat_lines) do
        for word in chat_line:gmatch("[%w_%-]+") do
            if #word >= MIN_WORD_LEN and not seen[word] then
                seen[word] = true
                table.insert(items, {
                    label = word,
                    kind = CompletionItemKind.Text,
                    filterText = word,
                    textEdit = {
                        range = {
                            start = {
                                line = cursor_line,
                                character = prefix_col,
                            },
                            ["end"] = {
                                line = cursor_line,
                                character = cursor_col,
                            },
                        },
                        newText = word,
                    },
                })
            end
        end
    end

    return items
end

--- Create the LSP protocol handler for an input buffer.
--- @return table
function M._make_handlers()
    return {
        --- @param method string
        --- @param params table
        --- @param callback fun(err: any, result: any)
        request = function(method, params, callback)
            if method == "initialize" then
                callback(nil, {
                    capabilities = {
                        -- Columns are Lua string (byte) offsets throughout.
                        positionEncoding = "utf-8",
                        completionProvider = {
                            -- `:` shows the next level when a namespace is typed or accepted.
                            triggerCharacters = { "/", "@", ":" },
                            resolveProvider = false,
                        },
                    },
                })
            elseif method == "textDocument/completion" then
                -- Defer the callback so the client handler (e.g. vim's
                -- built-in vim.lsp.completion → complete()) runs outside
                -- the <C-x><C-o> textlock that would otherwise raise E565.
                vim.schedule(function()
                    -- Not `vim.uri_to_bufnr`: it adds a buffer for a URI
                    -- whose buffer was renamed after the request was sent.
                    local bufnr = BufHelpers.named(
                        vim.uri_to_fname(params.textDocument.uri)
                    )
                    local line = params.position.line
                    local col = params.position.character
                    local lines = bufnr
                            and vim.api.nvim_buf_get_lines(
                                bufnr,
                                line,
                                line + 1,
                                false
                            )
                        or {}

                    if not bufnr or #lines == 0 then
                        callback(nil, { isIncomplete = false, items = {} })
                        return
                    end

                    local line_text = lines[1]
                    local trigger = params.context
                        and params.context.triggerCharacter

                    local items = {}

                    local before_cursor = line_text:sub(1, col)

                    if trigger == "/" or before_cursor:find("/") then
                        items =
                            get_slash_completions(bufnr, line_text, col, line)
                    end

                    -- `:` triggers only command names: in `@path:` it would
                    -- list the directory again.
                    if
                        #items == 0
                        and trigger ~= ":"
                        and (trigger == "@" or before_cursor:find("@"))
                    then
                        items =
                            get_file_completions(bufnr, line_text, col, line)
                    end

                    local word_items =
                        get_slash_word_completions(bufnr, line_text, col, line)
                    vim.list_extend(items, word_items)

                    local buf_items =
                        get_buffer_word_completions(bufnr, line_text, col, line)
                    vim.list_extend(items, buf_items)

                    callback(nil, { isIncomplete = true, items = items })
                end)
            elseif method == "shutdown" then
                callback(nil, nil)
            end
        end,

        notify = function() end,
        is_closing = function()
            return false
        end,
        terminate = function() end,
    }
end

--- Attach the in-process completion LSP to the given input buffer.
--- @param bufnr integer
function M.attach(bufnr)
    Logger.debug("[LspServer] Attaching to buffer:", bufnr)

    vim.lsp.start({
        name = "agentic_input",
        cmd = function()
            ---@diagnostic disable-next-line: return-type-mismatch
            return M._make_handlers()
        end,
        root_dir = vim.fn.getcwd(),
    }, {
        bufnr = bufnr,
    })
end

return M
