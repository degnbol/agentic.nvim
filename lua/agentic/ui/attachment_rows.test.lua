local assert = require("tests.helpers.assert")
local AttachmentRows = require("agentic.ui.attachment_rows")

describe("agentic.ui.AttachmentRows", function()
    --- @param message string
    --- @return agentic.Attachment.Diagnostic
    local function diagnostic_of(message)
        return {
            kind = "diagnostic",
            severity = "ERROR",
            path = "<unnamed buffer>",
            line = 1,
            column = 2,
            message = message,
        }
    end

    it("fences a selection with the language of its path", function()
        local rows = AttachmentRows.rows({
            {
                kind = "selection",
                path = "/tmp/a.lua",
                line_start = 3,
                line_end = 4,
                lines = { "local x = 1", "```" },
            },
        }, 80)
        assert.equal(
            "````lua /tmp/a.lua#L3-L4\nlocal x = 1\n```\n````",
            rows[#rows]
        )
    end)

    it("lists a file by its path", function()
        local rows =
            AttachmentRows.rows({ { kind = "file", path = "/tmp/b" } }, 80)
        assert.equal("  - @/tmp/b", rows[#rows])
    end)

    it("puts a diagnostic on one line, cut to the width", function()
        local rows = AttachmentRows.rows({
            diagnostic_of("A very long diagnostic message\nthat is cut"),
        }, 40)
        local row = rows[#rows]
        assert.truthy(
            vim.startswith(row, "  - [ERROR] <unnamed buffer>:1:2 - ")
        )
        assert.is_nil(row:find("\n"))
        assert.equal(40, vim.api.nvim_strwidth(row))
        assert.equal("…", row:sub(-3))
    end)

    it("keeps a diagnostic whole at width 0", function()
        local message = string.rep("long ", 40) .. "end"
        local rows = AttachmentRows.rows({ diagnostic_of(message) }, 0)
        assert.truthy(rows[#rows]:find(message, 1, true))
    end)

    it("gives no rows for no items", function()
        assert.same({}, AttachmentRows.rows({}, 80))
    end)
end)
