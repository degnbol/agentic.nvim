local PiAgents = require("agentic.pi.pi_agents")
local assert = require("tests.helpers.assert")

--- @param op table
local function input_request(op)
    return {
        type = "extension_ui_request",
        id = "u1",
        method = "input",
        title = PiAgents.TITLE_PREFIX .. vim.json.encode(op),
    }
end

describe("agentic.pi.PiAgents", function()
    describe("parse", function()
        it("reads each operation from the extension's input", function()
            for _, op in ipairs({
                { op = "spawn", prompt = "p" },
                { op = "spawn", prompt = "p", model = "m", thinking = "low" },
                { op = "stop", id = "s2" },
                { op = "report", text = "done" },
                { op = "enter", branch = "b" },
                { op = "exit", base = "dev", origin = "/r" },
            }) do
                assert.same(op, PiAgents.parse(input_request(op)))
            end
        end)

        it("is nil for a missing or non-string field", function()
            assert.is_nil(PiAgents.parse(input_request({ op = "stop" })))
            assert.is_nil(
                PiAgents.parse(
                    input_request({ op = "send", to = "s2", text = "t" })
                )
            )
            assert.is_nil(PiAgents.parse(input_request({ op = "report" })))
            assert.is_nil(PiAgents.parse(input_request({ op = "fly" })))
            assert.is_nil(PiAgents.parse(input_request({ op = "enter" })))
            assert.is_nil(
                PiAgents.parse(input_request({ op = "exit", base = "dev" }))
            )
            assert.is_nil(PiAgents.parse(input_request({
                op = "spawn",
                prompt = "p",
                model = 1,
            })))
        end)

        it("is nil for other dialogs", function()
            assert.is_nil(PiAgents.parse({ method = "input", title = "Name?" }))
            assert.is_nil(PiAgents.parse({
                method = "select",
                title = PiAgents.TITLE_PREFIX .. '{"op":"stop","id":"s2"}',
            }))
            assert.is_nil(PiAgents.parse({
                method = "input",
                title = PiAgents.TITLE_PREFIX .. "{",
            }))
        end)
    end)

    describe("to_response", function()
        it("answers the reply, an empty object or the error", function()
            assert.same(
                { value = '{"id":"s2"}' },
                PiAgents.to_response({ id = "s2" }, nil)
            )
            assert.same({ value = "{}" }, PiAgents.to_response(nil, nil))
            assert.same({ value = "{}" }, PiAgents.to_response({}, nil))
            assert.same(
                { value = '{"error":"no"}' },
                PiAgents.to_response({ id = "s2" }, "no")
            )
        end)
    end)

    describe("short_id", function()
        it("keeps the last 8 characters, apart for ids of one time", function()
            local a = PiAgents.short_id("019a2c54-4fbc-73f1-8e0e-c640f76166cf")
            local b = PiAgents.short_id("019a2c54-4fbc-73f1-9a1b-0d3e5f7a8b9c")
            assert.equal("f76166cf", a)
            assert.equal("5f7a8b9c", b)
            assert.equal("abc", PiAgents.short_id("abc"))
        end)
    end)

    describe("note_command", function()
        it("runs the note command on one line that round-trips", function()
            --- @type agentic.pi.PiAgents.Note
            local note = {
                customType = "agent-report",
                text = 'line 1\nline "2"\n/path',
                from = "s1",
            }
            local command = PiAgents.note_command(note)
            local prefix = "/" .. PiAgents.NOTE_COMMAND .. " "
            assert.equal(prefix, command:sub(1, #prefix))
            assert.is_nil(command:find("\n", 1, true))
            assert.same(note, vim.json.decode(command:sub(#prefix + 1)))
        end)
    end)
end)
