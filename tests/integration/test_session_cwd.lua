local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

--- Lua run in each child: three project dirs and `_G.dir_of`, the editor cwd
--- after a `:cd` into one of them.
local SETUP = [[
_G.dirs = {}
_G.dir_of = {}
for _, name in ipairs({ "A", "B", "C" }) do
    _G.dirs[name] = vim.fn.tempname()
    vim.fn.mkdir(_G.dirs[name], "p")
    vim.cmd.cd(_G.dirs[name])
    _G.dir_of[name] = vim.fn.getcwd()
end

_G.Pi = require("tests.mocks.pi_process_mock")
]]

describe("a session's cwd", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua(SETUP)
    end)

    after_each(function()
        child.stop()
    end)

    it("runs a loaded session's pi in its own cwd", function()
        child.lua([[
vim.cmd.cd(_G.dirs.C)
vim.cmd("Agentic")
]])
        child.flush()
        child.lua([[
_G.s = require("agentic.session_registry").current()
_G.s:_do_load_acp_session("sid-x", _G.dir_of.A)
]])

        assert.equal(child.lua_get("_G.dir_of.A"), child.lua_get("_G.s._cwd"))
        assert.equal(
            child.lua_get("_G.dir_of.A"),
            child.lua_get([[_G.Pi.resuming("sid-x").opts.cwd]])
        )
    end)

    it("loads a session with no cwd in the editor's", function()
        child.lua([[
vim.cmd.cd(_G.dirs.C)
vim.cmd("Agentic")
]])
        child.flush()
        child.lua([[
_G.s = require("agentic.session_registry").current()
_G.s:_do_load_acp_session("sid-old", nil)
]])

        assert.equal(child.lua_get("_G.dir_of.C"), child.lua_get("_G.s._cwd"))
    end)

    it("canonicalises the load cwd", function()
        child.lua([[vim.cmd("Agentic")]])
        child.flush()
        child.lua([[
_G.s = require("agentic.session_registry").current()
_G.s:_do_load_acp_session("sid-y", _G.dirs.A .. "/")
]])

        assert.equal(child.lua_get("_G.dir_of.A"), child.lua_get("_G.s._cwd"))
    end)

    it("starts a new session in the cwd it was opened in", function()
        child.lua([[
vim.cmd.cd(_G.dirs.A)
vim.cmd("Agentic")
_G.s = require("agentic.session_registry").current()
vim.cmd.cd(_G.dirs.B)
]])
        child.flush()

        assert.equal(child.lua_get("_G.dir_of.A"), child.lua_get("_G.s._cwd"))
    end)
end)
