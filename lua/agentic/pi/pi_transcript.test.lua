local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")
local Attachments = require("agentic.attachments")
local Glyphs = require("agentic.glyphs")
local PiTranscript = require("agentic.pi.pi_transcript")

--- A writer that records its calls and tracks tool call blocks as
--- `MessageWriter` does.
--- @return table writer `calls` holds `{ name, args... }` per call
local function stub_writer()
    --- @type table<string, any>
    local writer = { calls = {}, tool_call_blocks = {} }
    for _, name in ipairs({
        "write_user_prompt",
        "write_message",
        "write_thought_chunk",
        "write_system_message",
        "write_agent_note",
        "write_notice",
        "flush_thought_run",
    }) do
        writer[name] = function(_, ...)
            table.insert(writer.calls, { name, ... })
        end
    end
    function writer:write_tool_call_block(block)
        table.insert(self.calls, { "write_tool_call_block", block })
        self.tool_call_blocks[block.tool_call_id] = vim.deepcopy(block)
    end
    function writer:update_tool_call_block(update)
        table.insert(self.calls, { "update_tool_call_block", update })
        local tracker = self.tool_call_blocks[update.tool_call_id]
        self.tool_call_blocks[update.tool_call_id] =
            vim.tbl_deep_extend("force", tracker, update)
    end
    return writer
end

--- `entries` linked into one chain: each gets the id `e<i>` unless it has
--- one, and the previous entry as its parent.
--- @param entries table[]
--- @return table[]
local function chain(entries)
    --- @type string|vim.NIL
    local parent = vim.NIL
    for i, entry in ipairs(entries) do
        entry.id = entry.id or ("e" .. i)
        entry.parentId = parent
        parent = entry.id
    end
    return entries
end

--- @param role string
--- @param fields table
--- @return table entry
local function message(role, fields)
    return {
        type = "message",
        message = vim.tbl_extend("force", { role = role }, fields),
    }
end

--- The calls of `writer` named `name`.
--- @param writer table
--- @param name string
--- @return table[]
local function calls_of(writer, name)
    return vim.tbl_filter(function(call)
        return call[1] == name
    end, writer.calls)
end

--- @param branch table[]
--- @param opts table|nil Fields over the default options
--- @return table writer
local function replay(branch, opts)
    local writer = stub_writer()
    PiTranscript.replay(
        writer --[[@as agentic.ui.MessageWriter]],
        branch,
        vim.tbl_extend("force", {
            cwd = "/w",
            section_keys = {},
            system_prompt_preset = function()
                return nil
            end,
            on_tool_call = function() end,
        }, opts or {})
    )
    return writer
end

