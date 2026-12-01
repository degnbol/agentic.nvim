local assert = require("tests.helpers.assert")
local Json = require("agentic.utils.json")

describe("agentic.utils.json", function()
    describe("present", function()
        it("reads a JSON null as absent", function()
            assert.is_nil(Json.present(vim.NIL))
        end)

        it("keeps every other value", function()
            assert.equal("a", Json.present("a"))
            assert.is_false(Json.present(false))
            assert.is_nil(Json.present(nil))
            local t = {}
            assert.equal(t, Json.present(t))
        end)
    end)

    describe("object_keys", function()
        it("gives the keys of the object at a path in text order", function()
            local text = [[ {"type":"message_end","message":{"content":"a,}\"{",]]
                .. [["sections": {"z":"1", "preamble" : {"x":[1,{"y":2}]},]]
                .. [[ "a\"b":null, "m":["]"], "n":-1.5e3}},"z":true}]]
            assert.same(
                { "z", "preamble", 'a"b', "m", "n" },
                Json.object_keys(text, { "message", "sections" })
            )
            assert.same({ "type", "message", "z" }, Json.object_keys(text, {}))
        end)

        it("gives an empty list for an empty object", function()
            assert.same({}, Json.object_keys('{"a": { }}', { "a" }))
        end)

        it("gives nil when the path names no object", function()
            assert.is_nil(Json.object_keys('{"a":[1]}', { "a" }))
            assert.is_nil(Json.object_keys('{"a":{}}', { "b" }))
        end)
    end)
end)
