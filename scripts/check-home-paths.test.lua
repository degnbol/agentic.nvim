local assert = require("tests.helpers.assert")

local SCRIPT = vim.fn.fnamemodify(debug.getinfo(1, "S").source:sub(2), ":p:h")
    .. "/check-home-paths.sh"

local HOME = "/Users/somebody"
local ALLOW = "scripts/check-home-paths.allow.tsv"

--- Runs `cmd` and asserts that it succeeds.
--- @param cmd string[]
local function run(cmd)
    vim.fn.system(cmd)
    assert.equal(vim.v.shell_error, 0)
end

--- Runs the check in a new git repo that tracks `files`.
--- @param files table<string, string> Text of each file, by repo-relative path.
--- @return integer code
--- @return string out
local function check(files)
    local dir = vim.fn.tempname()
    for path, text in pairs(files) do
        local file = dir .. "/" .. path
        vim.fn.mkdir(vim.fn.fnamemodify(file, ":h"), "p")
        vim.fn.writefile(vim.split(text, "\n"), file)
    end
    run({ "git", "-C", dir, "init", "-q" })
    run({ "git", "-C", dir, "add", "-A" })
    -- vim.fn.system, not vim.system():wait(): it blocks without running the
    -- event loop, which a mini.test case must not run.
    local out = vim.fn.system({
        "sh",
        "-c",
        'cd "$1" && HOME="$2" exec "$3"',
        "sh",
        dir,
        HOME,
        SCRIPT,
    })
    local code = vim.v.shell_error
    vim.fn.delete(dir, "rf")
    return code, out
end

--- Asserts the check's verdict on one file.
--- @param path string Repo-relative path of the file.
--- @param text string
--- @param rule string|false The rule that reports the file, false for none.
--- @param extra table<string, string>|nil More files of the repo.
local function verdict(path, text, rule, extra)
    local files = vim.deepcopy(extra or {})
    files[path] = text
    local code, out = check(files)
    assert.equal(code, rule and 1 or 0)
    assert.equal(out:find(path .. ":", 1, true) ~= nil, rule ~= false)
    if rule then
        assert.is_true(out:find(": " .. rule .. ": ", 1, true) ~= nil)
    end
end

describe("scripts/check-home-paths", function()
    local cases = {
        { "README.md", "plain text", false },
        -- Path literals in non-test files.
        { "pi/a.ts", "// ~/dotfiles/x", "user-home" },
        { "README.md", "see $HOME/dotfiles/x", "user-home" },
        { "README.md", "/Users/bob/x", "user-home" },
        { "README.md", "/home/bob/x", "user-home" },
        { "README.md", "https://example.com/home/page", false },
        -- Config paths: whole-token allowlist, ~/.config is $XDG_CONFIG_HOME.
        { "README.md", "`$XDG_CONFIG_HOME/lsp/servers.json`", false },
        { "README.md", "~/.config/lsp/servers.json.", false },
        { "README.md", "${HOME}/.config/lsp/servers.json", false },
        { "README.md", "$XDG_CONFIG_HOME/lsp/servers.jsonc", "config" },
        { "README.md", "strips `$XDG_CONFIG_HOME/nvim` from rtp", false },
        { "README.md", "${XDG_CONFIG_HOME}/nvim/init.lua", "config" },
        { "README.md", "~/.config/foo", "config" },
        { "README.md", "$XDG_CONFIG_HOME", "config" },
        -- Getters in non-test code.
        { "pi/a.ts", "const h = homedir();", "getter" },
        { "pi/a.ts", "process.env.XDG_CONFIG_HOME", "getter" },
        { "pi/a.ts", "process.env.HOME", "getter" },
        { "pi/a.ts", "// `$XDG_CONFIG_HOME/nvim` is skipped", false },
        { "lua/a.lua", 'vim.fn.stdpath("config")', "getter" },
        { "lua/a.lua", "vim.uv.os_homedir()", "getter" },
        { "lua/a.lua", 'os.getenv("HOME")', "getter" },
        { "lua/a.lua", 'vim.fn.expand("~/x")', "getter" },
        { "pi/a.py", "Path.home()", "getter" },
        { "pi/a.py", 'os.environ["HOME"]', "getter" },
        { "README.md", "call homedir() for it", false },
        -- Test files: only the path in $HOME is flagged.
        { "pi/a.test.ts", "/Users/bob/x ~/dotfiles homedir()", false },
        { "pi/a.test.ts", HOME .. "/x", "home" },
        { "pi/a.test.ts", HOME .. "else/x", false },
        { "tests/fixtures/a.md", HOME .. "/x", "home" },
        { "tests/a.lua", "/Users/bob/x", false },
        { "pi/test/a.ts", "/Users/bob/x", false },
        { "pi/fixtures/a.json", "/home/bob/x", false },
        -- Lua requires.
        { "lua/a.lua", 'require("utils")', "require" },
        { "lua/a.lua", 'pcall(require, "utils")', "require" },
        { "tests/a_test.lua", "require('utils.x')", "require" },
        {
            "lua/a.lua",
            'require("agentic.x") require "mini.test" require("fzf-lua")',
            false,
        },
        -- Skipped files.
        { "notes/a.md", "/Users/bob/x", false },
        { "pi/dist/a.js", "homedir()", false },
        { "scripts/check-home-paths.sh", "/Users/bob/x", false },
    }
    for _, case in ipairs(cases) do
        local path, text, rule = case[1], case[2], case[3]
        local name =
            string.format("%s %s: %s", rule and "flags" or "passes", path, text)
        it(name, function()
            verdict(path, text, rule)
        end)
    end

    it("passes a finding on an allowlisted line of its file", function()
        local allow = { [ALLOW] = "path\ttext\npi/a.ts\tx = homedir()" }
        verdict("pi/a.ts", "const x = homedir();", false, allow)
        verdict("pi/b.ts", "const x = homedir();", "getter", allow)
        verdict("pi/a.ts", "const y = homedir();", "getter", allow)
        local xdg = { [ALLOW] = "path\ttext\nx.sh\t:-$HOME/.config}/foo" }
        verdict("x.sh", 'd="${XDG_CONFIG_HOME:-$HOME/.config}/foo"', false, xdg)
    end)

    it("flags an allowlist row that passes no line", function()
        verdict(ALLOW, "path\ttext\npi/a.ts\tx = homedir()", "stale-allow")
    end)
end)
