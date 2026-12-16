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
map("n", "<Plug>(agentic-recover-session)", agentic("recover_session"))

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

-- Records each buffer write in the activity log of its repository
local activity_group = vim.api.nvim_create_augroup("agentic.activity_log", {})
vim.api.nvim_create_autocmd("BufWritePre", {
    group = activity_group,
    callback = function(args)
        vim.b[args.buf].agentic_write_start =
            require("agentic.utils.activity_log").now()
    end,
})
vim.api.nvim_create_autocmd("BufWritePost", {
    group = activity_group,
    callback = function(args)
        local start = vim.b[args.buf].agentic_write_start
        if start then
            require("agentic.utils.activity_log").record_write(
                args.match,
                start
            )
        end
    end,
})

--- A subcommand of `:Agentic`.
--- @class agentic.Subcommand
--- @field run fun(args: string[], mods: vim.api.keyset.cmd_mods, text: string) Run with the arguments after the subcommand name, split and as typed
--- @field complete? fun(): string[] The candidates for its first argument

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
    new = {
        run = function(_args, mods, text)
            require("agentic").new_session({
                mods = mods,
                auto_add_to_context = false,
                prompt = text ~= "" and text or nil,
            })
        end,
    },
    resume = {
        run = function(_args, mods, text)
            -- As typed: a title can hold runs of spaces.
            require("agentic").resume_session(text, mods)
        end,
    },
    recover = {
        run = function(args)
            require("agentic").recover_session(args[1])
        end,
        complete = function()
            return require("agentic.session_resume").trashed_ids()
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
    local text = args.args:gsub("^%s*%S+%s*", "", 1)
    subcommand.run(vim.list_slice(args.fargs, 2), args.smods, text)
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
        elseif
            position == 2
            and subcommands[args[1]]
            and subcommands[args[1]].complete
        then
            values = subcommands[args[1]].complete()
        else
            return {}
        end
        return vim.tbl_filter(function(value)
            return vim.startswith(value, arg_lead)
        end, values)
    end,
    desc = "Show the agentic chat or start a session. `new [{prompt}]`: start another session. `view {id}`: show a view of the session. `resume [{query}]`: resume the saved session a session id prefix or exact title matches, else pick one. `recover [{id}]`: restore the newest deleted session, or the one a session id prefix matches. A split or tab modifier opens a new window.",
})
