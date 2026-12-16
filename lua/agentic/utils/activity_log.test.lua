local assert = require("tests.helpers.assert")

describe("agentic.utils.activity_log", function()
    --- @type agentic.utils.ActivityLog
    local ActivityLog
    --- @type string
    local tmp

    --- Run git in a directory; fails the test when git fails.
    --- @param dir string
    --- @param ... string
    local function git(dir, ...)
        local result = vim.system(
            vim.list_extend({
                "git",
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-C",
                dir,
            }, { ... }),
            { text = true, env = { GIT_CONFIG_NOSYSTEM = "1" } }
        ):wait()
        assert.equal(result.code, 0)
    end

    --- Write a file and return its canonical path.
    --- @param path string
    --- @return string
    local function put(path)
        vim.fn.writefile({ "x" }, path)
        return vim.uv.fs_realpath(path) --[[@as string]]
    end

    --- The entries in a writer's log of a common git directory.
    --- @param common string
    --- @return table[] entries
    local function entries(common)
        local log = vim.fs.joinpath(
            common,
            "agentic",
            "activity",
            string.format("nvim-%d.jsonl", vim.fn.getpid())
        )
        if not vim.uv.fs_stat(log) then
            return {}
        end
        return vim.tbl_map(vim.json.decode, vim.fn.readfile(log))
    end

    before_each(function()
        package.loaded["agentic.utils.activity_log"] = nil
        ActivityLog = require("agentic.utils.activity_log")
        tmp = vim.fn.tempname()
        vim.fn.mkdir(tmp, "p")
        tmp = vim.uv.fs_realpath(tmp) --[[@as string]]
    end)

    after_each(function()
        vim.fn.delete(tmp, "rf")
    end)

    it(
        "writes the entry of a linked worktree's file to the common git directory",
        function()
            local main = vim.fs.joinpath(tmp, "main")
            local linked = vim.fs.joinpath(tmp, "linked")
            vim.fn.mkdir(main)
            git(main, "init", "-q")
            git(main, "commit", "-q", "--allow-empty", "-m", "init")
            git(main, "worktree", "add", "-q", "-b", "side", linked)
            local common = vim.fs.joinpath(main, ".git")
            vim.fn.mkdir(vim.fs.joinpath(common, "agentic", "activity"), "p")
            local file = put(vim.fs.joinpath(linked, "a.txt"))
            ActivityLog.record_write(file, 1000)
            local written = entries(common)
            assert.equal(#written, 1)
            local entry = written[1]
            assert.equal(type(entry.id), "string")
            assert.equal(entry.pid, vim.fn.getpid())
            assert.equal(entry.start, 1000)
            assert.is_true(entry["end"] >= ActivityLog.now() - 60000)
            assert.same(entry.paths, { file })
        end
    )

    it(
        "writes nothing where no activity directory exists or outside a work tree",
        function()
            local repo = vim.fs.joinpath(tmp, "repo")
            vim.fn.mkdir(repo)
            git(repo, "init", "-q")
            ActivityLog.record_write(put(vim.fs.joinpath(repo, "a.txt")), 1000)
            assert.is_nil(
                vim.uv.fs_stat(vim.fs.joinpath(repo, ".git", "agentic"))
            )
            ActivityLog.record_write(put(vim.fs.joinpath(tmp, "b.txt")), 1000)
            assert.same(vim.fn.readdir(tmp), { "b.txt", "repo" })
        end
    )
end)
