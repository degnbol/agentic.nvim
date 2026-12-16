--- git worktrees through wt (worktrunk), and the git facts their callers
--- need. Every function runs its commands asynchronously and calls back on
--- the main loop. An error is the command's stderr, trimmed.
--- @class agentic.utils.Worktree
local M = {}

--- Run `argv`.
--- @param argv string[]
--- @param callback fun(stdout: string|nil, err: string|nil, result: vim.SystemCompleted) `stdout` on exit code 0, else `err`
local function run(argv, callback)
    vim.system(argv, { text = true }, function(result)
        vim.schedule(function()
            if result.code == 0 then
                callback(result.stdout or "", nil, result)
                return
            end
            local err = vim.trim(result.stderr or "")
            if err == "" then
                err = string.format(
                    "%s exited with code %d",
                    argv[1],
                    result.code
                )
            end
            callback(nil, err, result)
        end)
    end)
end

--- The worktree of `branch` in the repository of `cwd`: wt makes it, and
--- the branch from `base` when the branch does not exist. A branch that has
--- a worktree keeps it.
--- @param cwd string A directory in the repository
--- @param branch string
--- @param base string The branch a new branch starts from
--- @param callback fun(path: string|nil, err: string|nil) `path` is the worktree's root
function M.create(cwd, branch, base, callback)
    run({
        "git",
        "-C",
        cwd,
        "rev-parse",
        "--verify",
        "--quiet",
        "refs/heads/" .. branch,
    }, function(exists)
        local argv = { "wt", "-C", cwd, "switch" }
        if exists then
            table.insert(argv, branch)
        else
            vim.list_extend(argv, { "--create", branch, "--base", base })
        end
        vim.list_extend(argv, { "--no-cd", "--format", "json" })
        run(argv, function(stdout, err)
            if not stdout then
                callback(nil, err)
                return
            end
            local ok, result = pcall(vim.json.decode, stdout)
            if
                not ok
                or type(result) ~= "table"
                or type(result.path) ~= "string"
            then
                callback(nil, "wt gave no worktree path: " .. stdout)
                return
            end
            callback(result.path, nil)
        end)
    end)
end

--- Merge the branch of the worktree at `cwd` into `base`: wt rebases it
--- onto `base`, squashes its commits and fast-forwards `base`. Stages
--- nothing and keeps the worktree. A rebase conflict stays in the worktree.
--- @param cwd string A directory in the worktree
--- @param base string
--- @param callback fun(err: string|nil)
function M.merge(cwd, base, callback)
    run({
        "wt",
        "-C",
        cwd,
        "merge",
        base,
        "--stage",
        "none",
        "--no-remove",
    }, function(_, err)
        callback(err)
    end)
end

--- Remove the worktree of `branch`. wt deletes the branch only when it is
--- merged into the default branch, and refuses a worktree with changes.
--- @param cwd string A directory in the repository, outside that worktree
--- @param branch string
--- @param callback fun(err: string|nil)
function M.remove(cwd, branch, callback)
    run({ "wt", "-C", cwd, "remove", branch, "--foreground" }, function(_, err)
        callback(err)
    end)
end

--- The branch checked out at `cwd`.
--- @param cwd string
--- @param callback fun(branch: string|nil, err: string|nil) Both nil for a detached HEAD
function M.branch(cwd, callback)
    run(
        { "git", "-C", cwd, "symbolic-ref", "--short", "--quiet", "HEAD" },
        function(stdout, err, result)
            if stdout then
                callback(vim.trim(stdout), nil)
            elseif result.code == 1 and vim.trim(result.stderr or "") == "" then
                callback(nil, nil)
            else
                callback(nil, err)
            end
        end
    )
end

--- The path of `cwd` relative to the root of its work tree.
--- @param cwd string
--- @param callback fun(prefix: string|nil, err: string|nil) Empty at the root, else ending in `/`
function M.prefix(cwd, callback)
    run(
        { "git", "-C", cwd, "rev-parse", "--show-prefix" },
        function(stdout, err)
            callback(stdout and vim.trim(stdout) or nil, err)
        end
    )
end

--- The uncommitted changes in the work tree that holds `cwd`, untracked files
--- included, as `git status --porcelain` lines.
--- @param cwd string
--- @param callback fun(lines: string[]|nil, err: string|nil) Empty for a clean work tree
function M.changes(cwd, callback)
    run({ "git", "-C", cwd, "status", "--porcelain" }, function(stdout, err)
        callback(
            stdout and vim.split(stdout, "\n", { trimempty = true }) or nil,
            err
        )
    end)
end

return M
