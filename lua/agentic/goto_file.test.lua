local MiniTest = require("mini.test")
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

describe("agentic.GotoFile", function()
    local GotoFile = require("agentic.goto_file")
    local SessionManager = require("agentic.session_manager")
    local SessionRegistry = require("agentic.session_registry")

    --- @type string
    local skill_md
    --- @type TestStub
    local owner_stub

    --- Session stub whose provider advertised the skill `x` at `skill_md`, a
    --- prompt template, a skill and a template both named `both`, and a
    --- command without a path.
    --- @return table session
    local function owner()
        return {
            _available_commands = {
                { name = "skill:x", description = "", path = skill_md },
                {
                    name = "template",
                    description = "",
                    path = "/prompts/template.md",
                },
                {
                    name = "skill:both",
                    description = "",
                    path = "/skills/both/SKILL.md",
                },
                {
                    name = "both",
                    description = "",
                    path = "/prompts/both.md",
                },
                { name = "plain", description = "" },
            },
            command_path = SessionManager.command_path,
        }
    end

    --- Make a scratch buffer holding `line` current, the cursor at `col`.
    --- @param line string
    --- @param col integer 0-based byte column
    --- @return integer bufnr
    local function show(line, col)
        local bufnr = vim.api.nvim_create_buf(false, true)
        MiniTest.finally(function()
            for _, buf in ipairs({ bufnr, vim.fn.bufnr(skill_md) }) do
                if vim.api.nvim_buf_is_valid(buf) then
                    vim.api.nvim_buf_delete(buf, { force = true })
                end
            end
        end)
        vim.api.nvim_set_current_buf(bufnr)
        vim.api.nvim_buf_set_lines(bufnr, 0, -1, false, { line })
        vim.api.nvim_win_set_cursor(0, { 1, col })
        return bufnr
    end

    before_each(function()
        skill_md = vim.fn.tempname() .. "-SKILL.md"
        vim.fn.writefile({ "# x" }, skill_md)

        owner_stub = spy.stub(SessionRegistry, "owner_of_buf")
        owner_stub:returns(owner())
    end)

    after_each(function()
        owner_stub:revert()
        vim.fn.delete(skill_md)
    end)

    describe("resolve", function()
        it("gives the reported SKILL.md for /name", function()
            show("", 0)

            assert.equal(skill_md, GotoFile.resolve("/x"))
        end)

        it("gives the file of the command /name", function()
            show("", 0)

            assert.equal("/prompts/template.md", GotoFile.resolve("/template"))
        end)

        it("prefers the command /name to the skill name", function()
            show("", 0)

            assert.equal("/prompts/both.md", GotoFile.resolve("/both"))
        end)

        it("gives the skill for /skill:name over a command name", function()
            show("/skill:both", 1)

            assert.equal("/skills/both/SKILL.md", GotoFile.resolve("/skill"))
        end)

        it("gives the reported SKILL.md for /skill:name", function()
            show("run `/skill:x` now", 6)

            assert.equal(skill_md, GotoFile.resolve("/skill"))
        end)

        it("gives the SKILL.md for /skill:name before punctuation", function()
            show("see /skill:x.", 5)

            assert.equal(skill_md, GotoFile.resolve("/skill"))
        end)

        it("gives the SKILL.md with the cursor on the name part", function()
            show("run /skill:x now", 11)

            assert.equal(skill_md, GotoFile.resolve("x"))
        end)

        it("gives the reported SKILL.md for a bare skill name", function()
            show("", 0)

            assert.equal(skill_md, GotoFile.resolve("x"))
        end)

        it("gives the skill, not the command, for a bare name", function()
            show("", 0)

            assert.equal("/skills/both/SKILL.md", GotoFile.resolve("both"))
        end)

        for _, fname in ipairs({
            "/missing",
            "missing",
            "template",
            "/a/b",
            "/plain",
        }) do
            it("returns " .. fname .. " unchanged", function()
                show("", 0)

                assert.equal(fname, GotoFile.resolve(fname))
            end)
        end

        it("returns /skill:missing unchanged", function()
            show("/skill:missing", 1)

            assert.equal("/skill", GotoFile.resolve("/skill"))
        end)

        it("returns the name unchanged without an owner", function()
            owner_stub:returns(nil)

            assert.equal("/x", GotoFile.resolve("/x"))
        end)
    end)

    it("makes gf open a skill from an AgenticInput buffer", function()
        owner_stub:revert()
        local session_id = 1000
        SessionRegistry.by_id[session_id] = owner()
        MiniTest.finally(function()
            SessionRegistry.by_id[session_id] = nil
        end)
        local bufnr = show("run /skill:x now", 6)
        vim.b[bufnr].agentic_session_id = session_id
        vim.bo[bufnr].filetype = "AgenticInput"

        vim.cmd.normal({ "gf", bang = true })

        assert.equal(
            vim.fn.resolve(skill_md),
            vim.fn.resolve(vim.api.nvim_buf_get_name(0))
        )
    end)

    it("makes gf open a file over a skill of the same name", function()
        local dir = vim.fn.tempname()
        vim.fn.mkdir(dir, "p")
        local file = dir .. "/x"
        vim.fn.writefile({ "file" }, file)
        local cwd = vim.fn.getcwd()
        vim.cmd.lcd(dir)
        MiniTest.finally(function()
            local file_buf = vim.fn.bufnr(file)
            if file_buf ~= -1 then
                vim.api.nvim_buf_delete(file_buf, { force = true })
            end
            vim.cmd.lcd(cwd)
            vim.fn.delete(dir, "rf")
        end)
        local bufnr = show("see x now", 4)
        vim.bo[bufnr].includeexpr = GotoFile.EXPR

        vim.cmd.normal({ "gf", bang = true })

        assert.equal(
            vim.fn.resolve(file),
            vim.fn.resolve(vim.api.nvim_buf_get_name(0))
        )
    end)
end)
