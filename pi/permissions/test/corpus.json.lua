#!/usr/bin/env -S nvim -l
-- Runs each Lua test file that loads a permission decision module in its own
-- headless nvim, with the decision functions wrapped so each outermost call
-- records its input, its setup and the outcome the full Lua decision gives
-- for it. A call made by a case that does not pass goes to the skipped list.
--
-- The test process's $TMPDIR is written as TMPDIR_PLACEHOLDER, and the
-- directory its `tempname()` files go in as TMPDIR_PLACEHOLDER/nvim. Their
-- resolved forms get the prefix that resolving /tmp adds (macOS: /private).

local TMPDIR_PLACEHOLDER = "/tmp/agentic-corpus"
local MAX_FILE_BYTES = 65536

local M = {}

--- A deep copy of `value` with each `from` prefix in its strings, keys
--- included, replaced by its `to`. Functions and userdata become nil.
--- @param value any
--- @param prefixes { from: string, to: string }[] Longest `from` first
--- @return any
local function normalise(value, prefixes)
    local t = type(value)
    if t == "string" then
        for _, prefix in ipairs(prefixes) do
            value = value:gsub(
                vim.pesc(prefix.from),
                (prefix.to:gsub("%%", "%%%%"))
            )
        end
        return value
    elseif t == "table" then
        if value == vim.NIL then
            return value
        end
        if next(value) == nil and getmetatable(value) then
            return vim.empty_dict()
        end
        local out = {}
        for k, v in pairs(value) do
            out[normalise(k, prefixes)] = normalise(v, prefixes)
        end
        return out
    elseif t == "number" or t == "boolean" then
        return value
    end
    return nil
end

--- A deep copy of structured rules with each empty table as a JSON object, so
--- an empty gate (`{}`, matches any call) is not written as `[]`.
--- @param rules table
--- @return table
local function rules_json(rules)
    if type(rules) ~= "table" or rules == vim.NIL then
        return rules
    end
    if next(rules) == nil then
        return vim.empty_dict()
    end
    local out = {}
    for k, v in pairs(rules) do
        out[k] = rules_json(v)
    end
    return out
end

--- Every string in `value`, keys included.
--- @param value any
--- @param out string[]
local function strings_in(value, out)
    if type(value) == "string" then
        table.insert(out, value)
    elseif type(value) == "table" then
        for k, v in pairs(value) do
            strings_in(k, out)
            strings_in(v, out)
        end
    end
end

--- The top-level directories under `root` that a string in `value` names.
--- @param value any
--- @param root string
--- @return string[] dirs Sorted absolute paths
local function named_tmp_dirs(value, root)
    local found = {}
    local strings = {}
    strings_in(value, strings)
    local pattern = vim.pesc(root) .. "/([^/%s'\"]+)"
    for _, s in ipairs(strings) do
        for top in s:gmatch(pattern) do
            local dir = root .. "/" .. top
            if vim.fn.isdirectory(dir) == 1 then
                found[dir] = true
            end
        end
    end
    local dirs = vim.tbl_keys(found)
    table.sort(dirs)
    return dirs
end

--- The files, symlinks and git state under each directory in `dirs`.
--- `.git` directories are not listed.
--- @param dirs string[]
--- @return table<string, string> files Path → content
--- @return table<string, string> symlinks Path → target
--- @return table<string, { tracked: string[], status: string[] }> git Work tree root → its tracked files and porcelain status
--- @return string[] notes Files left out
local function snapshot(dirs)
    local files, symlinks, git, notes = {}, {}, {}, {}
    for _, dir in ipairs(dirs) do
        for name, ftype in
            vim.fs.dir(dir, {
                depth = 8,
                skip = function(n)
                    return vim.fs.basename(n) ~= ".git"
                end,
            })
        do
            local path = dir .. "/" .. name
            if ftype == "link" then
                symlinks[path] = vim.uv.fs_readlink(path)
            elseif ftype == "file" then
                local stat = vim.uv.fs_stat(path)
                if stat and stat.size <= MAX_FILE_BYTES then
                    local fd = io.open(path, "rb")
                    if fd then
                        files[path] = fd:read("*a")
                        fd:close()
                    end
                else
                    table.insert(notes, path .. " is over the size cap")
                end
            end
            if vim.fs.basename(name) == ".git" then
                local tree = vim.fs.dirname(path)
                local function lines(args)
                    local res = vim.system(
                        vim.list_extend({ "git", "-C", tree }, args),
                        { text = true }
                    ):wait()
                    return vim.split(vim.trim(res.stdout or ""), "\n", {
                        trimempty = true,
                    })
                end
                git[tree] = {
                    tracked = lines({ "ls-files" }),
                    status = lines({ "status", "--porcelain", "--ignored" }),
                }
            end
        end
    end
    return files, symlinks, git, notes
