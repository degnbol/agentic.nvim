# Plan: Permission decision as a pi extension
Status: reviewed
Priority: P2
Depends:

## Relevant files
- Lua today (reference for behaviour, not a source to translate):
  `lua/agentic/ui/permission_manager.lua`, `lua/agentic/utils/{permission_rules,permission_structured,shell_parse,zsh_parse,zsh_parse_oracle,zsh_arithmetic,zsh_special_params,option_parse,executed_code,make_recipe,just_recipe,config_keys,grant_safety,git_files}.lua`,
  `lua/agentic/permissions.json`, `lua/agentic/grant_command.lua`,
  `lua/agentic/background_session.lua`, `lua/agentic/pi/pi_permission.lua`,
  `lua/agentic/pi/pi_client.lua` (`_on_ui_request`, the `--extension`
  argument), and their `*.test.lua`
- UI readers of the Lua parse code: `ui/tool_call_layout.lua`
  (`is_read_only` into `command_fold_state`), `utils/grep_highlights.lua`
  (`extract_commands` in `grep_invocations_in`), `session_manager.lua`
  (`file_effects` in `_record_shell_ops`), `ui/side_records.lua`
  (`leading_path` in `hook_label`), `ui/permission_highlight.lua`,
  `ui/file_activity.lua` (`GitFiles`), `acp/canonical_tool_call.lua`
  (`REJECTION_LINES`), `ui/message_writer.lua` (`footer_note`)
- `pi/agentic.ts`; skill `permissions` and `references/parsing.md`;
  `doc/agentic.txt` § permissions
- `~/dotfiles/agents/docs/pi/extensions.md`; pi 1.6.1 docs `extensions.md`
  (§ tool_call, § Handler Composition, § ctx.cwd, § ctx.hasUI,
  § pi.appendEntry, § pi.registerCommand, § pi.registerFlag), `json.md`
  (`entry_appended`), `rpc-extension-ui.md`, `settings.md` (`shellPath`,
  `shellCommandPrefix`)
- `~/dotfiles/config/pi/patches/pi-claude-bridge.patch`,
  `~/dotfiles/agents/docs/pi/claude-bridge.md` (the safeguard event)
- tree-sitter-zsh, `https://github.com/georgeharker/tree-sitter-zsh`;
  `web-tree-sitter` README (`progressCallback`)
- Spike results: `/tmp/tszsh/` (WASM build, parity, hang timeout)

## Background
`REFACTOR-pi-only.md` step 10 puts every harness decision in TypeScript pi
extensions and leaves Neovim a UI that holds none. The permission decision is
the largest harness decision still in Lua: about 14,000 lines across 20
modules, and 10,300 lines of tests. It grew by increments: three tree walks
(approve, tally, reject) that must agree, settings.json globs beside the
structured rules, a Claude Code hook path, caps and fallbacks, and Lua
plans that patch it further (listed under Changes § Notes). The port is a
rewrite from the required behaviour, not a translation.

Facts that shape the design:
- **Parser.** tree-sitter-zsh builds to WASM (`tree-sitter build --wasm`,
  no emscripten). `web-tree-sitter` in Node gave the same trees as
  Neovim's parser on 51 of 51 test commands, including `hasError` and
  MISSING nodes. The grammar's known hang (`c=${x//[^)]}`) stops with
  `parse(src, null, { progressCallback })` and returns `null`, which
  replaces the subprocess oracle (`zsh_parse_oracle`) for the decision.
  Neovim's own zsh highlighting keeps `zsh_parse_guard`. The native Node
  binding gives the same trees but needs a C compiler on each install;
  parse speed is not a concern for one command.
- **cwd.** pi gives `ctx.cwd`. The Lua decision on pi has no start
  directory (only the Claude Code hook recorded one), so every reader of
  code on disk (scripts, makefiles, justfiles) declines today.
- **Channel.** `pi.appendEntry(customType, data)` is stored in the session
  file and streamed over RPC as `entry_appended`. RPC output is one FIFO,
  so an entry appended before a `select` reaches the client first.
- **Load failure.** pi logs an extension that fails to load and runs on
  without it; only an error inside a `tool_call` handler blocks the call.
- **Input mutation.** A later `tool_call` handler can change `event.input`
  after an earlier one approved it, with no re-validation
  (`extensions.md` § tool_call). `--extension` paths load before the
  settings' extensions, so the permission handler runs first.
