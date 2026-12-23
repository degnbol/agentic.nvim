--- Health check for agentic.nvim
--- This file is auto-discovered by :checkhealth
--- Users can run :checkhealth agentic to see only agentic.nvim health
--- @class agentic.Health
local M = {}
local vim_health = vim.health

--- Reports whether an executable is on PATH.
--- @param exe string
--- @param report_missing fun(msg: string)
local function check_exe(exe, report_missing)
    if vim.fn.executable(exe) == 1 then
        vim_health.ok(exe .. ": installed")
    else
        report_missing(
            exe .. ": not found in PATH (see :h agentic-requirements)"
        )
    end
end

function M.check()
    local Config = require("agentic.config")

    vim_health.start("agentic.nvim")
    local nvim_version = tostring(vim.version())
    if vim.fn.has("nvim-0.13") == 1 then
        vim_health.ok("Neovim version " .. nvim_version)
    else
        vim_health.error(
            "Neovim >= 0.13.0 required (current: " .. nvim_version .. ")"
        )
    end
    for _, exe in ipairs({ "git", "rg" }) do
        check_exe(exe, vim_health.error)
    end

    vim_health.start("pi")
    local command = Config.pi.command
    if vim.fn.executable(vim.fn.expand(command)) == 1 then
        vim_health.ok(string.format("%s: installed", command))
    else
        vim_health.error(
            string.format("%s: not found in PATH or not executable", command),
            { "Install pi: npm install -g @earendil-works/pi-coding-agent" }
        )
    end
    local optional = require("agentic.pi.pi_client").OPTIONAL_EXTENSIONS
    for _, name in ipairs(Config.pi.extensions or {}) do
        if not optional[name] then
            vim_health.error(
                string.format(
                    "pi.extensions: unknown extension %q; known: %s",
                    name,
                    table.concat(vim.tbl_keys(optional), ", ")
                )
            )
        end
    end

    vim_health.start("Optional Dependencies")
    local optional_exes = { "make", "just" }
    local formatter = Config.tool_call_display.execute_formatter
    if formatter then
        table.insert(optional_exes, 1, formatter)
    end
    for _, exe in ipairs(optional_exes) do
        check_exe(exe, vim_health.info)
    end
    if vim.fn.executable("just") == 1 then
        local just_version = vim.version.parse(
            vim.system({ "just", "--version" }):wait().stdout or "",
            { strict = false }
        )
        if not just_version or vim.version.lt(just_version, { 1, 60, 0 }) then
            vim_health.warn(
                string.format(
                    "just %s: justfiles are read with just >= 1.60 only",
                    tostring(just_version)
                )
            )
        end
    end
    local Clipboard = require("agentic.ui.clipboard")
    if Clipboard.is_img_clip_installed() then
        vim_health.ok("hakonharnes/img-clip.nvim: installed")
    else
        vim_health.info(
            "hakonharnes/img-clip.nvim: not installed (optional - enables image pasting from clipboard)"
        )
    end
end

return M
