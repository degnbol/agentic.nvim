local assert = require("tests.helpers.assert")
local deferred = require("tests.helpers.deferred")
local spy = require("tests.helpers.spy")
local Worktree = require("agentic.utils.worktree")

describe("agentic.utils.worktree", function()
    --- Results by the joined argv; any other command fails.
    --- @type table<string, { code: integer, stdout?: string, stderr?: string }>
    local results
    --- The argv of each command run, joined.
    --- @type string[]
    local runs
    --- @type TestStub
    local system_stub
    --- @type tests.helpers.Deferred
    local schedule

    before_each(function()
        results = {}
        runs = {}
        schedule = deferred.capture()
        system_stub = spy.stub(vim, "system")
        system_stub:invokes(function(argv, _opts, on_exit)
            local key = table.concat(argv, " ")
            table.insert(runs, key)
            on_exit(
                results[key]
                    or { code = 1, stdout = "", stderr = "no stub: " .. key }
            )
        end)
    end)

    after_each(function()
        system_stub:revert()
        schedule.revert()
    end)

    --- Run `fn` with a callback, drain the schedule, and return the
    --- callback's arguments.
    --- @param fn fun(callback: function)
    --- @return table args
    local function answer(fn)
        local args
        fn(function(...)
            args = { ... }
        end)
        schedule.drain()
        return args
    end

    describe("create", function()
        local verify = "git -C /r rev-parse --verify --quiet refs/heads/b"

        it("creates a new branch from the base", function()
            results["wt -C /r switch --create b --base dev --no-cd --format json"] =
                { code = 0, stdout = '{"action":"created","path":"/r/.wt/b"}' }
            local args = answer(function(cb)
                Worktree.create("/r", "b", "dev", cb)
            end)
            assert.same({ "/r/.wt/b" }, args)
        end)

        it("switches to an existing branch without --create", function()
            results[verify] = { code = 0, stdout = "abc\n" }
            results["wt -C /r switch b --no-cd --format json"] =
                { code = 0, stdout = '{"action":"existing","path":"/r/.wt/b"}' }
            local args = answer(function(cb)
                Worktree.create("/r", "b", "dev", cb)
            end)
            assert.same({ "/r/.wt/b" }, args)
        end)

        it("gives wt's error", function()
            results["wt -C /r switch --create b --base dev --no-cd --format json"] =
                { code = 1, stdout = "", stderr = "✗ needs approval\n" }
            local args = answer(function(cb)
                Worktree.create("/r", "b", "dev", cb)
            end)
            assert.same({ nil, "✗ needs approval" }, args)
        end)
    end)

    describe("merge", function()
        it(
            "merges into the base, stages nothing, keeps the worktree",
            function()
                results["wt -C /w merge dev --stage none --no-remove"] =
                    { code = 0, stdout = "" }
                local args = answer(function(cb)
                    Worktree.merge("/w", "dev", cb)
                end)
                assert.same({}, args)
            end
        )

        it("gives wt's error", function()
            results["wt -C /w merge dev --stage none --no-remove"] =
                { code = 1, stdout = "", stderr = "✗ rebase conflict\n" }
            local args = answer(function(cb)
                Worktree.merge("/w", "dev", cb)
            end)
            assert.same({ "✗ rebase conflict" }, args)
        end)
    end)

    describe("remove", function()
        it("removes in the foreground and never forces", function()
            results["wt -C /r remove b --foreground"] =
                { code = 0, stdout = "" }
            local args = answer(function(cb)
                Worktree.remove("/r", "b", cb)
            end)
            assert.same({}, args)
            assert.same({ "wt -C /r remove b --foreground" }, runs)
        end)
    end)

    describe("branch", function()
        local key = "git -C /r symbolic-ref --short --quiet HEAD"

        it("gives the checked-out branch", function()
            results[key] = { code = 0, stdout = "dev\n" }
            local args = answer(function(cb)
                Worktree.branch("/r", cb)
            end)
            assert.same({ "dev" }, args)
        end)

        it("gives neither branch nor error for a detached HEAD", function()
            results[key] = { code = 1, stdout = "", stderr = "" }
            local args = answer(function(cb)
                Worktree.branch("/r", cb)
            end)
            assert.same({}, args)
        end)

        it("gives git's error outside a repository", function()
            results[key] = {
                code = 128,
                stdout = "",
                stderr = "fatal: not a git repository\n",
            }
            local args = answer(function(cb)
                Worktree.branch("/r", cb)
            end)
            assert.same({ nil, "fatal: not a git repository" }, args)
        end)
    end)
end)