- **Shell.** pi runs commands with `shellPath` (platform default `bash`);
  the user's settings set `/bin/zsh`. `shellCommandPrefix` is prepended to
  every command.
- **Claude Code auto mode verdict.** The patched pi-claude-bridge emits
  `pi.events.emit("claude-bridge:safeguard", { toolCallId, outcome,
  citedRule? })` 1–7 ms before `tool_call`, for Claude models from
  Haiku 5.5 up; other models send none. The cited rule was `null` in
  every capture. The classifier reads Claude Code's user settings, not the
  plugin's rules, so the verdict applies only where the rules give no
  decision. Claude Code itself rejects a flagged call and continues, and
  asks after 3 consecutive or 20 total flags. `d4a693e` applies
  `not_flagged` in Lua; this plan moves it and adds the flagged path.
- Claude's settings.json is not read (user decision); a user rule is a
  structured rule in the extension's config.
- Order with `REFACTOR-pi-only.md`: this plan edits Neovim files that its
  steps 3 and 8 change (`acp/canonical_tool_call.lua`, the load replay);
  steps 7–9 below land after those.

## Changes

### Required behaviour
Each item is a property of the system and a test group; the Lua code and
skill show today's form.
1. **Order.** Concrete deny → session cache (a cached reject wins) →
   approved tool kinds → shell rules → grants → the auto mode fallback →
   prompt. The first decision wins. An `ask` cause keeps a call undecided
   whatever the fallback says. A call no check judges gets a `kind`
   cause.
2. **Fail closed everywhere.** A parse error, a refused construct, a
   timeout, an unknown tool or kind, or any exception gives undecided at
   worst, never allow. An exception during the deny check rejects or
   prompts, never reaches the fallback. Nothing that can fail runs at
   extension load: the parser and the rules load inside the handler, and
   a load failure is a refusal.
3. **Shell model.** The guarantees in skill § Guarantees the walker
   enforces and `references/parsing.md` (fail-closed parse, delivered word,
   reject-by-default walk, unsafe functions, redirects, executed code,
   dynamic tokens, known variables, for-loop unrolling, arithmetic,
   transparent prefixes, `find -exec`/`fd -x`, substitutions,
   `uv run` unwrapping in the reported leaves). Plus:
   - With `shellPath` other than zsh, or a `shellCommandPrefix`, every
     shell call is undecided.
   - A word glued to a leading `>`, `>>`, `<`, `&>` and a glob or brace
     is a redirect and is unmodelled.
   - A redirect is `safe`, a `write` with a literal path, or unmodelled;
     `>& /dev/null` is safe, `<& word` and `>!` are unmodelled.
   - A double-quoted word whose only expansions are `$x`/`${x}` and whose
     text before the first expansion is non-empty and does not start with
     `-` is one word that is never an option.
   - cwd tracking: `command cd` does not move the shell; `time cd` and an
     anonymous function do; `env -C`/`sudo -D` set the inner's cwd; a cd
     in a child shell, loop body or function body makes later cwds
     unknown.
   - Only system bin dirs are stripped from a command name.
   - Caps that stay: the parse timeout, the for-loop unroll budget and
     the nesting depth of read code; exceeding one is undecided.
