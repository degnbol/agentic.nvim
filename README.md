# agentic.nvim

An AI chat interface in Neovim for the [pi](https://pi.dev) coding agent.

## Features

### Sessions

- Any number of sessions, each chat in any window of any tabpage (`:Agentic`, `:tab Agentic`, `:vert Agentic`)
- `:Agentic resume` picks a saved session, `:Agentic new {prompt}` starts one
- `:w` of the input sends the prompt. `<CR><CR>`, `<CR>{motion}` and visual `<CR>` send part of it
- Prompts queue during a usage limit and send when it lifts
- A bell and badge when a chat needs you and you are not looking at it
- Panels below the chat: agents, todos, code, files, diagnostics, and the files the agent changed

### Rendering

- Shell commands formatted with `shfmt` and highlighted
- Coloured grep output, aligned markdown tables, LaTeX math as images
- Prose hard-wrapped as it streams, long tool output folded

### Permissions

- Every call is judged by what it does: reads, writes, network, code it runs
- Shell commands are parsed, so each command in a pipeline, loop or substitution is checked
- Your policy maps effects on targets (tracked, dirty, granted, path globs, hosts) to allow, ask or deny
- `/grant` a directory to allow writes that git can undo
- Claude Code's auto mode classifier decides what the policy leaves open
- The decision is a pi extension, so pi's own TUI can load it too (see `pi/README.md`)

### Web

- `web_fetch` reads HTML, PDF, spreadsheets and docx as markdown
- Papers by DOI, PMID or PMCID, from your Zotero library or an open-access copy, with their supplementary files, code and data

## Requirements

Neovim 0.13+, [pi](https://pi.dev), git and [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) on PATH, and pi's `shellPath` set to `zsh`. Optional: shfmt, GNU make, just 1.60+, the `bash` or `zsh` treesitter parser, and snacks.nvim's `image` module for math. See `:help agentic-requirements`.

## Setup

The plugin works without a setup call. To change options, call `setup()` before the first session:

```lua
require("agentic").setup({
    -- ... any overrides
})
```

All options with defaults: [`lua/agentic/config_default.lua`](lua/agentic/config_default.lua).

## pi package

`pi/` is also a pi package of extensions that work without Neovim: a commit tool for the agent's own changes, an LSP tool, web tools, doc triggers and more. See [`pi/README.md`](pi/README.md).

## Documentation

Full reference: `:help agentic.txt`

## Licence

[MIT](LICENSE.txt)

## Credit

Originally a fork of [carlos-algms/agentic.nvim](https://github.com/carlos-algms/agentic.nvim).