describe("agentic.pi.PiTranscript", function()
    describe("branch", function()
        it("follows the parent chain from the leaf, root first", function()
            local entries = {
                { id = "a", parentId = vim.NIL },
                { id = "b", parentId = "a" },
                { id = "c", parentId = "b" },
                { id = "d", parentId = "b" },
                { id = "e", parentId = "d" },
            }
            local ids = vim.tbl_map(function(entry)
                return entry.id
            end, PiTranscript.branch(entries, "e"))
            assert.same({ "a", "b", "d", "e" }, ids)
        end)

        it("is empty without a leaf", function()
            assert.same({}, PiTranscript.branch({ { id = "a" } }, nil))
        end)
    end)

    describe("user_entry_id", function()
        --- @param id string
        --- @param content string|table[]
        --- @return table
        local function user(id, content)
            return {
                type = "message",
                id = id,
                message = { role = "user", content = content },
            }
        end
        local branch = {
            user("u1", "<file>x</file>\nfirst"),
            { type = "message", id = "a1", message = { role = "assistant" } },
            user("u2", { { type = "image" } }),
        }

        it(
            "matches the n-th user entry whose text ends with the input",
            function()
                assert.equal(
                    "u1",
                    PiTranscript.user_entry_id(branch, 1, "first")
                )
                assert.is_nil(PiTranscript.user_entry_id(branch, 1, "other"))
                assert.is_nil(PiTranscript.user_entry_id(branch, 3, "first"))
            end
        )

        it("matches an entry with an empty input, as of an image", function()
            assert.equal("u2", PiTranscript.user_entry_id(branch, 2, ""))
        end)
    end)

    describe("section_keys", function()
        it("reads the section order of each system message", function()
            local line = '{"type":"response","command":"get_entries",'
                .. '"success":true,"data":{"entries":['
                .. '{"type":"message","id":"u","message":{"role":"user","content":"x"}},'
                .. '{"type":"message","id":"s","message":{"role":"system",'
                .. '"content":"","sections":{"zeta":"1","alpha":null,"mid":"2"}}}'
                .. '],"leafId":"s"}}'
            local entries = vim.json.decode(line).data.entries
            assert.same(
                { s = { "zeta", "alpha", "mid" } },
                PiTranscript.section_keys(entries, line)
            )
        end)
    end)

    describe("replay", function()
        it("writes a user entry's input and its attachment rows", function()
            local text = table.concat({
                Attachments.selection({
                    lines = { "local x = 1" },
                    start_line = 3,
                    end_line = 3,
                    file_path = "/tmp/a.lua",
                    file_type = "lua",
                }),
                Attachments.file("/tmp/b"),
                "fix this",
            }, "\n\n")
            local writer = replay(chain({
                message(
                    "user",
                    { content = { { type = "text", text = text } } }
                ),
            }))

            assert.same({
                {
                    "write_user_prompt",
                    "fix this",
                    {
                        "\n- **Selected code**:\n",
                        "```lua /tmp/a.lua#L3-L3\nlocal x = 1\n```",
                        "\n- **Referenced files**:",
                        "  - @/tmp/b",
                    },
                    nil,
                    { text = "fix this", entry_id = "e1" },
                },
                { "flush_thought_run" },
            }, writer.calls)
        end)

        it("gives a prompt the author its author entry names", function()
            local writer = replay(chain({
                {
                    type = "custom",
                    customType = "agentic-prompt-author",
                    data = { author = "agent" },
                },
                message("user", { content = "task" }),
                message("user", { content = "next" }),
            }))

            local prompts = calls_of(writer, "write_user_prompt")
            assert.equal("agent", prompts[1][4])
            assert.is_nil(prompts[2][4])
        end)

        it(
            "writes an assistant message's parts in order, and a call's result",
            function()
                local on_tool_call = spy.new(function() end)
                local writer = replay(
                    chain({
                        message("assistant", {
                            content = {
                                { type = "thinking", thinking = "hmm" },
                                { type = "text", text = "Listing." },
                                {
                                    type = "toolCall",
                                    id = "t1",
                                    name = "bash",
                                    arguments = { command = "ls" },
                                },
                            },
                        }),
                        message("toolResult", {
                            toolCallId = "t1",
                            toolName = "bash",
                            content = { { type = "text", text = "out" } },
                            isError = false,
                            durationMs = 12,
                        }),
                    }),
                    { on_tool_call = on_tool_call }
                )

                assert.same(
                    {
                        "write_thought_chunk",
                        "write_message",
                        "write_tool_call_block",
                        "update_tool_call_block",
                        "flush_thought_run",
                    },
                    vim.tbl_map(function(call)
                        return call[1]
                    end, writer.calls)
                )
                assert.equal("hmm", writer.calls[1][2].content.text)
                assert.equal("Listing.", writer.calls[2][2].content.text)
                assert.same({
                    tool_call_id = "t1",
                    kind = "execute",
                    argument = "ls",
                    status = "pending",
                }, writer.calls[3][2])
                assert.equal(1, on_tool_call.call_count)
                local tracker = on_tool_call.calls[1][1]
                assert.equal("completed", tracker.status)
                assert.equal("ls", tracker.argument)
                assert.same({ "out" }, tracker.body)
                assert.equal(12, tracker.duration_ms)
            end
        )

        it("gives an edit the diff of its result's patch", function()
            local writer = replay(chain({
                message("assistant", {
                    content = {
                        {
                            type = "toolCall",
                            id = "t1",
                            name = "edit",
                            arguments = {
                                path = "a.txt",
                                edits = { { oldText = "b", newText = "B" } },
                            },
                        },
                    },
                }),
                message("toolResult", {
                    toolCallId = "t1",
                    toolName = "edit",
                    content = { { type = "text", text = "Edited." } },
                    details = {
                        diff = "",
                        patch = "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n",
                    },
                    isError = false,
                    durationMs = 3,
                }),
            }))

            local block = calls_of(writer, "write_tool_call_block")[1][2]
            assert.equal("/w/a.txt", block.argument)
            assert.same({
                hunks = {
                    {
                        old_lines = { "a", "b" },
                        new_lines = { "a", "B" },
                        old_start = 1,
                        new_start = 1,
                    },
                },
            }, block.diff)
        end)

        it("gives a failed edit without a patch one hunk per edit", function()
            local writer = replay(chain({
                message("assistant", {
                    content = {
                        {
                            type = "toolCall",
                            id = "t1",
                            name = "edit",
                            arguments = {
                                path = "a.txt",
                                edits = {
                                    { oldText = "x\ny", newText = "X" },
                                    { oldText = "z", newText = "Z\nZ2" },
                                },
                            },
                        },
                    },
                }),
                message("toolResult", {
                    toolCallId = "t1",
                    toolName = "edit",
                    content = { { type = "text", text = "No match." } },
                    isError = true,
                    durationMs = 1,
                }),
            }))

            local block = calls_of(writer, "write_tool_call_block")[1][2]
            assert.same({
                hunks = {
                    { old_lines = { "x", "y" }, new_lines = { "X" } },
                    { old_lines = { "z" }, new_lines = { "Z", "Z2" } },
                },
            }, block.diff)
            local update = calls_of(writer, "update_tool_call_block")[1][2]
            assert.equal("failed", update.status)
            assert.same({ "No match." }, update.failure_reason)
        end)

        it("puts a permission decision on its call's block", function()
            local decision = {
                toolCallId = "t1",
                allow = true,
                causes = { { kind = "rule", text = "ls" } },
                input = { command = "ls" },
                readOnly = true,
                leaves = {},
                effects = {},
            }
            local writer = replay(chain({
                message("assistant", {
                    content = {
                        {
                            type = "toolCall",
                            id = "t1",
                            name = "bash",
                            arguments = { command = "ls" },
                        },
                    },
                }),
                {
                    type = "custom",
                    customType = "agentic-permission",
                    data = decision,
                },
                {
                    type = "custom",
                    customType = "agentic-permission",
                    data = vim.tbl_extend(
                        "force",
                        decision,
                        { toolCallId = "gone" }
                    ),
                },
            }))

            local updates = calls_of(writer, "update_tool_call_block")
            assert.equal(1, #updates)
            assert.same({
                tool_call_id = "t1",
                causes = decision.causes,
                shell_facts = { read_only = true, leaves = {}, effects = {} },
            }, updates[1][2])
        end)

        it(
            "writes system messages, the first with the next model's preset",
            function()
                local preset = spy.new(function(model)
                    return model == "bridge/opus" and "Claude Code" or nil
                end)
                local writer = replay(
                    chain({
                        {
                            type = "custom",
                            customType = "agentic-file-copies",
                            data = {
                                files = { { path = "/s.md", text = "Host." } },
                            },
                        },
                        message("system", {
                            content = "Host.",
                            sections = { b = "B", a = "A" },
                        }),
                        message("user", { content = "hi" }),
                        message("assistant", {
                            provider = "bridge",
                            model = "opus",
                            content = {},
                        }),
                        message("system", {
                            content = "",
                            sections = { a = vim.NIL },
                            toolsAdded = { { name = "read" } },
                        }),
                    }),
                    {
                        section_keys = { e2 = { "b", "a" }, e5 = { "a" } },
                        system_prompt_preset = preset,
                    }
                )

                local systems = calls_of(writer, "write_system_message")
                assert.same({
                    text = "`/s.md`\n\nB\n\nA",
                    update = false,
                    preset = "Claude Code",
                    tools_added = {},
                    tools_removed = {},
                }, systems[1][2])
                assert.same({
                    text = 'Removed system prompt section "a".',
                    update = true,
                    tools_added = { "read" },
                    tools_removed = {},
                }, systems[2][2])
                assert.equal("bridge/opus", preset.calls[1][1])
            end
        )

        it("writes agent notes and skips other custom messages", function()
            local writer = replay(chain({
                {
                    type = "custom_message",
                    customType = "agent-report",
                    content = "Report: done",
                    details = { from = "p-2", text = "done", title = "Fix" },
                },
                {
                    type = "custom_message",
                    customType = "agent-undelivered",
                    content = "Message to agent p-3 not delivered",
                    details = { to = "p-3", reason = "gone", text = "hi" },
                },
                {
                    type = "custom_message",
                    customType = "trigger",
                    content = "x",
                },
            }))

            assert.same({
                {
                    "write_agent_note",
                    {
                        customType = "agent-report",
                        from = "p-2",
                        text = "done",
                        title = "Fix",
                    },
                    true,
                },
                {
                    "write_agent_note",
                    {
                        customType = "agent-undelivered",
                        to = "p-3",
                        reason = "gone",
                        text = "hi",
                    },
                    true,
                },
                { "flush_thought_run" },
            }, writer.calls)
        end)

        it("writes a compaction and a rename as notices", function()
            local writer = replay(chain({
                {
                    type = "compaction",
                    summary = "<summary>\nS\n</summary>",
                    details = { summary = "S\nT" },
                },
                { type = "session_info", name = "Named" },
            }))

            local notices = calls_of(writer, "write_notice")
            assert.same({
                glyph = Glyphs.COMMAND.compact,
                title = "Conversation compacted",
                fold_body = { "S", "T" },
                mid_turn = true,
            }, notices[1][2])
            assert.same({
                glyph = Glyphs.COMMAND.rename,
                title = "Named",
                mid_turn = true,
            }, notices[2][2])
        end)

        it("skips entries the live chat does not show", function()
            local writer = replay(chain({
                { type = "branch_summary", summary = "s" },
                { type = "model_change", provider = "p", modelId = "m" },
                { type = "thinking_level_change", thinkingLevel = "high" },
                { type = "label", targetId = "e1", label = "l" },
                { type = "context_edit" },
                { type = "usage" },
                { type = "custom", customType = "pi.virtual-model-state" },
                {
                    type = "custom",
                    customType = "agentic-permission-request",
                    data = {},
                },
                message("bashExecution", { command = "ls" }),
                { type = "something_new" },
            }))

            assert.same({ { "flush_thought_run" } }, writer.calls)
        end)
    end)
end)
