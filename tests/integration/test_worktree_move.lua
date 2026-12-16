local assert = require("tests.helpers.assert")
local Child = require("tests.helpers.child")

--- Lua run in each child: a repository root with a subdirectory where the
--- chat opens, a worktree with the same subdirectory, `Worktree` answering
--- from `_G.git`, and helpers to drive the agent's worktree requests.
local SETUP = [[
local function dir(path)
    vim.fn.mkdir(path, "p")
    return vim.uv.fs_realpath(path)
end
_G.root = dir(vim.fn.tempname())
_G.origin = dir(_G.root .. "/sub")
_G.tree = dir(_G.root .. "/.worktrees/b")
_G.tree_sub = dir(_G.tree .. "/sub")
vim.cmd.cd(_G.origin)

--- What each `Worktree` function answers, and the calls it got. With
--- `hold_create`, `create` answers when the test calls `_G.git.held()`.
_G.git = { branch = "dev", changes = {}, calls = {} }
local Worktree = require("agentic.utils.worktree")
local function record(name, ...)
    table.insert(_G.git.calls, { name, ... })
end
Worktree.branch = function(cwd, cb) record("branch", cwd) cb(_G.git.branch) end
Worktree.prefix = function(cwd, cb) record("prefix", cwd) cb("sub/") end
Worktree.create = function(cwd, branch, base, cb)
    record("create", cwd, branch, base)
    local function answer()
        cb(_G.git.create_err == nil and _G.tree or nil, _G.git.create_err)
    end
    if _G.git.hold_create then
        _G.git.held = answer
    else
        answer()
    end
end
Worktree.changes = function(cwd, cb) record("changes", cwd) cb(_G.git.changes) end
Worktree.merge = function(cwd, base, cb)
    record("merge", cwd, base)
    cb(_G.git.merge_err)
end
Worktree.remove = function(cwd, branch, cb) record("remove", cwd, branch) cb(nil) end

_G.Pi = require("tests.mocks.pi_process_mock")
_G.PiAgents = require("agentic.pi.pi_agents")
vim.cmd("Agentic")
]]

