local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

describe("Payloads", function()
    --- @type agentic.Payloads
    local Payloads
    --- @type agentic.utils.FileSystem
    local FileSystem

    local fs_stat_stub
    local read_base64_stub

    before_each(function()
        FileSystem = require("agentic.utils.file_system")
        Payloads = require("agentic.payloads")
    end)

    after_each(function()
        if fs_stat_stub then
            fs_stat_stub:revert()
            fs_stat_stub = nil
        end
        if read_base64_stub then
            read_base64_stub:revert()
            read_base64_stub = nil
        end
    end)

    describe("text_chunk", function()
        it("holds a string as its text", function()
            local chunk = Payloads.text_chunk("hello world")
            assert.same({ type = "text", text = "hello world" }, chunk.content)
        end)

        it("joins lines with newlines", function()
            assert.equal(
                "line 1\nline 2",
                Payloads.text_chunk({ "line 1", "line 2" }).content.text
            )
            assert.equal("", Payloads.text_chunk({}).content.text)
        end)
    end)

    describe("create_resource_link_content", function()
        it("creates resource link with correct URI and name", function()
            local result =
                Payloads.create_resource_link_content("/tmp/test.lua")

            assert.equal("resource_link", result.type)
            assert.equal("file:///tmp/test.lua", result.uri)
            assert.equal("test.lua", result.name)
        end)
    end)

    describe("create_file_content", function()
        it("returns image content for image extensions", function()
            read_base64_stub = spy.stub(FileSystem, "read_file_base64")
            read_base64_stub:returns("base64data")

            local result = Payloads.create_file_content("/tmp/photo.png")

            assert.equal("image", result.type)
            --- @cast result agentic.ImageContent
            assert.equal("image/png", result.mimeType)
            assert.equal("base64data", result.data)
            assert.spy(read_base64_stub).was.called(1)
        end)

        it("returns audio content for audio extensions", function()
            read_base64_stub = spy.stub(FileSystem, "read_file_base64")
            read_base64_stub:returns("audiobase64")

            local result = Payloads.create_file_content("/tmp/song.mp3")

            assert.equal("audio", result.type)
            --- @cast result agentic.AudioContent
            assert.equal("audio/mpeg", result.mimeType)
            assert.equal("audiobase64", result.data)
        end)

        it("returns resource link for non-media files", function()
            local result = Payloads.create_file_content("/tmp/code.lua")

            assert.equal("resource_link", result.type)
            --- @cast result agentic.ResourceLinkContent
            assert.equal("code.lua", result.name)
        end)
    end)
end)
