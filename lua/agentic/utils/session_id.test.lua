local assert = require("tests.helpers.assert")

describe("agentic.utils.SessionId", function()
    local SessionId = require("agentic.utils.session_id")

    describe("new", function()
        it("gives 8 lowercase hex digits", function()
            local id = SessionId.new()
            assert.truthy(id:match("^%x%x%x%x%x%x%x%x$"), id)
            assert.equal(id:lower(), id)
        end)

        it("gives a new id each call", function()
            assert.are_not.equal(SessionId.new(), SessionId.new())
        end)
    end)
end)
