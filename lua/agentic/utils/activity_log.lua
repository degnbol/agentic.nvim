--- Neovim's entries in the activity log of the writers of a git
--- repository's files, in the format of `pi/lib/activity.ts`: one JSON line
--- per file write, in `<common dir>/agentic/activity/nvim-<pid>.jsonl`.
--- Nothing is written in a repository that has no activity directory. git
--- runs once per work tree, not per write.

local Logger = require("agentic.utils.logger")

--- @class agentic.utils.ActivityLog
local M = {}

--- The common git directory of each work tree root; false outside a work tree.
--- @type table<string, string|false>
local common_dirs = {}

--- The number of entries written, for unique ids.
local n_entries = 0

--- Whether a failed write of the log was reported.
local reported = false

--- The common git directory of a work tree.
--- @param root string The root of the work tree
--- @return string|nil common_dir
local function find_common_dir(root)
    local result = vim.system({
        "git",
        "-C",
        root,
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
    }, { text = true }):wait()
    if result.code ~= 0 then
        return nil
    end
    --- @type string
    local common_dir = vim.trim(result.stdout)
    return common_dir
end

--- The time now in milliseconds since the epoch.
--- @return integer
function M.now()
    local sec, usec = vim.uv.gettimeofday()
    return sec * 1000 + math.floor(usec / 1000)
end

--- Append the entry of a finished write of a file to the log of the
--- repository that holds the file.
--- @param path string The written file
--- @param start integer When the write started, in milliseconds since the epoch
function M.record_write(path, start)
    local file = vim.uv.fs_realpath(path)
    local root = file and vim.fs.root(file, ".git")
    if not root then
        return
    end
    if common_dirs[root] == nil then
        common_dirs[root] = find_common_dir(root) or false
    end
    local common = common_dirs[root]
    if not common then
        return
    end
    local dir = vim.fs.joinpath(common, "agentic", "activity")
    if not vim.uv.fs_stat(dir) then
        return
    end
    local pid = vim.fn.getpid()
    n_entries = n_entries + 1
    local entry = {
        id = string.format("nvim-%d-%d", pid, n_entries),
        pid = pid,
        start = start,
        ["end"] = M.now(),
        paths = { file },
    }
    local log = vim.fs.joinpath(dir, string.format("nvim-%d.jsonl", pid))
    local out, err = io.open(log, "a")
    if not out then
        if not reported then
            reported = true
            Logger.notify(
                "agentic: the activity log was not written: " .. tostring(err),
                vim.log.levels.WARN
            )
        end
        return
    end
    out:write(vim.json.encode(entry) .. "\n")
    out:close()
end

return M
