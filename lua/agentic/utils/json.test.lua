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

        it("reads an integer in the path as an index into an array", function()
            local text = [[{"data":{"entries":[ {"a":{"x":1}},"],{",]]
                .. [[ [1,2], {"message":{"sections":{"b":"1","a":null}}} ]}}]]
            assert.same(
                { "b", "a" },
                Json.object_keys(
                    text,
                    { "data", "entries", 4, "message", "sections" }
                )
            )
            assert.same(
                { "x" },
                Json.object_keys(text, { "data", "entries", 1, "a" })
            )
            assert.is_nil(Json.object_keys(text, { "data", "entries", 5 }))
            assert.is_nil(Json.object_keys(text, { "data", 1 }))
            assert.is_nil(Json.object_keys("[]", { 1 }))
        end)

        it("gives an empty list for an empty object", function()
            assert.same({}, Json.object_keys('{"a": { }}', { "a" }))
        end)

        it("gives nil when the path names no object", function()
            assert.is_nil(Json.object_keys('{"a":[1]}', { "a" }))
            assert.is_nil(Json.object_keys('{"a":{}}', { "b" }))
        end)
    end)

    describe("elements", function()
        it("gives where each element starts, for object_keys", function()
            local text = '{"e":[{"b":1,"a":2}, 3 ,{"z":{"y":0,"x":0}}]}'
            local starts = Json.elements(text, { "e" }) --[[@as integer[] ]]

            assert.equal(3, #starts)
            assert.same({ "b", "a" }, Json.object_keys(text, {}, starts[1]))
            assert.equal("3", text:sub(starts[2], starts[2]))
            assert.same(
                { "y", "x" },
                Json.object_keys(text, { "z" }, starts[3])
            )
        end)

        it("is empty for an empty array and nil for no array", function()
            assert.same({}, Json.elements('{"e":[ ]}', { "e" }))
            assert.is_nil(Json.elements('{"e":{}}', { "e" }))
        end)
    end)
end)
