# Refactor: no dependency on the author's dotfiles
Status: draft
Priority: P2
Depends:

## Relevant files
- `pi/extensions/lsp/index.ts` (`servers.json` path, line 228), `pi/extensions/lsp/servers.ts` (`ServerConfig`)
- `pi/README.md` (`lsp` row)
- `pi/triggers/core.ts:5`, `pi/triggers/match.ts:4`, `pi/extensions/triggers/index.ts:11`
- Outside the repo: `~/dotfiles/config/lsp/nvim_servers.lua`, `~/dotfiles/config/lsp/servers.json.sh`, `~/dotfiles/agents/skills/learn/references/editing-sidecars.md`

## Background
Two parts of the pi package depend on files that only the author's dotfiles
provide.

1. **Runtime: `lsp` reads `$XDG_CONFIG_HOME/lsp/servers.json`.** The package
   has no way to make that file. The dotfiles generate it with
   `nvim_servers.lua`, which exports the servers that a Neovim config enables.
   On a machine where the generator has not run, the extension fails with
   `ENOENT` at session start. The README names the path, but not its producer.
2. **Docs: the frontmatter form of trigger docs and guidance files.** Three
   comments point at `editing-sidecars.md` in the dotfiles. A reader without
   the dotfiles cannot follow them.

## Suggestions
1. **Move the exporter into this repo.** `nvim_servers.lua` reads only
   Neovim's own LSP config (`vim.lsp.config`, `root_markers`, `cmd`), so it is
   not specific to the dotfiles. Candidates: `scripts/servers-json.lua`, or a
   module under `lua/agentic/` with a `make lsp-servers` target that writes
   `$XDG_CONFIG_HOME/lsp/servers.json`. The exclusions (`ruff clice .ipynb`)
   stay with the caller: `servers.json.sh` in the dotfiles calls the moved
   script with them, as Claude Code's `.lsp.json` export needs the same file.
2. **A missing `servers.json` disables `lsp`, with one notice.** The notice
   names the file and the command that makes it. Other extensions and the
   session start as usual.
3. **Document `servers.json` in `pi/README.md`:** the `ServerConfig` keys and
   the command from 1.
4. **Move the frontmatter reference into this repo**, e.g.
   `pi/triggers/README.md`, and point the three comments at it. The dotfiles
   reference then points here: dependents point at sources.
5. **Block a commit that adds a dependency outside the repo.** A check, run
   by a pre-commit hook and by `make check`, rejects added lines that name a
   path in a specific user's home: `~/dotfiles`, `/home/<user>`,
   `/Users/<user>`, and a file below `$XDG_CONFIG_HOME` or `~/.config` that
   this repo does not make. An allowlist holds the paths the repo documents as
   user config (`$XDG_CONFIG_HOME/lsp/servers.json` once 1-3 are done), and
   test data. The repo has no commit hook now; a `core.hooksPath` directory in
   the repo, set by a `make` target, keeps the hook tracked.

## Open questions
1. Exporter as a standalone `nvim -l` script, or a Lua module with a user
   command, so that it runs in the user's live Neovim config?
2. How the check of 5 finds a reference: a pattern over added lines, which
   also matches prose in `notes/`, or a parse of comments and string literals
   in Lua and TypeScript only?
