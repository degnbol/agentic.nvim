local assert = require("tests.helpers.assert")
local PiPermission = require("agentic.pi.pi_permission")

describe("agentic.pi.PiPermission", function()
    --- @type agentic.pi.PiPermission.Request
    local record = {
        toolCallId = "call-1",
        toolName = "edit",
        input = { path = "src/a.lua", edits = {} },
        cwd = "/repo",
        causes = { { code = "grant", text = "the grant check", subject = "x" } },
    }

    --- The prompt the extension opens after a request record.
    --- @param options string[]|nil
    --- @return table request An `extension_ui_request`
    local function prompt(options)
        return {
            type = "extension_ui_request",
            id = "ui-1",
            method = "select",
            title = "Allow edit: src/a.lua",
            options = options or {
                "Allow once",
                "Allow always",
                "Reject once",
                "Reject always",
            },
        }
    end

    describe("is_prompt", function()
        it("pairs a select with the labels and a request record", function()
            assert.is_true(PiPermission.is_prompt(prompt(), record))
        end)

        it("is false without a request record", function()
            assert.is_false(PiPermission.is_prompt(prompt(), nil))
        end)

        it("is false for another extension's select", function()
            assert.is_false(
                PiPermission.is_prompt(prompt({ "Yes", "No" }), record)
            )
        end)
    end)

    describe("to_request", function()
        it("resolves the path and offers the four options", function()
            local request = PiPermission.to_request("s1", record)

            assert.equal("s1", request.sessionId)
            assert.same({
                toolCallId = "call-1",
                kind = "edit",
                rawInput = { path = "/repo/src/a.lua", edits = {} },
            }, request.toolCall)
            assert.same(
                { "allow_once", "allow_always", "reject_once", "reject_always" },
                vim.tbl_map(function(option)
                    return option.kind
                end, request.options)
            )
            assert.same(record.causes, request.causes)
            assert.equal("/repo", request.cwd)
            assert.equal("src/a.lua", record.input.path)
        end)
    end)

    describe("to_response", function()
        it("answers with the option's label, or cancels", function()
            assert.same(
                { value = "Allow always" },
                PiPermission.to_response("allow_always")
            )
            assert.same({ cancelled = true }, PiPermission.to_response(nil))
            assert.same(
                { cancelled = true },
                PiPermission.to_response("plan_implement")
            )
        end)
    end)

    describe("shell_facts", function()
        --- @param input table
        --- @return agentic.pi.PiPermission.Decision
        local function decision(input)
            return {
                toolCallId = "c",
                allow = true,
                causes = {},
                input = input,
                readOnly = true,
                leaves = { { name = "ls", argv = {}, argvDynamic = {} } },
                effects = {},
            }
        end

        it("gives what the decision found in a shell call", function()
            assert.same({
                read_only = true,
                leaves = { { name = "ls", argv = {}, argvDynamic = {} } },
                effects = {},
            }, PiPermission.shell_facts(
                decision({ command = "ls" })
            ))
        end)

        it("is nil for a call that is not a shell call", function()
            assert.is_nil(PiPermission.shell_facts(decision({ path = "a" })))
        end)
    end)
end)
