local assert = require("tests.helpers.assert")

describe("agentic.utils.Trash", function()
    local Trash = require("agentic.utils.trash")
    local original_dir = Trash.DIR

    --- A temp directory holding the files a test trashes.
    --- @type string
    local root

    --- Make a file under `root` and give its path.
    --- @param name string
    --- @param content string|nil
    --- @return string path
    local function make_file(name, content)
        local path = root .. "/" .. name
        vim.fn.mkdir(vim.fs.dirname(path), "p")
        vim.fn.writefile({ content or name }, path)
        return path
    end

    --- @param path string
    --- @return boolean
    local function exists(path)
        return vim.uv.fs_stat(path) ~= nil
    end

    before_each(function()
        root = vim.fn.tempname()
        vim.fn.mkdir(root, "p")
        Trash.DIR = root .. "/trash"
    end)

    after_each(function()
        Trash.DIR = original_dir
        vim.fs.rm(root, { recursive = true, force = true })
    end)

    it("moves the file into the trash with a record", function()
        local path = make_file("a/s.jsonl")

        local ok, err = Trash.put(path, 10)

        assert.is_true(ok)
        assert.is_nil(err)
        assert.is_false(exists(path))
        local entries = Trash.list()
        assert.equal(1, #entries)
        assert.equal(path, entries[1].original)
        assert.is_true(exists(Trash.DIR .. "/files/" .. entries[1].name))
    end)

    it("fails for a missing file", function()
        local ok, err = Trash.put(root .. "/nope", 10)

        assert.is_false(ok)
        assert.is_not_nil(err)
        assert.same({}, Trash.list())
    end)

    it("keeps both files of the same basename", function()
        local first = make_file("a/s.jsonl", "first")
        local second = make_file("b/s.jsonl", "second")

        Trash.put(first, 10)
        Trash.put(second, 10)

        local entries = Trash.list()
        assert.equal(2, #entries)
        assert.are_not.equal(entries[1].name, entries[2].name)
    end)

    it("lists newest first", function()
        local first = make_file("first")
        local second = make_file("second")
        Trash.put(first, 10)
        Trash.put(second, 10)

        local entries = Trash.list()

        assert.equal(second, entries[1].original)
        assert.equal(first, entries[2].original)
        assert.is_true(entries[1].time > entries[2].time)
    end)

    it("removes only the oldest entry past the cap", function()
        local paths = { make_file("1"), make_file("2"), make_file("3") }
        Trash.put(paths[1], 2)
        Trash.put(paths[2], 2)

        Trash.put(paths[3], 2)

        local originals = vim.tbl_map(function(entry)
            return entry.original
        end, Trash.list())
        assert.same({ paths[3], paths[2] }, originals)
        assert.equal(2, #vim.fn.readdir(Trash.DIR .. "/files"))
    end)

    it("purges a file with no record, not a record with no file", function()
        local kept = make_file("kept")
        Trash.put(kept, 10)
        vim.fn.writefile({ "orphan" }, Trash.DIR .. "/files/orphan")
        vim.fn.writefile(
            { vim.json.encode({ original = "/x", time = 1 }) },
            Trash.DIR .. "/info/gone.json"
        )

        Trash.purge(10)

        assert.equal(1, #Trash.list())
        assert.same(
            { Trash.list()[1].name },
            vim.fn.readdir(Trash.DIR .. "/files")
        )
        assert.is_not_nil(vim.uv.fs_stat(Trash.DIR .. "/info/gone.json"))
    end)

    it("restores the newest entry without an argument", function()
        local first = make_file("first")
        local second = make_file("second")
        Trash.put(first, 10)
        Trash.put(second, 10)

        local restored, err = Trash.restore()

        assert.equal(second, restored)
        assert.is_nil(err)
        assert.same({ "second" }, vim.fn.readfile(second))
        assert.is_false(exists(first))
        assert.equal(1, #Trash.list())
    end)

    it("restores the entry of a given name", function()
        local first = make_file("first")
        local second = make_file("second")
        Trash.put(first, 10)
        Trash.put(second, 10)

        local entry = vim.iter(Trash.list()):find(function(e)
            return e.original == first
        end)

        assert.equal(first, Trash.restore(entry.name))

        assert.is_true(exists(first))
        assert.is_false(exists(second))
        assert.equal(second, Trash.list()[1].original)
    end)

    it("recreates a missing parent directory", function()
        local path = make_file("gone/s.jsonl")
        Trash.put(path, 10)
        vim.fs.rm(root .. "/gone", { recursive = true })

        assert.equal(path, Trash.restore())

        assert.is_true(exists(path))
    end)

    it("refuses to overwrite an existing target", function()
        local path = make_file("s")
        Trash.put(path, 10)
        make_file("s", "new")

        local restored, err = Trash.restore()

        assert.is_nil(restored)
        assert.is_not_nil(err)
        assert.same({ "new" }, vim.fn.readfile(path))
        assert.equal(1, #Trash.list())
    end)

    it("refuses when nothing matches", function()
        local restored, err = Trash.restore("none")

        assert.is_nil(restored)
        assert.is_not_nil(err)
    end)
end)
