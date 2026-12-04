-- Highlight groups, <Plug> mappings and commands for agentic.nvim
-- Users map their preferred keys to these; e.g. vim.keymap.set("n", "<leader>io", "<Plug>(agentic-open)")

require("agentic.theme").setup()

local function agentic(fn)
    return function()
        require("agentic")[fn]()
    end
end

local map = vim.keymap.set

map("n", "<Plug>(agentic-open)", agentic("open"))

-- Session management
map("n", "<Plug>(agentic-new-session)", agentic("new_session"))
map("n", "<Plug>(agentic-resume-session)", agentic("resume_session"))

-- Context: add file / selection / diagnostics
map("n", "<Plug>(agentic-add-file)", agentic("add_file"))
map("x", "<Plug>(agentic-add-selection)", agentic("add_selection"))
map(
    "n",
    "<Plug>(agentic-add-diagnostics)",
    agentic("add_current_line_diagnostics")
)
map(
    "n",
    "<Plug>(agentic-add-buffer-diagnostics)",
    agentic("add_buffer_diagnostics")
)

-- Send operator: use as motion (g@) in normal mode, direct call in visual
map("n", "<Plug>(agentic-send)", function()
    vim.o.operatorfunc = "v:lua.require'agentic'.send_operatorfunc"
    vim.api.nvim_feedkeys("g@", "n", false)
end)
map("n", "<Plug>(agentic-send-line)", function()
    vim.o.operatorfunc = "v:lua.require'agentic'.send_operatorfunc"
    vim.api.nvim_feedkeys("g@_", "n", false)
end)
map("x", "<Plug>(agentic-send)", agentic("add_selection"))

--- A subcommand of `:Agentic`.
--- @class agentic.Subcommand
--- @field run fun(args: string[], mods: vim.api.keyset.cmd_mods) Run with the arguments after the subcommand name
--- @field complete fun(): string[] The candidates for its first argument

--- The subcommands of `:Agentic`, by name.
--- @type table<string, agentic.Subcommand>
local subcommands = {
    view = {
        run = function(args, mods)
            if #args ~= 1 then
                require("agentic.utils.logger").notify(
                    "Usage: :Agentic view {id}",
                    vim.log.levels.ERROR
                )
                return
            end
            require("agentic").open_view(args[1], mods)
        end,
        complete = function()
            return require("agentic.pi.pi_views").ids()
        end,
    },
}

vim.api.nvim_create_user_command("Agentic", function(args)
    local name = args.fargs[1]
    if not name then
        require("agentic").open({
            mods = args.smods,
            auto_add_to_context = false,
        })
        return
    end
    local subcommand = subcommands[name]
    if not subcommand then
        require("agentic.utils.logger").notify(
            "Unknown subcommand: " .. name,
            vim.log.levels.ERROR
        )
        return
    end
    subcommand.run(vim.list_slice(args.fargs, 2), args.smods)
end, {
    nargs = "*",
    complete = function(arg_lead, cmd_line)
        -- Parsed, so modifiers and ranges before the command name are not
        -- taken for arguments.
        local args = vim.api.nvim_parse_cmd(cmd_line, {}).args --[[@as string[] ]]
        -- The argument being completed is the last one, or a new one after
        -- a trailing space.
        local position = #args + (arg_lead == "" and 1 or 0)
        local values
        if position == 1 then
            values = vim.tbl_keys(subcommands)
            table.sort(values)
        elseif position == 2 and subcommands[args[1]] then
            values = subcommands[args[1]].complete()
        else
            return {}
        end
        return vim.tbl_filter(function(value)
            return vim.startswith(value, arg_lead)
        end, values)
    end,
    desc = "Show the agentic chat or start a session. `view {id}`: show a view of the session. A split or tab modifier opens a new window.",
})

vim.api.nvim_create_user_command("AgenticResume", function(args)
    require("agentic").resume_session(args.args, args.smods)
end, {
    nargs = "?",
    desc = "Resume the saved session a session id prefix or exact title matches, else pick one; split and tab modifiers open a new window",
})