4. **Rules.** Classify by un-redirected effect (skill). The schema is
   written out in `rules/schema.ts` with its doc before the matcher:
   per command `read_only`, `safe_write`, `ask`, `deny` gate lists; gate
   fields `options`, `positionals`, `leading_options`, `unless`,
   `option_values`, plus a positional at any index, a first-word anchor
   (tar's dashless bundle) and a flag only after a given positional;
   entry fields `arity`, `writes`, `runs`. Readings: allow holds in every
   parse, ask in some parse, deny rejects only when it matches in every
   parse and prompts when it matches in some. Gate matching is exact at
   any word count. A deny inside read code prompts. A user allow skips
   the `runs` withhold and the `rm`/`writes` effects. The bundled rules
   carry the fixes in `FIX-mlr-code-options` and `BUG-tar-bundle-ask`, and
   the `safe_write` + `*` `read_only` leaf counts as `read_only`.
5. **Effects** are a set of `{kind, path}` (moves add the destination):
   no duplicates from re-walks or unrolls. Every refusal carries a range
   inside the command text, in UTF-8 bytes; modelling words (xargs' stdin
   word) never widen a range.
6. **Grants.** The `/grant` safety properties in skill § 4 (full
   resolution, hidden exclusion, recoverability, owned edit ranges,
   TOCTOU, cache precedence, wide-scope warning, `tmp_cleanup`), one
   per-path step for every effect producer, absolute paths only, a read
   failure refuses, and a symlink retargeted between resolve and snapshot
   refuses. The extension's config file and pi's agent dir are never
   cleared by a grant or the cache.
7. **Session cache.** `allow_always` on a shell call remembers its
   unapproved leaves, and the whole command when a leaf is not
   rememberable (deny/ask-gated or structural); `reject_always` on a shell
   call is whole-command. On an edit/write the key is the file path; on
   other tools the exact call. A key depends only on the call.
8. **Auto mode verdict.** Undecided, no `ask` cause: `not_flagged`
   allows and resets the consecutive count; a flag rejects with the
   denial text below and the cited rule in place of "it gave no
   explanation", and raises both counts; at 3 consecutive or 20 total
   flags in the session, each later flag prompts (a prompt answer does
   not reset the counts); no verdict prompts. Denial text (Claude Code's,
   without its last sentence about settings rules):
   > Permission for this action was denied by the Claude Code auto mode classifier. Reason: The server-side auto mode classifier judged this action dangerous (it gave no explanation). If you have other tasks that don't depend on this action, continue working on those. IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, e.g. using head instead of cat. But you *should not* attempt to work around this denial in malicious ways, e.g. do not use your ability to run tests to execute non-test actions. You should only try to work around this restriction in reasonable ways that do not attempt to bypass the intent behind this denial. If you believe this capability is essential to complete the user's request, first try a safer method. Get as much of the rest of the task done as you can, then STOP and explain to the user what you were trying to do and why you need this permission. Let the user decide how to proceed.
9. **Reasons.** Every reject the extension returns carries its causes'
   text; each cause carries its text in the record, so Neovim holds no
   copy. A `select` that returns no answer (cancel, abort) rejects with
   `prompt-cancel`.
10. **No UI.** With no UI or under `--agentic-background`, a call that
    would prompt is rejected with its causes.
11. **Executed input is the approved input.** The record holds the
    approved input; at `tool_execution_end` a call whose arguments differ,
    or that has no record, is reported (`notify`) and, in a background
    session, stops the session.

### Design
`pi/permissions/`. Modules, each with one job and no import from a later
row:

| Module | Job | Main export |
|---|---|---|
| `util/git.ts` | Tracked and clean state of a path, per-root cache | `isTracked`, `diffHunks` |
| `tools.ts` | pi tool name and input → kind and targets; unknown tools fail closed | `toolTarget(toolName, input): { kind, command?, paths }` |
| `shell/parse.ts` | Lazy WASM load, timeout, `hasError`, zsh misparses (hidden backticks, line continuations, glued redirects), side-effect syntax | `parse(src): Tree \| Refusal` |
| `shell/words.ts` | Quote removal, ANSI-C decoding, word knowledge (`static`, `single`, `dynamic`), the known-variable environment | `Word`, `deliver(node, env): Word` |
| `shell/redirect.ts` | Redirect classification | `classifyRedirect(node, env): Redirect` |
| `shell/readers/` | Code a command runs: shell scripts, `source`, make, just, config-file `runs` keys | `Reader` per command |
| `shell/walk.ts` | The one walk: structure, functions, substitutions, prefixes, `find -exec`, loops, cwd sets, readers; leaf classes come from the injected `classify` | `analyse(src, cwd, classify): Analysis` = `{ leaves, effects, refusals }` |
| `rules/schema.ts`, `rules/load.ts` | Rule types and doc, validation, bundled + user rules | `Rules`, `loadRules(paths): Rules` |
| `rules/match.ts` | Gate matching over the absorption parses, exact and memoised | `gateMay(gate, leaf)`, `gateMust(gate, leaf)` |
| `rules/classify.ts` | A leaf's class, write values and origin (read code, user rule) | `classify(leaf, rules): LeafClass` |
| `grants/` | Scopes, path resolution, recoverability, owned edit ranges | `grantCheck(effect, scopes, editRanges): Cause \| null` |
| `automode.ts` | The verdict and denial text, pure | `autoModeVerdict(safeguard, counts): Verdict` |
| `decide.ts` | The order in Required behaviour 1 over the above | `decide(target, state, ctx): Verdict` |
| `state.ts` | Per-session state: cache, remembered leaves, grants, edit ranges, flag counts | `SessionState` |
| `index.ts` | Extension entry: `tool_call`, `tool_execution_end` (edit ranges promoted or dropped, Required behaviour 11), the safeguard event, the flag counts, records, `/grant` | default export |

- `Verdict = { allow: boolean | undefined, causes: Cause[] }`,
  `Cause = { code, text, subject?, detail?, range? }`; codes as today minus
  `glob-allow`/`glob-deny`, plus `auto-mode-reject`.
- `Analysis` is the single source for the decision and the report: the
  undecided ranges, the effects and the leaves all come from it.
- Configuration: `<pi agent dir>/agentic/permissions.json` with `rules`
  (the schema) and `options` (`tier`, `approvedKinds`, `defaultGrant`,
  `tmpCleanup`, `autoMode`). No project file: a cloned repo cannot add
  rules. The bundled rules move to `pi/permissions/rules.json`.
- Flag `--agentic-background` (`pi.registerFlag`, boolean): tier
  `read_only`, kinds `read`/`search`, tmp-root grants, reject where the
  main session prompts.
- Build: `pi/dist/` holds one bundled file (esbuild) plus
  `web-tree-sitter.wasm` and `zsh.wasm`, committed, so the plugin needs no
  `npm install` or tree-sitter CLI at runtime. `make pi-build` builds it
  from the pinned grammar revision; `make validate` fails when `pi/dist/`
  is stale. Pin tree-sitter-zsh `77eee01` (v0.64.3) or later: from that
  revision `>!`, `>>|`, `&>|`, `<>` etc. are operator tokens, which the
  Lua reference relies on.
- A named-fd redirect (`{fd}>f`) is a `file_redirect` with no operator
  child; the operator is inside the `file_descriptor` text. In the Lua
  reference it raises a Lua error in `redirect_operands`;
  `shell/redirect.ts` treats it as unmodelled.

### Interface to Neovim
Records from any agent (`pi/agents.ts`) go to the root agent's session,
the one Neovim reads, through `appendToRoot` (`pi/agents/registry.ts`),
and carry the calling agent's `agentId`.

1. **Request record:** before a prompt,
   `appendToRoot(agentId, "agentic-permission-request", { agentId,
   toolCallId, causes, citedRule? })`.
2. **Prompt:** `ctx.ui.select` with a readable title (tool and target) and
   the labels "Allow once", "Allow always", "Reject once", "Reject
   always", so the pi TUI shows the same prompt. Prompts from all agents
   take one process-wide lock, so one is open at a time and Neovim pairs
   it with the request record just before it (one FIFO). Neovim shows its
   float and unapproved-range highlight, and answers with a label.
3. **Decision record:** one per call, with the final outcome, prompt
   answers and cancels included: `appendToRoot(agentId, "agentic-permission",
   { agentId, toolCallId, allow, causes, input, readOnly, leaves, effects })`;
   `leaves` are `{ name, argv, argvDynamic }`. Neovim reads it for the
   footer, the rejection line, the fold state, search highlighting and
   file activity, and keeps it in its chat JSON.
4. **`/grant`:** `pi.registerCommand("grant")`. With an argument it adds a
   scope; `off` clears; with none it shows `ctx.ui.select` over the
   scopes to toggle. Neovim's `/grant` sends the command text.
5. **Loaded check:** at session start Neovim checks that `grant` is in
   `get_commands`; if not, it reports the error and stops the session.

### Steps
1. Corpus, before any Lua changes: a script extracts each `(command or
   call, expected outcome)` pair from the Lua tests into
   `pi/permissions/test/corpus.json`.
2. The existing `pi/package.json` gains dep `web-tree-sitter` and dev
   `esbuild` and Biome; `make pi-build`; `make validate` gains `ts-lint`
   besides its `ts-check` and `ts-test`.
3. `util/git.ts`, `tools.ts`, `shell/parse.ts`, `shell/words.ts`,
   `shell/redirect.ts`, with tests.
4. `rules/` and `rules.json`, with tests.
5. `shell/readers/`, `shell/walk.ts`, with tests.
6. `grants/`, `automode.ts`, `state.ts`, `decide.ts`, with tests; the
   corpus runs against `decide`, and each disagreement is resolved as a
   Required behaviour change or a bug.
7. One change: `index.ts`; `pi_client.lua` loads `pi/dist/` in place of
   `pi/agentic.ts`, which is deleted; `PiPermission` reads the request
   record and answers with labels; `PermissionManager` keeps the queue,
   the float and the keys and loses `decide`, the caches, grants, edit
   records and `apply_safeguard`; footer, rejection line, fold, search
   highlighting, file activity and `permission_highlight.lua` read the
   records; the loaded check.
8. `/grant` forwards to pi; `grant_command.lua` goes.
9. `background_session.lua` starts pi with `--agentic-background`, stops
   deciding, and its tripwire becomes Required behaviour 11.
10. The user's `Bash(...)` `deny`/`ask` rules in `~/.claude/settings.json`
    that are still wanted become rules in the user config. Then delete
    the Lua modules and tests in Relevant files that only the decision
    uses, the decision options in `config_default.lua` (`highlight_unapproved` stays),
    `CAUSE_TEXT`/`REJECTION_LINES`, and the `GitFiles` parts that
    `file_activity` does not use. `side_records.lua`'s `leading_path` goes
    if its hook readers are gone, else it reads the record.
11. Docs: `doc/agentic.txt` § permissions (config file, `/grant`, auto
    mode); the `permissions` skill rewritten for the extension (two-step
    system section removed); `CLAUDE.md` § Client-side auto-approval.

### Notes
- Absorbed and deleted when this lands: `BUG-glob-redirect-as-argument`,
  `BUG-matcher-depth-overflow`, `BUG-duplicate-unordered-effect`,
  `BUG-reject-pass-value-words`, `BUG-tar-bundle-ask`,
  `BUG-tripwire-display-path`, `FEAT-any-positionals-gate`,
  `FEAT-single-word-dynamic`, `FIX-deny-gate-flag-cap`,
  `FIX-mlr-code-options`, `FIX-xargs-highlight-range`,
  `FIX-record-cwd-scope`, `IDEA-permission-arity`,
  `REFACTOR-leaf-classification`, `REFACTOR-redirect-effect`,
  `REFACTOR-redirect-expansions`, `REFACTOR-grant-target`,
  `REFACTOR-substitution-word`, `REFACTOR-one-shell-walk`,
  `FEAT-claude-auto-mode`. `FEAT-any-positionals-gate` and
  `FIX-mlr-code-options` are untracked: ask before deleting them.
- Retargeted to the extension (features added after the port):
  `FEAT-sed-in-place-grant`, `FEAT-permission-resolve-known-vars`,
  `FEAT-stale-read-warning` (uses the `tool_execution_end` handler),
  `FEAT-auto-mode-classifier`.
- Permission items removed from these notes when this lands:
  `AUDIT-edge-cases` (§ 5), `FIX-silent-errors` (Q1),
  `FIX-comment-code-conflicts` (item 2), `REFACTOR-acp-kind-normalisation`,
  `FEAT-record-bare-name`, `FEAT-permission-always-allow-wording` (the
  cache scope; the labels stay).
- Limits carried over from Lua (step 5), not fixed:
  - `just`: dependencies after `&&` run again per recipe, so a chain of
    diamond dependencies gives commands of exponential count; the reader
    has no cap.
  - A `bash`/`sh` script, `-c` body or recipe is parsed as zsh.

## Expected outcome
- Every permission decision runs in the extension, also in the pi TUI and
  with no UI; Neovim shows prompts and records only.
- Bash calls get the session cwd, so scripts, makefiles and justfiles are
  read where the Lua decision declines.
- A flagged call is rejected with the denial text; after the limits, the
  user is asked. The agent reads why every reject happened.
- One walk and one rule matcher; no settings.json layer, no hook path, no
  parser oracle.

## Non-goals
- A classifier for other models (`FEAT-auto-mode-classifier.md`).
- Neovim's own zsh highlighting (it keeps its parser).
- Multiple agents: the choice of package is separate; this design holds
  if every agent loads the extension.
- Session state beyond one pi session: grants, the cache, edit ranges and
  the flag counts reset on `session_start` (a stop, a renewal, a restart,
  a session switch); the default grants apply again.

## Open questions