--- Lua run after the chat's process is up: `_G.s`, its process `_G.pi`,
--- and `_G.ask(op)`, which sends a host request from `_G.pi` and returns
--- the decoded answer once it comes.
local SESSION = [[
_G.s = require("agentic.session_registry").current()
_G.pi = _G.Pi.of("sid-a")
_G.asked = 0
_G.ask = function(op)
    _G.asked = _G.asked + 1
    _G.pi:ui_request({
        id = "u" .. _G.asked,
        method = "input",
        title = _G.PiAgents.TITLE_PREFIX .. vim.json.encode(op),
    })
end
_G.answer = function()
    local last = _G.pi.ui_responses[#_G.pi.ui_responses]
    return last and vim.json.decode(last.response.value)
end
_G.types = function(process)
    return vim.tbl_map(function(c) return c.type end, process.sent)
end
]]

describe("moving a session into a worktree and back", function()
    local child = Child.new()

    before_each(function()
        child.setup()
        child.lua(SETUP)
        child.flush()
        child.lua([[
_G.Pi.last():answer_setup("sid-a", { state = { sessionFile = "/s/a.jsonl" } })
]])
        child.flush()
        child.lua(SESSION)
        -- The worktree tool's call runs in a turn.
        child.lua([[_G.pi:emit({ { type = "agent_start" } })]])
        child.flush()
    end)

    after_each(function()
        child.stop()
    end)

    --- End the run, then answer the new process: its setup as `sid-b`, and
    --- the entries it reads.
    local function finish_move()
        child.lua([[_G.pi:emit({ { type = "agent_settled" } })]])
        child.flush()
        child.flush()
        child.lua([[
_G.new = _G.Pi.last()
_G.new:answer_setup("sid-b")
_G.new:answer("get_entries", { entries = {} })
]])
        child.flush()
    end

    it("enters the worktree in the same subdirectory", function()
        child.lua([[_G.ask({ op = "enter", branch = "b" })]])
        child.flush()

        assert.same({
            cwd = child.lua_get("_G.tree_sub"),
            base = "dev",
            origin = child.lua_get("_G.origin"),
        }, child.lua_get("_G.answer()"))
        assert.same(
            { "create", child.lua_get("_G.origin"), "b", "dev" },
            child.lua_get("_G.git.calls[3]")
        )
        assert.equal("moving", child.lua_get("_G.s:_busy_reason()"))
        assert.is_true(
            vim.tbl_contains(child.lua_get("_G.types(_G.pi)"), "clear_queue")
        )

        finish_move()

        assert.is_true(child.lua_get("_G.pi.stopped"))
        assert.equal("/s/a.jsonl", child.lua_get([[_G.new:arg("--fork")]]))
        assert.equal(
            child.lua_get("_G.tree_sub"),
            child.lua_get("_G.new.opts.cwd")
        )
        assert.equal("sid-b", child.lua_get("_G.s.session_id"))
        assert.equal(child.lua_get("_G.tree_sub"), child.lua_get("_G.s._cwd"))
        local prompts = child.lua_get(
            [[vim.tbl_map(function(c) return c.message end,
            vim.tbl_filter(function(c) return c.type == "prompt" end, _G.new.sent))]]
        )
        assert.equal(1, #prompts)
        local command = "/worktree-moved "
        assert.equal(command, prompts[1]:sub(1, #command))
        assert.same(
            { cwd = child.lua_get("_G.tree_sub"), branch = "b" },
            vim.json.decode(prompts[1]:sub(#command + 1))
        )
    end)

    it("holds /new until the move is done", function()
        child.lua([[_G.ask({ op = "enter", branch = "b" })]])
        child.flush()

        assert.equal(
            "moving",
            child.lua_get([[_G.s:_submit_defer_reason("/new")]])
        )
    end)

    it("refuses when the run ended while wt ran", function()
        child.lua([[
_G.git.hold_create = true
_G.ask({ op = "enter", branch = "b" })
]])
        child.flush()
        child.lua([[_G.pi:emit({ { type = "agent_settled" } })]])
        child.flush()
        child.lua([[_G.git.held()]])
        child.flush()

        assert.is_not_nil(child.lua_get("_G.answer().error"))
        assert.is_true(child.lua_get("_G.s._move == nil"))
        assert.equal("sid-a", child.lua_get("_G.s.session_id"))
    end)

    it(
        "returns the held prompts and loads again when pi cannot fork",
        function()
            child.lua([[
_G.s:_handle_input_submit("steered")
_G.pi:answer("prompt", { disposition = "queued" })
]])
            child.flush()
            child.lua([[_G.ask({ op = "enter", branch = "b" })]])
            child.flush()
            child.lua(
                [[_G.pi:answer("clear_queue", { steering = { "steered" }, followUp = {} })]]
            )
            child.flush()
            child.lua([[_G.pi:emit({ { type = "agent_settled" } })]])
            child.flush()
            child.flush()
            child.lua([[_G.Pi.last():exit()]])
            child.flush()
            child.flush()

            assert.same(
                { "steered" },
                child.lua_get(
                    [[vim.api.nvim_buf_get_lines(_G.s.widget.buf_nrs.input, 0, -1, false)]]
                )
            )
            assert.equal(
                "/s/a.jsonl",
                child.lua_get([[_G.Pi.last():arg("--session")]])
            )
            assert.equal(child.lua_get("_G.origin"), child.lua_get("_G.s._cwd"))
        end
    )

    it(
        "sends the prompts it took out of the queue to the new process",
        function()
            child.lua([[
_G.s:_handle_input_submit("steered")
_G.pi:answer("prompt", { disposition = "queued" })
]])
            child.flush()
            child.lua([[_G.ask({ op = "enter", branch = "b" })]])
            child.flush()
            child.lua(
                [[_G.pi:answer("clear_queue", { steering = { "steered" }, followUp = {} })]]
            )
            child.flush()

            finish_move()

            local prompts = child.lua_get(
                [[vim.tbl_map(function(c) return c.message end,
            vim.tbl_filter(function(c) return c.type == "prompt" end, _G.new.sent))]]
            )
            assert.equal(2, #prompts)
            assert.equal("steered", prompts[2])
        end
    )

    it("refuses a detached HEAD and stays", function()
        child.lua([[
_G.git.branch = nil
_G.ask({ op = "enter", branch = "b" })
]])
        child.flush()

        assert.same(
            { error = "HEAD is detached: check out a branch first." },
            child.lua_get("_G.answer()")
        )
        assert.is_true(child.lua_get("_G.s._move == nil"))
    end)

    it("gives wt's error and stays", function()
        child.lua([[
_G.git.create_err = "✗ needs approval"
_G.ask({ op = "enter", branch = "b" })
]])
        child.flush()

        assert.same(
            { error = "✗ needs approval" },
            child.lua_get("_G.answer()")
        )
        assert.is_true(child.lua_get("_G.s._move == nil"))
    end)

    it("refuses while the session has agents", function()
        child.lua([[
require("agentic.session_registry").descendants = function() return { {} } end
_G.ask({ op = "enter", branch = "b" })
]])
        child.flush()

        assert.is_not_nil(child.lua_get("_G.answer().error"))
        assert.same({}, child.lua_get("_G.git.calls"))
    end)

    it("refuses an exit from a worktree with changes, with the list", function()
        child.lua([[
_G.git.changes = { "?? new.txt", " M f" }
_G.ask({ op = "exit", base = "dev", origin = _G.origin })
]])
        child.flush()

        assert.equal(
            "The worktree has uncommitted changes. Commit or remove them first:\n?? new.txt\n M f",
            child.lua_get("_G.answer().error")
        )
    end)

    it("merges, returns to the origin, then removes the worktree", function()
        child.lua([[
_G.git.branch = "b"
_G.ask({ op = "exit", base = "dev", origin = _G.origin })
]])
        child.flush()

        assert.same(
            { cwd = child.lua_get("_G.origin") },
            child.lua_get("_G.answer()")
        )
        local cwd = child.lua_get("_G.s._cwd")
        assert.same({ "merge", cwd, "dev" }, child.lua_get("_G.git.calls[3]"))
        assert.equal(3, child.lua_get("#_G.git.calls"))

        finish_move()

        assert.equal(
            child.lua_get("_G.origin"),
            child.lua_get("_G.new.opts.cwd")
        )
        assert.same(
            { "remove", child.lua_get("_G.origin"), "b" },
            child.lua_get("_G.git.calls[4]")
        )
    end)

    it("keeps the session where it is when the merge fails", function()
        child.lua([[
_G.git.branch = "b"
_G.git.merge_err = "✗ rebase conflict"
_G.ask({ op = "exit", base = "dev", origin = _G.origin })
]])
        child.flush()

        assert.same(
            { error = "✗ rebase conflict" },
            child.lua_get("_G.answer()")
        )
        assert.is_true(child.lua_get("_G.s._move == nil"))
    end)
end)