end

--- Instrument the decision functions in this test process. Each outermost
--- call appends one record to `out_path` when the test file's run finishes.
--- @param out_path string
--- @param test_file string Repo-relative path of the test file
function M.instrument(out_path, test_file)
    local MiniTest = require("mini.test")
    local Config = require("agentic.config")
    local PermissionRules = require("agentic.utils.permission_rules")
    local PermissionStructured = require("agentic.utils.permission_structured")
    local PermissionManager = require("agentic.ui.permission_manager")
    local ToolKind = require("agentic.utils.tool_kind")

    local tmp_root = vim.fs.dirname(vim.fn.tempname())
    local real_root = vim.uv.fs_realpath(tmp_root)
    local tmpdir = vim.fs.normalize(assert(vim.uv.os_tmpdir()))
    local resolved_prefix = assert(vim.uv.fs_realpath("/tmp")):gsub("/tmp$", "")
    local prefixes = {}
    for from, to in pairs({
        [tmpdir] = TMPDIR_PLACEHOLDER,
        [tmp_root] = TMPDIR_PLACEHOLDER .. "/nvim",
    }) do
        table.insert(prefixes, { from = from, to = to })
        local resolved = vim.uv.fs_realpath(from)
        if resolved and resolved ~= from then
            table.insert(
                prefixes,
                { from = resolved, to = resolved_prefix .. to }
            )
        end
    end
    table.sort(prefixes, function(a, b)
        return #a.from > #b.from
    end)

    local orig = {
        should_auto_approve = PermissionRules.should_auto_approve,
        should_auto_reject = PermissionRules.should_auto_reject,
        evaluate = PermissionRules.evaluate,
        is_read_only = PermissionRules.is_read_only,
        rules = PermissionRules.rules,
        get_settings_patterns = PermissionRules.get_settings_patterns,
        decide_leaf = PermissionStructured.decide_leaf,
        classify_leaf = PermissionStructured.classify_leaf,
        deny_leaf = PermissionStructured.deny_leaf,
        decide = PermissionManager.decide,
        apply_safeguard = PermissionManager.apply_safeguard,
    }

    local records = {}
    local uv_fns = {}
    for key, value in pairs(vim.uv) do
        if type(value) == "function" then
            uv_fns[key] = value
        end
    end

    --- Call `fn` with every `vim.uv` function a test replaced (a spy)
    --- put back for the call, so the harness's own reads do not reach it.
    --- @param fn function
    --- @return any ...
    local function with_uv_restored(fn)
        local replaced = {}
        for key, original in pairs(uv_fns) do
            if vim.uv[key] ~= original then
                replaced[key] = vim.uv[key]
                vim.uv[key] = original
            end
        end
        local res = vim.F.pack_len(pcall(fn))
        for key, current in pairs(replaced) do
            vim.uv[key] = current
        end
        if not res[1] then
            error(res[2], 0)
        end
        return unpack(res, 2, res.n)
    end
    local depth = 0
    local background = false
    --- Record of each verdict `decide` returned, for `apply_safeguard`.
    local verdict_record = setmetatable({}, { __mode = "k" })

    --- @param info debuginfo|nil
    --- @return boolean
    local function in_test_file(info)
        if not info then
            return false
        end
        local src = info.source:gsub("^@", "")
        return src == test_file or src:sub(-#test_file - 1) == "/" .. test_file
    end

    --- The repo-relative line of the outermost frame in the test file.
    --- @return string|nil
    local function source_line()
        local found
        local level = 3
        while true do
            local info = debug.getinfo(level, "Sl")
            if not info then
                break
            end
            if info.currentline > 0 and in_test_file(info) then
                found = test_file .. ":" .. info.currentline
            end
            level = level + 1
        end
        return found
    end

    --- @param list agentic.utils.PermissionRules.CompiledPattern[]|nil
    --- @return string[]|nil
    local function originals(list)
        if not list or #list == 0 then
            return nil
        end
        -- The global and the project settings.json are the same stub.
        local seen, out = {}, {}
        for _, p in ipairs(list) do
            if not seen[p.original] then
                seen[p.original] = true
                table.insert(out, p.original)
            end
        end
        return out
    end

    --- The structured rules in effect: the user layer and whether the
    --- bundled rules are under it.
    --- @param setup table
    local function add_config_rules(setup)
        local user = Config.permissions.structured
        if user and next(user) ~= nil then
            setup.rules = rules_json(user)
        end
        setup.bundled_rules = Config.permissions.use_plugin_defaults and true
            or false
    end

    --- @param setup table
    --- @param rules agentic.utils.PermissionRules.Rules
    local function add_rules_setup(setup, rules)
        setup.tier = rules.tier or vim.NIL
        local settings = {
            allow = originals(rules.allow_settings),
            deny = originals(rules.deny),
            ask = originals(rules.ask),
        }
        if next(settings) then
            setup.settings_globs = settings
        end
        setup.remembered = originals(rules.allow_remembered)
        add_config_rules(setup)
    end

    --- The full shell outcome under `rules`: reject on a concrete deny,
    --- else allow when approved with no effect, else undecided.
    --- @param command string
    --- @param rules agentic.utils.PermissionRules.Rules
    --- @param cwd string|nil
    --- @return "allow"|"reject"|"undecided"
    local function shell_outcome(command, rules, cwd)
        local saved = PermissionRules.get_settings_patterns
        PermissionRules.get_settings_patterns = function(list_key, config_dir)
            if list_key == "deny" then
                return rules.deny or {}
            end
            return saved(list_key, config_dir)
        end
        local ok, rejected = pcall(orig.should_auto_reject, command, "")
        PermissionRules.get_settings_patterns = saved
        if not ok then
            error(rejected, 0)
        end
        if rejected then
            return "reject"
        end
        return orig.should_auto_approve(command, rules, cwd) and "allow"
            or "undecided"
    end

    --- The leaf outcome: reject on a concrete deny, else allow when
    --- `decide_leaf` allows at `tier`, else undecided.
    local function leaf_outcome(entries, parsed, tier)
        if orig.deny_leaf(entries, parsed) then
            return "reject"
        end
        return orig.decide_leaf(entries, parsed, tier) == "allow" and "allow"
            or "undecided"
    end

    local SHELL_SPECIAL = "[%s'\"\\$`*?%[%]{}~#&;|<>()!=]"

    --- A shell command whose leaf is `parsed`, or nil when a dynamic word
    --- has no expansion syntax to write it with.
    --- @param parsed agentic.ParsedLeaf
    --- @return string|nil
    local function leaf_command(parsed)
        local words = { parsed.cmd_name }
        local dynamic = parsed.args_dynamic or {}
        for i, arg in ipairs(parsed.args or {}) do
            if dynamic[i] then
                if not arg:find("[%$*?%[{`]") then
                    return nil
                end
                table.insert(words, arg)
            elseif arg == "" or arg:find(SHELL_SPECIAL) then
                table.insert(words, "'" .. arg:gsub("'", "'\\''") .. "'")
            else
                table.insert(words, arg)
            end
        end
        return table.concat(words, " ")
    end

    --- @param entry table
    --- @return table entry
    local function add_files(entry)
        local dirs = named_tmp_dirs(entry, tmp_root)
        if real_root and real_root ~= tmp_root then
            vim.list_extend(dirs, named_tmp_dirs(entry, real_root))
        end
        if #dirs == 0 then
            return entry
        end
        local files, symlinks, git, notes = snapshot(dirs)
        entry.setup = entry.setup or {}
        if next(files) then
            entry.setup.files = files
        end
        if next(symlinks) then
            entry.setup.symlinks = symlinks
        end
        if next(git) then
            entry.setup.git = git
        end
        if #notes > 0 then
            entry.setup.other = table.concat(notes, "; ")
        end
        return entry
    end

    --- Wrap `tbl[name]` so an outermost call runs `make(args, results)`,
    --- which returns the entry to record or nil and a skip reason.
    --- @param direct_only boolean|nil Record only a call made by the test file itself, not by plugin code under test
    local function wrap(tbl, name, make, direct_only)
        local fn = tbl[name]
        tbl[name] = function(...)
            if direct_only and not in_test_file(debug.getinfo(2, "S")) then
                return fn(...)
            end
            depth = depth + 1
            local status = vim.F.pack_len(pcall(fn, ...))
            if not status[1] then
                depth = depth - 1
                error(status[2], 0)
            end
            local results = { n = status.n - 1, unpack(status, 2, status.n) }
            if depth == 1 and MiniTest.current.case then
                local case = MiniTest.current.case
                local args = vim.F.pack_len(...)
                -- At depth 1, so the wrapped functions `make` calls record
                -- nothing.
                local ok, entry, reason = pcall(with_uv_restored, function()
                    local e, r = make(args, results)
                    return e and add_files(e), r
                end)
                local record = {
                    case = case,
                    source = source_line() or test_file,
                    seq = #records + 1,
                }
                if not ok then
                    record.reason = "harness error: " .. tostring(entry)
                elseif entry then
                    entry.via = entry.via or name
                    record.entry = entry
                    if background then
                        record.entry.setup.background = true
                        if record.entry.expected == "undecided" then
                            record.entry.expected = "reject"
                        end
                    end
                    if name == "decide" then
                        verdict_record[results[1]] = record
                    end
                else
                    record.reason = reason
                end
                if record.entry or record.reason then
                    table.insert(records, record)
                end
            end
            depth = depth - 1
            return vim.F.unpack_len(results)
        end
    end

    wrap(PermissionRules, "should_auto_approve", function(a)
        local entry = { tool = "bash", command = a[1], setup = { cwd = a[3] } }
        add_rules_setup(entry.setup, a[2])
        entry.expected = shell_outcome(a[1], a[2], a[3])
        return entry
    end)

    wrap(PermissionRules, "evaluate", function(a)
        local entry = { tool = "bash", command = a[1], setup = { cwd = a[3] } }
        add_rules_setup(entry.setup, a[2])
        entry.expected = shell_outcome(a[1], a[2], a[3])
        return entry
    end)

    wrap(PermissionRules, "should_auto_reject", function(a)
        local rules = orig.rules(a[2])
        local entry = { tool = "bash", command = a[1], setup = {} }
        add_rules_setup(entry.setup, rules)
        entry.expected = shell_outcome(a[1], rules, nil)
        return entry
    end)

    wrap(PermissionRules, "is_read_only", function(a, r)
        local read_only_rules = {
            allow_settings = {},
            allow_remembered = {},
            deny = {},
            ask = {},
            tier = "read_only",
        }
        local entry = {
            tool = "bash",
            command = a[1],
            expected = r[1] and "allow"
                or shell_outcome(a[1], read_only_rules, nil) == "reject" and "reject"
                or "undecided",
            setup = {
                tier = "read_only",
                other = "no settings globs or remembered leaves; code the command reads is not read",
            },
        }
        add_config_rules(entry.setup)
        return entry
    end, true)

    --- @param via string
    --- @param tier agentic.PermAutoApproveTier
    local function leaf_entry(a, via, tier)
        local command = leaf_command(a[2])
        if not command then
            return nil,
                "leaf with a dynamic word that has no expansion syntax: "
                    .. vim.inspect(a[2], { newline = " ", indent = "" })
        end
        local entry = {
            tool = "bash",
            command = command,
            via = via,
            expected = leaf_outcome(a[1], a[2], tier),
            setup = { tier = tier or vim.NIL },
        }
        if a[1] == PermissionStructured.get_entries() then
            add_config_rules(entry.setup)
        else
            entry.setup.rules = rules_json(a[1])
            entry.setup.bundled_rules = false
        end
        return entry
    end

    wrap(PermissionStructured, "decide_leaf", function(a)
        return leaf_entry(a, "decide_leaf", a[3])
    end, true)
    wrap(PermissionStructured, "deny_leaf", function(a)
        return leaf_entry(a, "deny_leaf", "safe_write")
    end, true)
    wrap(PermissionStructured, "classify_leaf", function(a, r)
        local tier = r[1].read_only and "read_only" or "safe_write"
        return leaf_entry(a, "classify_leaf", tier)
    end, true)

    wrap(PermissionManager, "decide", function(a, r)
        local pm, kind, tool_call, diff, cwd = a[1], a[2], a[3], a[4], a[5]
        local raw = tool_call.rawInput or {}
        local kind_lc = ToolKind.normalise(kind)
        local tool
        if raw.command then
            tool = "bash"
        elseif kind_lc == "edit" then
            tool = (raw.content and not raw.old_string) and "write" or "edit"
        else
            tool = kind_lc ~= "" and kind_lc or "unknown"
        end
        local verdict = r[1]
        local rules = pm:_rules()
        local policy = pm._policy
        local setup = {
            cwd = cwd,
            approved_kinds = policy and policy.kinds
                or Config.permissions.auto_approve_kinds,
        }
        add_rules_setup(setup, rules)
        local grants = vim.tbl_map(function(s)
            return s.key
        end, pm._grant_scopes)
        if #grants > 0 then
            setup.grants = grants
        end
        if next(pm._always_cache) then
            setup.cache = vim.deepcopy(pm._always_cache)
        end
        if next(pm._edit_records) then
            setup.edit_records = vim.deepcopy(pm._edit_records)
        end
        local entry = {
            tool = tool,
            command = raw.command,
            path = raw.file_path or raw.filePath or raw.path or raw.target,
            input = not raw.command and vim.deepcopy(raw) or nil,
            kind = kind,
            diff = diff and vim.deepcopy(diff) or nil,
            expected = verdict.allow == true and "allow"
                or verdict.allow == false and "reject"
                or "undecided",
            setup = setup,
        }
        return entry
    end)

    PermissionManager.apply_safeguard = function(verdict, safeguard)
        local result = orig.apply_safeguard(verdict, safeguard)
        local record = verdict_record[verdict]
        if record and record.entry then
            record.entry.setup.auto_mode = Config.permissions.auto_mode and true
                or false
            record.entry.setup.safeguard = safeguard
            if result.allow == true then
                record.entry.expected = "allow"
            end
        end
        return result
    end

    local ok_bg, BackgroundSession =
        pcall(require, "agentic.background_session")
    if ok_bg then
        local on_request = BackgroundSession._on_request_permission
        BackgroundSession._on_request_permission = function(...)
            background = true
            local res = vim.F.pack_len(pcall(on_request, ...))
            background = false
            if not res[1] then
                error(res[2], 0)
            end
            return unpack(res, 2, res.n)
        end
    end

    local function flush()
        local fd = assert(io.open(out_path, "w"))
        for _, record in ipairs(records) do
            local state = record.case.exec and record.case.exec.state or ""
            local desc = vim.list_slice(record.case.desc, 2)
            local line = {
                source = record.source,
                name = table.concat(desc, " | "),
                seq = record.seq,
            }
            if not state:match("^Pass") then
                line.reason = "case did not pass: " .. state
            elseif record.reason then
                line.reason = record.reason
            else
                line.entry = record.entry
            end
            local ok, json = pcall(vim.json.encode, normalise(line, prefixes))
            if not ok then
                json = vim.json.encode({
                    source = line.source,
                    name = line.name,
                    seq = line.seq,
                    reason = "not JSON-encodable: " .. json,
                })
            end
            fd:write(json, "\n")
        end
        fd:close()
    end

    local run_file = MiniTest.run_file
    ---@diagnostic disable-next-line: duplicate-set-field
    MiniTest.run_file = function(file, opts)
        local reporter = opts.execute.reporter
        local finish = reporter.finish
        reporter.finish = function(...)
            flush()
            return finish(...)
        end
        return run_file(file, opts)
    end
end

--- The test files in HEAD that load a permission decision module, sorted.
--- @param root string Repository root
--- @return string[]
local function test_files(root)
    local res = vim.system({
        "git",
        "-C",
        root,
        "grep",
        "-l",
        "-E",
        [[require\("agentic\.(ui\.permission_manager|utils\.permission_rules|utils\.permission_structured|background_session)"\)]],
        "HEAD",
        "--",
        "*.test.lua",
    }, { text = true }):wait()
    assert(res.code == 0, res.stderr)
    local files = vim.tbl_map(function(line)
        return (line:gsub("^HEAD:", ""))
    end, vim.split(vim.trim(res.stdout), "\n"))
    table.sort(files)
    return files
end

--- Extract HEAD of `root` into `dir`, with `root`'s `deps/` linked in.
--- @param root string Repository root
--- @param dir string Empty directory
local function export_head(root, dir)
    local tar = dir .. ".tar"
    local res = vim.system({ "git", "-C", root, "archive", "-o", tar, "HEAD" })
        :wait()
    assert(res.code == 0, res.stderr)
    res = vim.system({ "tar", "-xf", tar, "-C", dir }):wait()
    assert(res.code == 0, res.stderr)
    vim.fn.delete(tar)
    assert(vim.uv.fs_symlink(root .. "/deps", dir .. "/deps"))
end

--- Compare records by source file, line, case name, command or path, then
--- call order. Call order comes last, as a loop over `pairs` calls in no
--- fixed order.
local function source_less(a, b)
    local fa, la = a.source:match("^(.-):?(%d*)$")
    local fb, lb = b.source:match("^(.-):?(%d*)$")
    if fa ~= fb then
        return fa < fb
    end
    if la ~= lb then
        return (tonumber(la) or 0) < (tonumber(lb) or 0)
    end
    if (a.name or "") ~= (b.name or "") then
        return (a.name or "") < (b.name or "")
    end
    local ka = a.command or a.path or ""
    local kb = b.command or b.path or ""
    if ka ~= kb then
        return ka < kb
    end
    return a.seq < b.seq
end

local function main()
    local script = debug.getinfo(1, "S").source:gsub("^@", "")
    script = vim.fn.fnamemodify(script, ":p")
    local out_dir = vim.fs.dirname(script)
    local root = vim.trim(
        vim.system({ "git", "-C", out_dir, "rev-parse", "--show-toplevel" }, {
            text = true,
        })
            :wait().stdout
    )
    local files = test_files(root)
    local tmp = vim.fn.tempname()
    vim.fn.mkdir(tmp .. "/head", "p")
    -- Uncommitted edits to the code or the tests do not reach the corpus.
    export_head(root, tmp .. "/head")
    vim.fn.chdir(tmp .. "/head")
    local jobs = {}
    local failed = {}
    local n_running, i_next = 0, 1
    local max_jobs = math.max(1, math.floor(#vim.uv.cpu_info() / 2))
    local function start_next()
        while n_running < max_jobs and i_next <= #files do
            local file = files[i_next]
            local out = ("%s/%d.jsonl"):format(tmp, i_next)
            i_next = i_next + 1
            n_running = n_running + 1
            jobs[file] = out
            vim.system({
                "nvim",
                "--headless",
                "-i",
                "NONE",
                "-u",
                "tests/init.lua",
                "-c",
                (
                    "lua local ok, err = pcall(dofile(%q).instrument, %q, %q)"
                    .. " if not ok then io.stderr:write(err) vim.cmd('cquit 2') end"
                ):format(script, out, file),
                "-c",
                ("lua require('tests.runner').run_file(%q)"):format(file),
            }, { text = true }, function(res)
                if res.code ~= 0 then
                    table.insert(failed, file)
                end
                n_running = n_running - 1
                vim.schedule(start_next)
            end)
        end
    end
    start_next()
    vim.wait(30 * 60 * 1000, function()
        return n_running == 0 and i_next > #files
    end, 200)

    local entries, skipped, seen = {}, {}, {}
    for _, file in ipairs(files) do
        local fd = io.open(jobs[file], "r")
        if not fd then
            table.insert(skipped, {
                source = file,
                seq = 0,
                reason = "test file wrote no records (crashed or hung)",
            })
        else
            for line in fd:lines() do
                local rec = vim.json.decode(line)
                if rec.entry then
                    local entry = rec.entry
                    entry.source, entry.name = rec.source, rec.name
                    local key = vim.json.encode(entry, { sort_keys = true })
                    if not seen[key] then
                        seen[key] = true
                        entry.seq = rec.seq
                        table.insert(entries, entry)
                    end
                else
                    table.insert(skipped, rec)
                end
            end
            fd:close()
        end
    end
    table.sort(entries, source_less)
    table.sort(skipped, source_less)
    for _, list in ipairs({ entries, skipped }) do
        for _, item in ipairs(list) do
            item.seq = nil
        end
    end

    --- Write `items` as a JSON array with one item per line.
    local function write(path, items)
        local lines = vim.tbl_map(function(item)
            return vim.json.encode(item, { sort_keys = true })
        end, items)
        local fd = assert(io.open(path, "w"))
        fd:write("[\n", table.concat(lines, ",\n"), "\n]\n")
        fd:close()
    end
    write(out_dir .. "/corpus.json", entries)
    write(out_dir .. "/corpus-skipped.json", skipped)
    vim.fn.delete(tmp, "rf")
    if #failed > 0 then
        io.stderr:write(
            "Test files that exited non-zero: "
                .. table.concat(failed, ", ")
                .. "\n"
        )
    end
    print(("%d entries, %d skipped"):format(#entries, #skipped))
end

if arg and arg[0] and debug.getinfo(1, "S").source:find(arg[0], 1, true) then
    main()
end

return M
