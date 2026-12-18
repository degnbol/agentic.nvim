# agentic pi package

This directory is a pi package: extensions that work in any pi process,
with or without Neovim. Each one's header comment in `extensions/<name>/index.ts` (`ledger.ts` for `ledger`) says what it does.
agentic.nvim loads `ledger` in every pi process it starts.

The permission decision (`dist/permissions.js`) is not in the manifest:
agentic.nvim starts pi with it. For the same decision in pi's own TUI, load
it as an extension (`pi --extension <path>/dist/permissions.js`). See
`:help agentic-permissions-auto`.

| Extension | Adds | Settings |
|---|---|---|
| `agents` | The `list_agents` and `send_message` tools: a directory of the live pi agents of this user, and notes between them | |
| `cache-miss` | A warning when a response misses the prompt cache | |
| `claude-skills` | The project skills in `.claude/skills/` of the working directory and its parents up to the git root, as pi does for `.agents/skills/` | |
| `commit` | The `commit` tool: `git commit` of the session's own changes of each file, one commit per repository, with `Plan-Change` trailers | |
| `extra-usage` | A stop on requests that Anthropic would bill to Extra Usage | |
| `guards` | ast-grep rule findings on edited and written files | `guards.astGrepConfigs` |
| `inject` | The `@path` and !`cmd` inclusions of a markdown file, on a read of it, and a block on edits that add a `@path` that includes nothing or too much | `injection.trustedDirs`, `injection.fileLimit`, `injection.totalLimit` |
| `ledger` | A `file-access` session entry per applied `edit` and `write` call and per file a `bash` call changed, with snapshot commits on `refs/agentic/*`: the lines a session wrote, for `commit` and the permission grants. A `file-access-unknown` entry per `bash` call whose changes are not all known | |
| `lsp` | The `lsp` tool, over the servers of `$XDG_CONFIG_HOME/lsp/servers.json`, one server per project root found from its `rootMarkers` | |
| `triggers` | For each doc, skill and guidance file that an event matches: a pointer, its text, or a block of the call until it is read, as its frontmatter sets per event. A docs topic whose `triggers.yaml` matches gets a listing of its files. Docs are in `~/.agents/docs` and in `.agents/docs` of the working directory and its parents up to the git root. Guidance files (`.agents.md`, `.<name>.agents.md`) are beside their targets | `injection.*` |
| `usage-info` | The `usage_info` tool: the available models, this session's context use, and the last-seen Anthropic plan windows and LiteLLM key limits | |
| `web` | The `web_fetch` and `web_search` tools | `web.contactEmail`, `web.zoteroDir`, `web.convertTimeout`, `web.loginSites`, `web.loginBrowsers` |

To install:

1. Run `make pi-extensions`. It installs the npm dependencies, the Python dependencies of `web`, and Playwright's headless Chromium.
2. Add the path of this directory to `packages` in pi's `settings.json`. A relative path is relative to the settings file.
3. Install the system tools: `uv`, poppler (`pdftotext`, `pdfinfo`) for `web`, and `ast-grep` for `guards`. Optional: a logged-in `gh`, whose token `web_fetch` sends to GitHub's API (private repositories, a higher rate limit).

`web_search` needs [pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge) among pi's packages, from any source (`pi install npm:pi-claude-bridge`). Without it, `web_search` is not registered.

`guards.astGrepConfigs` lists `sgconfig.yml` paths, absolute or `~/`. With no paths, `guards` does nothing. In a rule's `metadata`, two keys limit the files the rule applies to:
- `when: { shebang: <regex>, files: [<glob>] }`: the rule applies when line 1 is a shebang that the regex matches, or when the file name matches a glob.
- `skipPaths: [<glob>]`: the rule does not apply to files whose canonical path (symlinks resolved) matches a glob.

