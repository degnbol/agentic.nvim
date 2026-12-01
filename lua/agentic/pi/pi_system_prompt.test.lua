local assert = require("tests.helpers.assert")
local PiSystemPrompt = require("agentic.pi.pi_system_prompt")

describe("agentic.pi.PiSystemPrompt", function()
    describe("text", function()
        it(
            "gives a leading message as its content then its sections",
            function()
                local message = {
                    role = "system",
                    content = "",
                    sections = {
                        preamble = "Host.",
                        cwd = "<cwd>\n/w\n</cwd>",
                        rules = "<rules>\n- a\n</rules>",
                    },
                }
                assert.equal(
                    "Host.\n\n<rules>\n- a\n</rules>\n\n<cwd>\n/w\n</cwd>",
                    PiSystemPrompt.text(
                        message,
                        { "preamble", "rules", "cwd" },
                        true
                    )
                )
            end
        )

        it("frames each section of a later message by name", function()
            local message = {
                role = "system",
                content = { { type = "text", text = "Also." } },
                sections = {
                    skills = "<skills>\nx\n</skills>",
                    rules = vim.NIL,
                },
            }
            assert.equal(
                'Also.\n\nUpdated system prompt section "skills":\n\n'
                    .. '<skills>\nx\n</skills>\n\nRemoved system prompt section "rules".',
                PiSystemPrompt.text(message, { "skills", "rules" }, false)
            )
        end)

        it("gives an empty text for a message with no prompt", function()
            local message = { role = "system", content = "" }
            assert.equal("", PiSystemPrompt.text(message, {}, true))
            assert.equal("", PiSystemPrompt.text(message, {}, false))
        end)
    end)

    describe("mark_files", function()
        it("replaces each file copy with its path, in order", function()
            local text = "Host.\n\nUser.\n\n<project_context>\n"
                .. '<project_instructions path="/p/AGENTS.md">\nUser.\n'
                .. "</project_instructions>\n</project_context>"
            assert.equal(
                "`~/pi/SYSTEM.md`\n\n`/u/SYSTEM.md`\n\n<project_context>\n"
                    .. '<project_instructions path="/p/AGENTS.md">\n`/p/AGENTS.md`\n'
                    .. "</project_instructions>\n</project_context>",
                PiSystemPrompt.mark_files(text, {
                    { path = vim.env.HOME .. "/pi/SYSTEM.md", text = "Host." },
                    { path = "/u/SYSTEM.md", text = "User." },
                    { path = "/p/AGENTS.md", text = "User." },
                })
            )
        end)

        it("leaves a text that is not found, or empty, as it is", function()
            assert.equal(
                "a b",
                PiSystemPrompt.mark_files("a b", {
                    { path = "/x", text = "c" },
                    { path = "/y", text = "" },
                })
            )
        end)
    end)
end)
