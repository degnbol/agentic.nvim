# agentic.nvim

An AI chat interface in neovim for the [pi](https://pi.dev) coding agent.

## Features

### Session & workflow

- Any number of sessions, each chat in any window of any tabpage
- Prompts queue during a usage limit and send when it lifts
- Attention bell/badge when chat is unfocused or no chat window follows
- Follow toggle (default: `<localLeader>F`)
- `:Agentic` shows the chat in the current window, and modifiers such as `:tab Agentic` or `:vert Agentic` place it
- Todos / code / files / diagnostics panels below the chat, in a configurable order (`windows.stack`)
- Changed-files panel (default: `<localLeader>f`) — one row per file the agent created or edited this session (see `:help agentic-file-activity`)
- External UI hook (`AgenticHeadersChanged` autocmd, see `:help AgenticHeadersChanged`) for plugins like [incline.nvim](https://github.com/b0o/incline.nvim)
- `:w[rite]` of your input prompt submits it (by default).
  - Opt-in register copy via `settings.send_register`.
  - Partial prompt submit (similar to Claude Code stash functionality.
    - `<CR><CR>` sends the current line (with count), `<CR>{motion}` sends the motion range, visual `<CR>` sends the selection.
  - Set new keymaps that put common custom prompts in the input. Comes with `<localLeader>c` for "Continue"
- Completion of any terms mentioned in chat
- Navigation keymap (default: `[[` and `]]`) for cursor jump between prompts.
- `:Agentic new [{prompt}]` — start another chat session, with an optional first prompt.
- `:Agentic resume [{query}]` — the session picker, or the saved session the query matches (`session_id` prefix, else exact title, case-insensitive). Several matches open the picker on them. Resuming shows the saved chat and starts pi on the session. With `sessions.cd_on_load` (default `true`), nvim's working directory is changed to the session's recorded cwd.

### Rendering

- Bash-formatted shell commands (`shfmt` + treesitter injection)
- Grep/search output colouring — paths, line numbers, separators, match highlights
- Markdown tables aligned column-by-column
- Native vim folding for long tool output
- Sign-column block decorations
- Prose hard-wrapped at a fixed `wrap_width`, as it streams.

### Permissions

- Every tool call is decided by a pi extension (`pi/permissions/`), so the same decision applies with no UI, and in pi's own TUI when it loads `pi/dist/permissions.js`. Neovim shows its prompts and records.
- Effects and a policy — every call is judged by what it does (reads, writes, net, code it runs, system changes) and on which target. Your policy maps effects on targets (facts such as tracked, dirty or granted, path globs, hosts) to allow, ask or deny.
- Parse-tree shell command analysis — parses each command with the `zsh` tree-sitter grammar (bundled) and finds the effects of every simple command in it from command data, so pipelines, loops, conditionals, substitutions, redirects and the code a script, makefile or justfile runs are each checked. Patterns match tokenised option identifiers, so option clustering (`sort -uo out`) and GNU abbreviation (`--out=x`) are matched where globs would not.
- While a prompt is shown, its tool call's footer and the parts of its command that nothing approves are highlighted (`permissions.highlight_unapproved`)
- `/grant` — per-session paths under which the default policy allows recoverable writes (git-tracked and clean, or under a tmp root)
- Claude Code's auto mode classifier decides what the policy leaves undecided, as Claude Code does
- "Allow always" / "Reject always" for the session: per file for edits, per simple command for shell commands
- Configured in `<pi agent dir>/agentic/permissions.json` and `commands.json` (`:help agentic-permissions-config`)

### Web

- `web_fetch` gives HTML, PDF, spreadsheets and docx as markdown
- A paper by DOI, PMID or PMCID is read from your Zotero library, else from a legal open-access copy, else from a paper library that another pi extension adds (`registerLibrary`)
- The result for a paper lists its supplementary files, code and data
- Code repositories (GitHub, GitLab, Codeberg) are read through the host's API

## Requirements

- A recent Neovim and [pi](https://pi.dev) on PATH. For the Neovim version and
  the install command, see `:help agentic-requirements`.
- pi's `shellPath` setting set to a `zsh` path. Under any other shell, every
  shell command prompts.

### Treesitter parsers

Install the `bash` or `zsh` parser for shell command highlighting in chat. See `:help agentic-requirements-parsers`.

Code-fence and diff language labels are resolved through Neovim's registered
filetype↔parser mappings (`vim.treesitter.language.get_lang`). A filetype whose
parser name differs from it (`sh`→`bash`, `cs`→`c_sharp`) only labels correctly
once that mapping is registered. [nvim-treesitter](https://github.com/nvim-treesitter/nvim-treesitter)
registers these on parser install and is the recommended way to manage parsers.
Without it, register mappings yourself via `vim.treesitter.language.register`.

### Math rendering (optional)

If [`snacks.nvim`](https://github.com/folke/snacks.nvim)'s `image` module is installed and enabled, chat buffers attach to it automatically and LaTeX math (`$…$`, `$$…$$`) renders inline as images. Absent or disabled, it is a no-op. See snacks' `image` docs for its own requirements (graphics-capable terminal, ImageMagick, a LaTeX toolchain).

## Setup

The plugin works without a setup call. To change options, call `setup()` before the first session:

```lua
require("agentic").setup({
    -- ... any overrides
})
```

All options with defaults: [`lua/agentic/config_default.lua`](lua/agentic/config_default.lua).

## pi package (optional)

`pi/` is also a pi package: extensions that work in any pi process,
with or without Neovim. Each one's header comment in `pi/extensions/<name>/index.ts` (`pi/ledger.ts` for `ledger`) says what it does.
The plugin loads `ledger` in every pi process it starts.

| Extension | Adds | Settings |
|---|---|---|
| `cache-miss` | A warning when a response misses the prompt cache | |
| `claude-skills` | The project skills in `.claude/skills/` of the working directory and its parents up to the git root, as pi does for `.agents/skills/` | |
| `commit` | The `commit` tool: `git commit` of the session's own changes of each file, one commit per repository, with `Plan-Change` trailers | |
| `extra-usage` | A stop on requests that Anthropic would bill to Extra Usage | |
| `guards` | ast-grep rule findings on edited and written files | `guards.astGrepConfigs` |
| `inject` | The `@path` and !`cmd` inclusions of a markdown file, on a read of it, and a block on edits that add a `@path` that includes nothing or too much | `injection.trustedDirs`, `injection.fileLimit`, `injection.totalLimit` |
| `ledger` | A `file-access` session entry per applied `edit` and `write` call and per file a `bash` call changed, with snapshot commits on `refs/agentic/*`: the lines a session wrote, for `commit` and the permission grants. A `file-access-unknown` entry per `bash` call whose changes are not all known | |
| `lsp` | The `lsp` tool, over the servers of `$XDG_CONFIG_HOME/lsp/servers.json`, one server per project root found from its `rootMarkers` | |
| `sidecars` | The text of a file's editing sidecars, in a block on its first edit or write | `injection.*` |
| `triggers` | Pointers to the docs and skills whose frontmatter triggers match, a listing of the files of each docs topic whose `triggers.yaml` matches, and a block on edits until a required one is read. Docs are in `~/.agents/docs` and in `.agents/docs` of the working directory and its parents up to the git root | `injection.*` |
| `usage-info` | The `usage_info` tool: the available models, this session's context use, and the last-seen Anthropic plan windows and LiteLLM key limits | |
| `web` | The `web_fetch` and `web_search` tools | `web.contactEmail`, `web.zoteroDir`, `web.convertTimeout`, `web.loginSites`, `web.loginBrowsers` |

To install:

1. Run `make pi-extensions`. It installs the npm dependencies, the Python dependencies of `web`, and Playwright's headless Chromium.
2. Add the path of `pi/` to `packages` in pi's `settings.json`. A relative path is relative to the settings file.
3. Install the system tools: `uv`, poppler (`pdftotext`, `pdfinfo`) for `web`, and `ast-grep` for `guards`. Optional: a logged-in `gh`, whose token `web_fetch` sends to GitHub's API (private repositories, a higher rate limit).

`web_search` needs [pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge) among pi's packages, from any source (`pi install npm:pi-claude-bridge`). Without it, `web_search` is not registered.

`guards.astGrepConfigs` lists `sgconfig.yml` paths, absolute or `~/`. With no paths, `guards` does nothing. In a rule's `metadata`, two keys limit the files the rule applies to:
- `when: { shebang: <regex>, files: [<glob>] }`: the rule applies when line 1 is a shebang that the regex matches, or when the file name matches a glob.
- `skipPaths: [<glob>]`: the rule does not apply to files whose canonical path (symlinks resolved) matches a glob.

## Documentation

Full reference: `:help agentic.txt`

## Licence

[MIT](LICENSE.txt)

## Credit

Originally a fork of [carlos-algms/agentic.nvim](https://github.com/carlos-algms/agentic.nvim).

