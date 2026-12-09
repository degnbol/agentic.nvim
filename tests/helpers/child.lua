-- Helper to create isolated child Neovim instances with plugin loaded

local MiniTest = require("mini.test")

--- @class tests.helpers.Child : MiniTest.child
--- @field launch fun() Restart child, put the plugin on the runtimepath with each pi process a stand-in (`tests.mocks.pi_process_mock`), pi's session list a stand-in (`tests.mocks.pi_sessions_mock`) and the pi command set to `true`, and source its `plugin/` file as startup does
--- @field setup fun() `launch`, then run agentic.setup()
--- @field flush fun() Flush pending scheduled callbacks in child neovim and wait a bit to ensure they are processed
--- @field new_session fun() Start another session with nothing added to its context, show its chat, then `flush`
--- @field open_session fun(session_id: string) Open the chat with `:Agentic`, answer the setup of its new pi process with `session_id`, then `flush`
--- @field configured_key fun(...: string): string The first key at the path of names under `Config.keymaps` in the child, for example `("widget", "toggle_info")`, as `keytrans` writes it (`<localLeader>` resolved), for `type_keys` and `maparg`

--- @class tests.helpers.ChildModule
local M = {}

--- Create a new child Neovim instance with the plugin pre-loaded
--- @return tests.helpers.Child child Child Neovim instance with setup() method
function M.new()
    local child = MiniTest.new_child_neovim() --[[@as tests.helpers.Child]]
    local root_dir = vim.fn.getcwd()

    function child.launch()
        child.restart({ "-u", "NONE" })
        child.lua("vim.opt.rtp:prepend(...)", { root_dir })

        child.lua([[require("tests.mocks.pi_process_mock").install()]])
        child.lua([[require("tests.mocks.pi_sessions_mock").install()]])

        -- The plugin checks that the pi command is executable.
        child.lua([[require("agentic.config").pi.command = "true"]])

        -- `-u NONE` skips loading plugins.
        child.cmd("runtime plugin/agentic.lua")
    end

    function child.setup()
        child.launch()
        child.lua([[
            require("agentic").setup()
        ]])
    end

    function child.flush()
        child.lua([[
          vim.cmd("redraw")
        ]])

        child.api.nvim_eval("1")
    end

    function child.new_session()
        child.lua(
            [[require("agentic").new_session({ auto_add_to_context = false })]]
        )
        child.flush()
    end

    function child.open_session(session_id)
        child.cmd("Agentic")
        child.flush()
        child.lua(
            [[require("tests.mocks.pi_process_mock").last():answer_setup(...)]],
            { session_id }
        )
        child.flush()
    end

    function child.configured_key(...)
        return child.lua(
            [[
local lhs = require("agentic.config").keymaps
for _, name in ipairs({ ... }) do
    lhs = lhs[name]
end
while type(lhs) == "table" do
    lhs = lhs[1]
end
return vim.fn.keytrans(vim.keycode(lhs))
]],
            { ... }
        )
    end

    return child
end

return M
