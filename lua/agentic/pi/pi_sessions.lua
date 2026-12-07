local Config = require("agentic.config")

--- pi's saved sessions, read by `pi/dist/session-summary.js` through pi's own
--- session reader, so this plugin parses no session file.
--- @class agentic.pi.PiSessions
local M = {}

--- The options of a run of the script: pi's environment
--- (`agentic.UserConfig.Pi.env`), which can move pi's session folder.
--- @return vim.SystemOpts
local function system_opts()
    return { text = true, env = Config.pi.env }
end

--- The bundled script (`make pi-build`).
M.SCRIPT = vim.fs.joinpath(
    assert(vim.fs.root(debug.getinfo(1, "S").source:sub(2), "lua")),
    "pi",
    "dist",
    "session-summary.js"
)

--- One saved pi session.
--- @class agentic.pi.PiSessions.Info
--- @field id string The pi session id
--- @field path string Absolute path of the session file
--- @field cwd string Working directory of the session
--- @field name? string The session's name
--- @field first_message string Text of the session's first user message
--- @field modified integer Unix time of the last activity
--- @field parent_id? string The session it was forked from
--- @field agent_task boolean Its first prompt was written by an agent: the session is a child agent's

--- Run the script with `args`.
--- @param args string[]
--- @param callback fun(stdout: string|nil, err: string|nil) On the main loop
local function run(args, callback)
    local ok, err = pcall(
        vim.system,
        vim.list_extend({ "node", M.SCRIPT }, args),
        system_opts(),
        function(result)
            vim.schedule(function()
                if result.code ~= 0 then
                    callback(nil, vim.trim(result.stderr or ""))
                else
                    callback(result.stdout or "", nil)
                end
            end)
        end
    )
    if not ok then
        vim.schedule(function()
            callback(nil, tostring(err))
        end)
    end
end

--- The sessions in the output of `session-summary list`, one JSON object
--- per line.
--- @param stdout string
--- @return agentic.pi.PiSessions.Info[]
function M.parse_list(stdout)
    --- @type agentic.pi.PiSessions.Info[]
    local sessions = {}
    for line in vim.gsplit(stdout, "\n", { trimempty = true }) do
        local item = vim.json.decode(line, { luanil = { object = true } })
        --- @type agentic.pi.PiSessions.Info
        local info = {
            id = item.id,
            path = item.path,
            cwd = item.cwd,
            name = item.name,
            first_message = item.firstMessage or "",
            modified = item.modified or 0,
            parent_id = item.parentId,
            agent_task = item.agentTask == true,
        }
        table.insert(sessions, info)
    end
    return sessions
end

--- The saved sessions of `cwd`, or of every directory, newest first.
--- @param cwd string|nil Nil for every directory
--- @param callback fun(sessions: agentic.pi.PiSessions.Info[]|nil, err: string|nil)
function M.list(cwd, callback)
    run({ "list", cwd }, function(stdout, err)
        if not stdout then
            callback(nil, err)
            return
        end
        local ok, sessions = pcall(M.parse_list, stdout)
        if not ok then
            callback(nil, "bad session list: " .. tostring(sessions))
            return
        end
        callback(sessions, nil)
    end)
end

--- The id of the session that `session_id` was forked from.
--- @param cwd string Working directory of the session
--- @param session_id string
--- @param callback fun(parent_id: string|nil, err: string|nil) Nil `parent_id` without a parent, and before pi wrote the session file
function M.parent(cwd, session_id, callback)
    run({ "parent", cwd, session_id }, function(stdout, err)
        local parent_id = stdout and vim.trim(stdout)
        callback(parent_id ~= "" and parent_id or nil, err)
    end)
end

--- The session id in the name of a pi session file,
--- `<timestamp>_<id>.jsonl`.
--- @param path string
--- @return string|nil id Nil for any other file name
function M.id_of_file(path)
    return vim.fs.basename(path):match("^[^_]+_(.+)%.jsonl$")
end

--- The summary of a session, for a preview. Waits for the script, at most
--- 5 s.
--- @param cwd string Working directory of the session
--- @param session_id string
--- @return string[] lines The error, when the script failed
function M.show(cwd, session_id)
    local ok, result = pcall(function()
        return vim.system(
            { "node", M.SCRIPT, "show", cwd, session_id },
            system_opts()
        )
            :wait(5000)
    end)
    if not ok then
        return { tostring(result) }
    end
    local text = result.code == 0 and result.stdout or result.stderr
    return vim.split(vim.trim(text or ""), "\n", { plain = true })
end

return M
