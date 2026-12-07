local assert = require("tests.helpers.assert")

describe("agentic.pi.PiSessions", function()
    local PiSessions = require("agentic.pi.pi_sessions")

    describe("id_of_file", function()
        it("reads the id from a session file name", function()
            assert.equal(
                "ab423bea-1c2d",
                PiSessions.id_of_file(
                    "/s/--p--/2026-12-07T10-23-44-402Z_ab423bea-1c2d.jsonl"
                )
            )
        end)

        it("gives nil for another file name", function()
            assert.is_nil(PiSessions.id_of_file("/s/notes.jsonl"))
            assert.is_nil(PiSessions.id_of_file("/s/a_b.json"))
        end)
    end)
end)
