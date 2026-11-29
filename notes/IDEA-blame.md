# Git blame, but for agents

Run something like `<leader>gb` in a buffer, e.g. on an uncommited hunk and see who wrote it.
This requires a few upgrades to the infrastructure.

The tools like Edit needs to mark the hunk changed by the given agent.
Same for changes detected through Execution, which is harder. That detection is its own task independently of this.
Then a way to retrieve this info in neovim, i.e. a UI design.
The rest probably belongs in ~/dotfiles/config/pi/
