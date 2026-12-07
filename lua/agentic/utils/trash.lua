--- The plugin's trash: a delete moves a file here, with a record of where it
--- came from, so a restore can move it back. `DIR/files/` holds the files,
--- `DIR/info/<name>.json` the record of `DIR/files/<name>`.
--- @class agentic.Trash
--- @field DIR string The trash directory
local Trash = {}

Trash.DIR = vim.fn.stdpath("state") .. "/agentic/trash"

--- @class agentic.Trash.Entry
--- @field name string The file's name in `DIR/files/`
--- @field original string The path the file was trashed from
--- @field time integer When it was trashed, in microseconds since the epoch

--- @param name string
--- @return string
local function file_path(name)
    return Trash.DIR .. "/files/" .. name
end

--- @param name string
--- @return string
local function info_path(name)
    return Trash.DIR .. "/info/" .. name .. ".json"
end

--- Move `from` to `to`, copying and removing across filesystems.
--- @param from string
--- @param to string
--- @return boolean ok
--- @return string|nil err
local function move(from, to)
    local ok, err, code = vim.uv.fs_rename(from, to)
    if ok then
        return true, nil
    end
    if code ~= "EXDEV" then
        return false, err
    end
    ok, err = vim.uv.fs_copyfile(
        from,
        to,
        { excl = true, ficlone = false, ficlone_force = false }
    )
    if not ok then
        return false, err
    end
    ok, err = vim.uv.fs_unlink(from)
    if not ok then
        vim.uv.fs_unlink(to)
        return false, err
    end
    return true, nil
end

--- Make the directory `dir` and its parents.
--- @param dir string
--- @return boolean ok
--- @return string|nil err
local function make_dir(dir)
    -- `mkdir()` raises an error rather than returning one.
    local ok, err = pcall(vim.fn.mkdir, dir, "p")
    if not ok then
        return false, tostring(err)
    end
    return true, nil
end

--- A name in `DIR/files/` for `basename` that neither a file nor a record
--- takes: `basename`, else `<root>-2<ext>`, `<root>-3<ext>`, …
--- @param basename string
--- @return string
local function free_name(basename)
    local root = vim.fn.fnamemodify(basename, ":r")
    local ext = basename:sub(#root + 1)
    local name = basename
    local n = 1
    while vim.uv.fs_stat(file_path(name)) or vim.uv.fs_stat(info_path(name)) do
        n = n + 1
        name = string.format("%s-%d%s", root, n, ext)
    end
    return name
end

--- Read the record of `name`.
--- @param name string
--- @return agentic.Trash.Entry|nil entry Nil when it cannot be read
local function read_record(name)
    local file = io.open(info_path(name), "r")
    if not file then
        return nil
    end
    local content = file:read("*a")
    file:close()
    local ok, record = pcall(vim.json.decode, content)
    if
        not ok
        or type(record) ~= "table"
        or type(record.original) ~= "string"
        or type(record.time) ~= "number"
    then
        return nil
    end
    --- @type agentic.Trash.Entry
    local entry =
        { name = name, original = record.original, time = record.time }
    return entry
end

--- The names in `dir`, none when it does not exist.
--- @param dir string
--- @return string[]
local function names_in(dir)
    if vim.fn.isdirectory(dir) == 0 then
        return {}
    end
    return vim.fn.readdir(dir)
end

--- The trash's entries, newest first: the readable records whose file is in
--- the trash.
--- @return agentic.Trash.Entry[]
function Trash.list()
    local entries = {} --- @type agentic.Trash.Entry[]
    for _, info_name in ipairs(names_in(Trash.DIR .. "/info")) do
        local name = info_name:match("^(.+)%.json$")
        local entry = name and read_record(name)
        if entry and vim.uv.fs_stat(file_path(entry.name)) then
            table.insert(entries, entry)
        end
    end
    table.sort(entries, function(a, b)
        return a.time > b.time
    end)
    return entries
end

--- Remove the file and record of `name` for good.
--- @param name string
local function remove(name)
    os.remove(file_path(name))
    os.remove(info_path(name))
end

--- Remove the oldest entries for good until at most `max_entries` remain.
--- Also removes a file with no readable record. A record with no file
--- stays: another instance can be between the record and the move of its
--- `put`.
--- @param max_entries integer
function Trash.purge(max_entries)
    local entries = Trash.list()
    local listed = {} --- @type table<string, true>
    for _, entry in ipairs(entries) do
        listed[entry.name] = true
    end
    for _, name in ipairs(names_in(Trash.DIR .. "/files")) do
        if not listed[name] then
            remove(name)
        end
    end
    for i = #entries, max_entries + 1, -1 do
        remove(entries[i].name)
    end
end

--- Move the file at `path` into the trash, under its basename (with a `-2`,
--- `-3`… suffix when taken), beside a record of `path`. Then purge the trash
--- to `max_entries` (`Trash.purge`).
--- @param path string
--- @param max_entries integer
--- @return boolean ok
--- @return string|nil err
function Trash.put(path, max_entries)
    path = vim.fn.fnamemodify(path, ":p")
    if not vim.uv.fs_stat(path) then
        return false, "No such file: " .. path
    end
    for _, dir in ipairs({ Trash.DIR .. "/files", Trash.DIR .. "/info" }) do
        local made, err = make_dir(dir)
        if not made then
            return false, err
        end
    end
    local name = free_name(vim.fs.basename(path))
    local now = assert(vim.uv.clock_gettime("realtime"))
    local record = vim.json.encode({
        original = path,
        time = now.sec * 1e6 + math.floor(now.nsec / 1e3),
    })
    -- The record first: a file in the trash with no record is purged.
    local info = io.open(info_path(name), "w")
    if not info then
        return false, "Cannot write the trash record of " .. path
    end
    info:write(record)
    info:close()
    local ok, err = move(path, file_path(name))
    if not ok then
        os.remove(info_path(name))
        return false, err
    end
    Trash.purge(max_entries)
    return true, nil
end

--- Move a trashed file back to where it was trashed from, making its parent
--- directory, and remove its record. Refuses when a file is at that path.
--- @param name string|nil The entry's `name`; nil takes the newest entry
--- @return string|nil restored The path restored to; nil on failure
--- @return string|nil err
function Trash.restore(name)
    local entry = vim.iter(Trash.list()):find(function(e)
        return name == nil or e.name == name
    end) --[[@as agentic.Trash.Entry|nil]]
    if not entry then
        return nil,
            name and ("Not in the trash: " .. name) or "The trash is empty"
    end
    if vim.uv.fs_stat(entry.original) then
        return nil, "A file is in the way: " .. entry.original
    end
    local made, mkdir_err = make_dir(vim.fs.dirname(entry.original))
    if not made then
        return nil, mkdir_err
    end
    local ok, err = move(file_path(entry.name), entry.original)
    if not ok then
        return nil, err
    end
    os.remove(info_path(entry.name))
    return entry.original, nil
end

return Trash
