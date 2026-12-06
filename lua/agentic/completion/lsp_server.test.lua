local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

local Child = require("tests.helpers.child")
local Deferred = require("tests.helpers.deferred")
local MiniTest = require("mini.test")
local LspServer = require("agentic.completion.lsp_server")
local SessionRegistry = require("agentic.session_registry")

--- Helper: call the textDocument/completion handler directly
--- @param handlers table LSP handlers from _make_handlers()
--- @param bufnr integer
--- @param line integer 0-indexed line
--- @param col integer 0-indexed column
--- @param trigger_char string|nil
--- @return table response { isIncomplete, items }
local function complete(handlers, bufnr, line, col, trigger_char)
    local result
    local deferred = Deferred.capture()
    MiniTest.finally(deferred.revert)
    handlers.request("textDocument/completion", {
        textDocument = { uri = vim.uri_from_bufnr(bufnr) },
        position = { line = line, character = col },
        context = trigger_char and { triggerCharacter = trigger_char } or nil,
    }, function(_err, res)
        result = res
    end)
    deferred.drain()
    return result
end

describe("agentic.completion.LspServer", function()
    --- @type integer
    local bufnr
    local handlers

    before_each(function()
        bufnr = vim.api.nvim_create_buf(false, true)
        vim.api.nvim_buf_set_name(bufnr, "agentic://test/input")
        handlers = LspServer._make_handlers()
    end)

    after_each(function()
        if bufnr and vim.api.nvim_buf_is_valid(bufnr) then
            vim.api.nvim_buf_delete(bufnr, { force = true })
        end
    end)

    describe("initialize", function()
        it("returns completionProvider capabilities", function()
            local result
            handlers.request("initialize", {}, function(_err, res)
                result = res
            end)

            assert.is_not_nil(result)
            assert.is_not_nil(result.capabilities.completionProvider)

            local provider = result.capabilities.completionProvider
            assert.are.same({ "/", "@", ":" }, provider.triggerCharacters)
            assert.is_false(provider.resolveProvider)
        end)
    end)

    it(
        "answers a URI no buffer holds with no items, making no buffer",
        function()
            local n_bufs = #vim.api.nvim_list_bufs()
            local result
            local deferred = Deferred.capture()
            MiniTest.finally(deferred.revert)
            handlers.request("textDocument/completion", {
                textDocument = { uri = "agentic://renamed-away/input" },
                position = { line = 0, character = 0 },
            }, function(_err, res)
                result = res
            end)
            deferred.drain()

            assert.same({ isIncomplete = false, items = {} }, result)
            assert.equal(n_bufs, #vim.api.nvim_list_bufs())
        end
    )

    describe("slash command completion", function()
        before_each(function()
            local SlashCommands = require("agentic.slash_commands")
            --- @type agentic.AvailableCommand[]
            local commands = {
                { name = "context", description = "Show context usage" },
                { name = "plan", description = "Create a plan" },
            }
            SlashCommands.setCommands(bufnr, commands)
        end)

        it("returns items when typing / on first line", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/c" })
            local result = complete(handlers, bufnr, 0, 2, "/")

            assert.is_not_nil(result)
            assert.is_true(#result.items > 0)

            -- Should include /context, /plan, and /new (auto-added)
            local labels = vim.tbl_map(function(item)
                return item.label
            end, result.items)
            assert.is_true(vim.tbl_contains(labels, "context"))
            assert.is_true(vim.tbl_contains(labels, "plan"))
            assert.is_true(vim.tbl_contains(labels, "new"))
        end)

        it("returns items with textEdit covering from col 0", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/con" })
            local result = complete(handlers, bufnr, 0, 4, nil)

            local context_item
            for _, item in ipairs(result.items) do
                if item.label == "context" then
                    context_item = item
                end
            end

            assert.is_not_nil(context_item)
            assert.equal(0, context_item.textEdit.range.start.character)
            assert.equal(4, context_item.textEdit.range["end"].character)
            assert.equal("/context", context_item.textEdit.newText)
        end)

        it("returns items when typing / on line 2", function()
            vim.api.nvim_buf_set_lines(
                bufnr,
                0,
                -1,
                false,
                { "first line", "/p" }
            )
            local result = complete(handlers, bufnr, 1, 2, "/")

            assert.is_true(#result.items > 0)

            -- textEdit should cover the / on line 1 (0-indexed)
            local first = result.items[1]
            assert.equal(1, first.textEdit.range.start.line)
            assert.equal(0, first.textEdit.range.start.character)
        end)

        it("returns items when / is after whitespace mid-line", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "Load /py" })
            local result = complete(handlers, bufnr, 0, 8, nil)

            assert.is_true(#result.items > 0)

            -- textEdit should cover from the / position
            local first = result.items[1]
            assert.equal(5, first.textEdit.range.start.character)
            assert.equal(8, first.textEdit.range["end"].character)
        end)

        it(
            "returns bare word items (not slash) when / has spaces after",
            function()
                vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/plan arg" })
                local result = complete(handlers, bufnr, 0, 9, nil)

                -- Bare word "arg" triggers word completion, not slash completion
                assert.is_true(#result.items > 0)
                -- filterText should be bare word (no slash prefix)
                local first = result.items[1]
                assert.is_false(first.filterText:match("^/") ~= nil)
            end
        )

        it("returns no slash items when typing a path (/tmp/)", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/tmp/" })
            local result = complete(handlers, bufnr, 0, 5, "/")

            -- Slash items insert "/" .. word; a path must produce none
            for _, item in ipairs(result.items) do
                assert.is_false(item.textEdit.newText:sub(1, 1) == "/")
            end
        end)

        it("returns no slash items mid-line path (foo /tmp/bar)", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "foo /tmp/bar" })
            local result = complete(handlers, bufnr, 0, 12, nil)

            for _, item in ipairs(result.items) do
                assert.is_false(item.textEdit.newText:sub(1, 1) == "/")
            end
        end)

        it("returns empty items when no commands stored", function()
            -- Use a fresh buffer with no commands
            local buf2 = vim.api.nvim_create_buf(false, true)
            vim.api.nvim_buf_set_name(buf2, "agentic://test/input2")
            vim.api.nvim_buf_set_lines(buf2, 0, -1, false, { "/p" })
            local result = complete(handlers, buf2, 0, 2, "/")

            assert.equal(0, #result.items)

            vim.api.nvim_buf_delete(buf2, { force = true })
        end)

        it("reads the requested buffer when focus moves first", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/" })
            local result
            local deferred = Deferred.capture()
            MiniTest.finally(deferred.revert)
            handlers.request("textDocument/completion", {
                textDocument = { uri = vim.uri_from_bufnr(bufnr) },
                position = { line = 0, character = 1 },
                context = { triggerCharacter = "/" },
            }, function(_err, res)
                result = res
            end)

            local scratch = vim.api.nvim_create_buf(false, true)
            MiniTest.finally(function()
                vim.api.nvim_buf_delete(scratch, { force = true })
            end)
            vim.api.nvim_set_current_buf(scratch)
            deferred.drain()

            local labels = vim.tbl_map(function(item)
                return item.label
            end, result.items)
            assert.is_true(vim.tbl_contains(labels, "context"))
            assert.is_true(vim.tbl_contains(labels, "plan"))
        end)
    end)

    describe("namespaced slash command completion", function()
        before_each(function()
            local SlashCommands = require("agentic.slash_commands")
            --- @type agentic.AvailableCommand[]
            local commands = {
                { name = "skill:review", description = "Review" },
                { name = "skill:implement", description = "Implement" },
                { name = "mcp:srv:tool", description = "Tool" },
                { name = "skill:plan", description = "Plan skill" },
                { name = "plan", description = "Create a plan" },
            }
            SlashCommands.setCommands(bufnr, commands)
        end)

        --- @param result table
        --- @return table<string, table> items by label
        local function by_label(result)
            local items = {}
            for _, item in ipairs(result.items) do
                items[item.label] = item
            end
            return items
        end

        it("offers the namespace once, not its commands", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/" })
            local items = by_label(complete(handlers, bufnr, 0, 1, "/"))

            assert.is_not_nil(items["skill:"])
            assert.equal("/skill:", items["skill:"].textEdit.newText)
            assert.equal("3 commands", items["skill:"].detail)
            assert.equal(9, items["skill:"].kind) -- Module
            assert.is_nil(items["skill:review"])
            assert.is_not_nil(items["plan"])
            assert.equal(14, items["plan"].kind) -- Keyword
        end)

        it("matches deeper commands at /sk by last segment only", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/sk" })
            local items = by_label(complete(handlers, bufnr, 0, 3, nil))

            assert.is_not_nil(items["skill:"])
            assert.equal("review", items["skill:review"].filterText)
        end)

        it("offers a word once when a deeper command ends in it", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "use pl" })
            local result = complete(handlers, bufnr, 0, 6, nil)

            local n_plan = 0
            for _, item in ipairs(result.items) do
                if item.textEdit.newText == "plan" then
                    n_plan = n_plan + 1
                end
            end
            assert.equal(1, n_plan)
        end)

        it("offers deeper commands by last segment, scored lower", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/impl" })
            local items = by_label(complete(handlers, bufnr, 0, 5, nil))

            local implement = items["skill:implement"]
            assert.equal("implement", implement.filterText)
            assert.equal("/skill:implement", implement.textEdit.newText)
            assert.is_true(implement.score_offset < items["plan"].score_offset)
            assert.equal("tool", items["mcp:srv:tool"].filterText)
        end)

        it("offers deeper commands below a typed namespace", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/mcp:to" })
            local items = by_label(complete(handlers, bufnr, 0, 7, nil))

            assert.equal("tool", items["srv:tool"].filterText)
            assert.equal("/mcp:srv:tool", items["srv:tool"].textEdit.newText)
            assert.is_nil(items["skill:implement"])
        end)

        it("offers nested namespaces one level at a time", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/mcp:" })
            local items = by_label(complete(handlers, bufnr, 0, 5, ":"))

            assert.are.same({ "srv:" }, vim.tbl_keys(items))
            assert.equal("1 command", items["srv:"].detail)
            assert.equal("/mcp:srv:", items["srv:"].textEdit.newText)
        end)

        it("replaces the whole name when a segment is partly typed", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/skill:re" })
            local items = by_label(complete(handlers, bufnr, 0, 9, nil))

            local review = items["review"]
            assert.equal(0, review.textEdit.range.start.character)
            assert.equal(9, review.textEdit.range["end"].character)
            assert.equal("/skill:review", review.textEdit.newText)
        end)

        it("offers bare words one level at a time", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "use sk" })
            local items = by_label(complete(handlers, bufnr, 0, 6, nil))
            assert.equal("skill:", items["skill:"].textEdit.newText)
            assert.equal("review", items["review"].textEdit.newText)
            assert.is_nil(items["skill:review"])

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "use skill:" })
            items = by_label(complete(handlers, bufnr, 0, 10, ":"))
            local review = items["review"]
            assert.equal(4, review.textEdit.range.start.character)
            assert.equal("skill:review", review.textEdit.newText)
        end)

        it("lists no files when : follows an @ path", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@lua:" })
            local result = complete(handlers, bufnr, 0, 5, ":")

            assert.equal(0, #result.items)
        end)

        it("offers nothing when : ends a prose word", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "Note:" })
            local result = complete(handlers, bufnr, 0, 5, ":")

            assert.equal(0, #result.items)
        end)

        it("offers the commands in a typed namespace", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "/skill:" })
            local items = by_label(complete(handlers, bufnr, 0, 7, ":"))

            assert.are.same(
                { "implement", "plan", "review" },
                vim.fn.sort(vim.tbl_keys(items))
            )
            local review = items["review"]
            assert.equal("review", review.filterText)
            assert.equal("Review", review.detail)
            assert.equal(0, review.textEdit.range.start.character)
            assert.equal(7, review.textEdit.range["end"].character)
            assert.equal("/skill:review", review.textEdit.newText)
        end)
    end)

    describe("bare word slash command completion", function()
        before_each(function()
            local SlashCommands = require("agentic.slash_commands")
            --- @type agentic.AvailableCommand[]
            local commands = {
                { name = "pymol", description = "Load PyMOL skill" },
                { name = "plan", description = "Create a plan" },
            }
            SlashCommands.setCommands(bufnr, commands)
        end)

        it("returns items when typing bare word", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "Load py" })
            local result = complete(handlers, bufnr, 0, 7, nil)

            assert.is_true(#result.items > 0)

            -- Both label and filterText are bare words (no / prefix)
            local first = result.items[1]
            assert.is_false(first.label:match("^/") ~= nil)
            assert.is_false(first.filterText:match("^/") ~= nil)
        end)

        it("inserts bare word via textEdit (no slash prefix)", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "Load py" })
            local result = complete(handlers, bufnr, 0, 7, nil)

            local pymol_item
            for _, item in ipairs(result.items) do
                if item.label == "pymol" then
                    pymol_item = item
                end
            end

            assert.is_not_nil(pymol_item)
            assert.equal(5, pymol_item.textEdit.range.start.character)
            assert.equal(7, pymol_item.textEdit.range["end"].character)
            assert.equal("pymol", pymol_item.textEdit.newText)
        end)

        it("requires at least 2 characters", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "p" })
            local result = complete(handlers, bufnr, 0, 1, nil)

            assert.equal(0, #result.items)
        end)

        it("included alongside slash items when both match", function()
            -- "use /py" has both a slash token and a bare word "use"
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "use /py" })
            local result = complete(handlers, bufnr, 0, 7, "/")

            -- Slash items come from "/py", bare word items would need
            -- a word without / — but cursor is on "/py" so no bare word.
            -- Just verify slash items are present.
            assert.is_true(#result.items > 0)
            local has_slash = false
            for _, item in ipairs(result.items) do
                if item.filterText and not item.filterText:match("^/") then
                    has_slash = true
                end
            end
            assert.is_true(has_slash)
        end)
    end)

    describe("file completion", function()
        local fs_scandir_stub
        local fs_scandir_next_stub
        local fs_stat_stub
        local cwd_of_buf_stub

        --- Stub fs_scandir/fs_scandir_next to return controlled entries.
        --- @param entries {[1]: string, [2]: string}[] name, type pairs
        local function stub_dir_entries(entries)
            local idx = 0
            fs_scandir_stub:returns("handle")
            fs_scandir_next_stub:invokes(function()
                idx = idx + 1
                if idx > #entries then
                    return nil
                end
                return entries[idx][1], entries[idx][2]
            end)
        end

        before_each(function()
            fs_scandir_stub = spy.stub(vim.uv, "fs_scandir")
            fs_scandir_next_stub = spy.stub(vim.uv, "fs_scandir_next")
            fs_stat_stub = spy.stub(vim.uv, "fs_stat")
            fs_stat_stub:returns({ type = "file" })
            cwd_of_buf_stub = spy.stub(SessionRegistry, "cwd_of_buf")
            cwd_of_buf_stub:returns("/session/cwd")
        end)

        after_each(function()
            fs_scandir_stub:revert()
            fs_scandir_next_stub:revert()
            fs_stat_stub:revert()
            cwd_of_buf_stub:revert()
        end)

        it("lists the session cwd when typing @ at line start", function()
            stub_dir_entries({
                { "src", "directory" },
                { "README.md", "file" },
            })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@" })
            local result = complete(handlers, bufnr, 0, 1, "@")

            assert.equal(2, #result.items)
            assert.equal(bufnr, cwd_of_buf_stub.calls[1][1])
            assert.equal("/session/cwd", fs_scandir_stub.calls[1][1])
        end)

        it("lists home for a ~/ prefix and keeps the prefix", function()
            stub_dir_entries({ { "notes.md", "file" } })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@~/" })
            local result = complete(handlers, bufnr, 0, 3, "/")

            assert.equal(vim.fs.normalize("~"), fs_scandir_stub.calls[1][1])
            assert.equal("@~/notes.md", result.items[1].textEdit.newText)
        end)

        it("lists an absolute prefix as typed", function()
            stub_dir_entries({ { "hosts", "file" } })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@/etc/" })
            local result = complete(handlers, bufnr, 0, 6, "/")

            assert.equal("/etc", fs_scandir_stub.calls[1][1])
            assert.equal("@/etc/hosts", result.items[1].textEdit.newText)
        end)

        it("lists subdirectory entries when path has trailing /", function()
            stub_dir_entries({
                { "main.lua", "file" },
                { "utils.lua", "file" },
            })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@src/" })
            local result = complete(handlers, bufnr, 0, 5, "/")

            assert.equal(2, #result.items)
            assert.equal("/session/cwd/src", fs_scandir_stub.calls[1][1])
            -- filterText includes directory prefix
            assert.equal("src/main.lua", result.items[1].filterText)
        end)

        it("returns items when @ is after whitespace", function()
            stub_dir_entries({ { "file.txt", "file" } })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "add this @fi" })
            local result = complete(handlers, bufnr, 0, 12, "@")

            assert.is_true(#result.items > 0)
        end)

        it("returns textEdit from @ position with @ prefix", function()
            stub_dir_entries({ { "src", "directory" } })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@sr" })
            local result = complete(handlers, bufnr, 0, 3, "@")

            local first = result.items[1]
            assert.is_not_nil(first.textEdit)
            assert.equal(0, first.textEdit.range.start.character)
            assert.equal(3, first.textEdit.range["end"].character)
            assert.equal("@src/", first.textEdit.newText)
        end)

        it("directories have trailing / and Folder kind", function()
            stub_dir_entries({
                { "src", "directory" },
                { "README.md", "file" },
            })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@" })
            local result = complete(handlers, bufnr, 0, 1, "@")

            local dir_item, file_item
            for _, item in ipairs(result.items) do
                if item.label == "src/" then
                    dir_item = item
                elseif item.label == "README.md" then
                    file_item = item
                end
            end

            assert.is_not_nil(dir_item)
            assert.equal(19, dir_item.kind) -- Folder
            assert.equal("@src/", dir_item.textEdit.newText)

            assert.is_not_nil(file_item)
            assert.equal(17, file_item.kind) -- File
            assert.equal("@README.md", file_item.textEdit.newText)
        end)

        it("sorts non-dot before dot, dirs before files", function()
            stub_dir_entries({
                { ".hidden", "file" },
                { "visible.txt", "file" },
                { ".config", "directory" },
                { "src", "directory" },
            })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@" })
            local result = complete(handlers, bufnr, 0, 1, "@")

            local sort_keys = vim.tbl_map(function(item)
                return item.sortText
            end, result.items)

            -- Non-dot dir < non-dot file < dot dir < dot file
            local sorted = vim.deepcopy(sort_keys)
            table.sort(sorted)
            assert.are.same(sorted, sort_keys)

            -- Verify order: src/ < visible.txt < .config/ < .hidden
            assert.equal("src/", result.items[1].label)
            assert.equal("visible.txt", result.items[2].label)
            assert.equal(".config/", result.items[3].label)
            assert.equal(".hidden", result.items[4].label)
        end)

        it("excludes .git entries", function()
            stub_dir_entries({
                { ".git", "directory" },
                { "src", "directory" },
                { ".gitignore", "file" },
            })

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@" })
            local result = complete(handlers, bufnr, 0, 1, "@")

            assert.equal(2, #result.items)
            local labels = vim.tbl_map(function(item)
                return item.label
            end, result.items)
            assert.is_false(vim.tbl_contains(labels, ".git/"))
            assert.is_true(vim.tbl_contains(labels, ".gitignore"))
        end)

        it("resolves symlinks to determine directory type", function()
            stub_dir_entries({ { "link-to-dir", "link" } })
            fs_stat_stub:invokes(function()
                return { type = "directory" }
            end)

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@" })
            local result = complete(handlers, bufnr, 0, 1, "@")

            assert.equal(1, #result.items)
            assert.equal("link-to-dir/", result.items[1].label)
            assert.equal(19, result.items[1].kind) -- Folder
        end)

        it("returns empty when @ is mid-word (no whitespace before)", function()
            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "foo@bar" })
            local result = complete(handlers, bufnr, 0, 7, "@")

            assert.equal(0, #result.items)
        end)

        it("returns empty when directory doesn't exist", function()
            fs_scandir_stub:returns(nil)

            vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { "@nonexistent/" })
            local result = complete(handlers, bufnr, 0, 14, "/")

            assert.equal(0, #result.items)
        end)
    end)

    -- The client converts positions and ranges with its offset encoding,
    -- which calling the handler directly skips. `buf_request_sync` would
    -- `vim.wait` and let mini.test re-enter sibling cases, so these run in a
    -- child neovim.
    describe("through the LSP client", function()
        local child = Child.new()

        before_each(function()
            child.setup()
            child.lua([[
                local input = vim.api.nvim_get_current_buf()
                vim.api.nvim_buf_set_name(input, "agentic://test/input")
                local chat = vim.api.nvim_create_buf(false, true)
                vim.api.nvim_buf_set_lines(chat, 0, -1, false, {
                    "the structure is here",
                })
                require("agentic.states").setChatBufnr(input, chat)
                require("agentic.completion.lsp_server").attach(input)

                --- Request completion at the end of `text` and apply the
                --- "structure" item; the result lands in `_G.completed_line`.
                --- @param text string
                _G.complete_structure = function(text)
                    vim.api.nvim_buf_set_lines(input, 0, -1, false, { text })
                    local client = vim.lsp.get_clients({ bufnr = input })[1]
                    local params = {
                        textDocument = { uri = vim.uri_from_bufnr(input) },
                        position = {
                            line = 0,
                            character = vim.str_utfindex(
                                text,
                                client.offset_encoding
                            ),
                        },
                    }
                    client:request(
                        "textDocument/completion",
                        params,
                        function(_err, result)
                            _G.completed_line = vim.NIL
                            for _, item in ipairs(result.items) do
                                if item.label == "structure" then
                                    vim.lsp.util.apply_text_edits(
                                        { item.textEdit },
                                        input,
                                        client.offset_encoding
                                    )
                                    _G.completed_line = vim.api.nvim_buf_get_lines(
                                        input, 0, 1, false
                                    )[1]
                                end
                            end
                        end,
                        input
                    )
                end
            ]])
        end)

        after_each(child.stop)

        --- @param text string
        --- @return string|nil line
        local function complete_structure(text)
            child.lua("_G.complete_structure(...)", { text })
            for _ = 1, 50 do
                if child.lua_get("_G.completed_line ~= nil") then
                    break
                end
                vim.uv.sleep(10)
            end
            return child.lua_get("_G.completed_line")
        end

        it("replaces the typed word after multi-byte characters", function()
            assert.equal(
                "see → a — structure",
                complete_structure("see → a — stru")
            )
        end)
    end)

    describe("shutdown", function()
        it("responds without error", function()
            local called = false
            handlers.request("shutdown", {}, function(err, _res)
                called = true
                assert.is_nil(err)
            end)
            assert.is_true(called)
        end)
    end)
end)
