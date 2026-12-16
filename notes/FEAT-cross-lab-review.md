# Plan: the main agent asks LiteLLM models for a review
Status: spec
Priority: P2
Depends: AUDIT-reviewer-models.md (phase 1)

## Relevant files
- `lua/agentic/skeptic/prompts.lua` (`section`, `join`, `numbered`)
- `lua/agentic/cross_check/` (`assign`, `answers`, `refuted`, `verdicts.lua`)
- `lua/agentic/background_session.lua` (`new`, `prompt_all`, `destroy`)
- `lua/agentic/acp/acp_client.lua` (`create_session`, `load_session`,
  `fork_session`)
- `lua/agentic/acp/adapters/claude_agent_acp_adapter.lua` (`HOOKS_DIR`,
  `create_session`, `fork_session`), `cursor_acp_adapter.lua`
  (`create_session`), `claude_v2_codec.lua` (`encode_request`)
- `lua/agentic/pi/pi_transport.lua` (`AGENTIC_SOCK`)
- `lua/agentic/session_manager.lua` (the session/new, load and fork paths)
- `lua/agentic/session_registry.lua` (`by_id`)
- `lua/agentic/utils/json.lua`
- `lua/agentic/utils/buffer_names.lua` (`Kind`)
- `lua/agentic/config_default.lua` (`skeptic`, `SkepticModel`)
- `hooks/permission_hook.sh`, `hooks/subagent_hook.lua` (RPC and `nvim -l`
  patterns)
- `doc/agentic.txt` § agentic-skeptic
- `notes/TRACK-token-usage.md` part 6
- MCP tool timeouts: claude binary (`MCP_TOOL_TIMEOUT`, default `1e8` ms),
  opencode binary (`mcp.timeout.execution`, default `43200000` ms)
- Skills: `provider-system`, `session-lifecycle`, `subagents`,
  `permissions`, `lua-class`; rule `help.md`

## Background
Review subagents use about 10% of the Claude limits
(`AUDIT-reviewer-models.md`). LiteLLM models through opencode use none and
cost a fraction. Phase 1 of the audit shows whether they find real defects
at all; the reviewers only advise, and the caller judges each finding.

The pipeline is the skeptic's (`TRACK-token-usage.md` part 6). Reviewers on
models from different labs review in parallel. Then each attacks the
other's findings once, in its own session, with no exchange back: debate
between reviewers does worse than independent votes. The main agent gets
one report with both sides.

The pipeline differs from the skeptic's only in the bar for what reaches
the main agent. The skeptic voices only factual claims refuted with
evidence. A review also voices opinions:
- A finding is a `defect` (falsifiable, with evidence) or a `suggestion`
  (an opinion).
- `CrossCheck.refuted` drops a defect without a trace: hard evidence
  settles it. Any other attack answer (`unsure`, or `refuted` without
  evidence) is a counterpoint under the finding, labelled with its verdict
  word and attacker. A suggestion is never dropped; a refutation of it is
  a counterpoint. The skeptic voices no doubt, so it shows no
  counterpoints.

The objections differ in source only: the skeptic's are refutations of
extracted claims, a reviewer's are its own findings. `CrossCheck` handles
both alike.

Outside the pipeline, a review is requested, not run after each turn: the
main agent asks at any review step (plan, code, prose), and each request
starts fresh sessions and destroys them after the report. The skeptic
keeps its sessions across turns.

### Three review options
The main agent picks one per review:
1. One Opus reviewer: the existing subagent (`code-reviewer`,
   `plan-reviewer`) with an `effort` level. No change here.
2. Two LiteLLM reviewers: the `review` tool with `count = 2`.
3. One Opus and one LiteLLM reviewer: the Opus subagent, and in parallel
   the `review` tool with `count = 1`.

`BackgroundSession` runs only opencode (its tripwire depends on opencode's
permission behaviour), so an Opus reviewer cannot be part of the
pipeline. In option 3 the two reviewers do not attack each other's
findings; the main agent judges both, as it does in option 1.

The main agent is also Opus, so an Opus reviewer shares its blind spots.
In option 3 the LiteLLM reviewer is from a different lab.

### Trigger: an MCP tool
The main agent can only start work through a tool. ACP agents must support
stdio MCP servers in `session/new`, `session/load` and `session/fork`
(https://agentclientprotocol.com/). The plugin sends `mcpServers = {}` today.

Only Claude sessions get the server. claude-agent-acp starts one server
process per session, so its `AGENTIC_SESSION` names the right chat.
opencode registers servers per cwd by name (`experimental.mcp.add`, "add
… or replace an existing one"), so a second chat in the cwd replaces the
first chat's server. The review saves Claude usage, which an opencode
session does not use.

The entry has the v1 form (no `type`; `env` an array of `{name, value}`).
claude's v1 path drops a typed stdio entry; its v2 requires
`type = "stdio"`, so the v2 codec adds it.

The server runs as `nvim --clean -l`, as `subagent_hook.lua` does: no new
dependency, with `vim.json` and `sockconnect` at hand, and without the
user's init.lua. It RPCs into the live nvim over `AGENTIC_SOCK`, as
`permission_hook.sh` does. Main ACP sessions are not closed, so after a
`/new` the old session's server (about 12 MB) lives until the provider
process ends. This is accepted.

### Channel: the tool result
The tool call waits for the report and returns it as its result, so the
report goes to the agent that called the tool, main agent or subagent.
A review takes at most two reviewer turns of `turn_timeout_ms` each;
claude's default MCP tool timeout is `1e8` ms (`MCP_TOOL_TIMEOUT`). The
caller's turn waits for the report; in option 3 the Opus subagent runs in
the background meanwhile.

The server must not block the live nvim. It starts the review with one
RPC and gives its own channel id; when the review ends, the live nvim
calls the server back on that channel. Polling instead would add up to a
second per report, and would never end for a review that a destroyed
session took with it. When the provider cancels the call
(`notifications/cancelled`, sent by claude's MCP client on interrupt),
the server cancels the review.

## Changes

### Shared parts taken out of the skeptic
- `lua/agentic/utils/prompt_markdown.lua` (new): `section`, `join`,
  `numbered`, moved from `skeptic/prompts.lua` unchanged. `claims.lua` and
  `skeptic/init.lua` require it.
- `lua/agentic/utils/json.lua`: `Json.last_fenced_array(text): table[]|nil`,
  the block extraction taken out of `Verdicts.parse`, which then uses it.
- `config_default.lua`: `agentic.UserConfig.SkepticModel` becomes
  `agentic.UserConfig.BackgroundModel`, used by `skeptic.skeptics` and
  `review.reviewers`.
- `lua/agentic/utils/rpc_socket.lua` (new): `RpcSocket.address(): string`,
  `vim.v.servername`, else `vim.fn.serverstart()`. `acp_transport.lua` and
  the MCP entry call it.
- `lua/agentic/utils/hooks_dir.lua` (new): `HooksDir.path(name): string`,
  the absolute path of `hooks/<name>`, and
  `HooksDir.nvim_command(name): string`, `nvim --clean -l <shellescaped
  path>` (with the adapter's comment on `--clean` and `nvim` from PATH).
  `claude_agent_acp_adapter.lua` uses them instead of its `HOOKS_DIR` and
  `SUBAGENT_HOOK` string.

### The MCP server
`hooks/mcp_server.lua` (new), run as `nvim --clean -l`. A stdio MCP server,
newline-delimited JSON-RPC:
- `initialize`: echoes `protocolVersion`, `capabilities = { tools = {} }`,
  `serverInfo = { name = "agentic" }`.
- `ping`: `{}`.
- `tools/list`: the tools table. One tool, `review`, inputs:
  - `task` (string, required): what to review and where, and the
    criteria, e.g. "the uncommitted diff" or "the plan notes/FEAT-x.md".
  - `count` (integer 1 or 2, default 2): the number of LiteLLM
    reviewers.
- `tools/call` of `review`: connects to `AGENTIC_SOCK` on first use, in a
  `pcall`. `rpcrequest` to
  `require("agentic.review").request_rpc(tonumber(AGENTIC_SESSION), task, count, <own channel id>)`.
  `nil, reason`, a failed connect or an RPC error is at once an `isError`
  result with the reason. Else the call waits under the review id.
- The live nvim's callback, `_G.agentic_review_done(id, outcome)`: answers
  the waiting call with `outcome.report` as the tool's text, or an
  `isError` result with `outcome.error`. An unknown id is ignored.
- `notifications/cancelled`: for a waiting call, `rpcrequest` to
  `cancel(session_id, id)` and no answer for that call; for an unknown or
  answered call, nothing.
- Bad JSON: error `-32700`. An unknown tool or a missing `task`: error
  `-32602`. Other requests: error `-32601`. Other notifications: no
  answer.

One loop runs the server. A `vim.uv` read callback only appends stdin
lines to a queue. Each pass waits in `vim.wait` for a queued line, stdin
EOF, or the callback, then handles the queued lines, each in a `pcall`.
When the channel to the live nvim closes (`nvim_get_chan_info` is empty),
each waiting call gets an `isError` result. At stdin EOF the server sends
a best-effort `cancel` for each waiting call and exits. Only framed
messages go to stdout (`io.stdout:write`, then `flush`); diagnostics go
to stderr.

`lua/agentic/acp/mcp_servers.lua` (new):
`McpServers.agentic(session_id): table`, the v1 stdio entry: name
`agentic`, command `nvim`, args `{ "--clean", "-l", HooksDir.path("mcp_server.lua") }`,
env `{ { name = "AGENTIC_SOCK", value = RpcSocket.address() }, { name = "AGENTIC_SESSION", value = tostring(session_id) } }`.
`session_id` is `SessionManager.id`: stable across `/new` and loads, and
known before `session/new`.

`acp_client.lua`: `create_session(cwd, mcp_servers, handlers, callback)` and
`fork_session(…, mcp_servers, …)` send `mcp_servers or {}`, as
`load_session` does. Changed with them:
- Overrides: `ClaudeAgentACPAdapter:create_session` and `:fork_session`,
  `CursorACPAdapter:create_session`.
- Callers: `session_manager.lua` session/new, load and fork paths pass
  `self:_mcp_servers()`, which returns `{ McpServers.agentic(self.id) }`
  for the `claude-agent-acp` provider, else `{}`;
  `background_session.lua` passes nil, so reviewers and skeptics cannot
  start a review.
- Stubs in `session_manager.test.lua`, `background_session.test.lua`,
  `acp_client.test.lua`, `claude_agent_acp_adapter.test.lua`.

`claude_v2_codec.lua` `encode_request`: for `session/new`, `session/load`
and `session/fork`, adds `type = "stdio"` to each `mcpServers` entry
without a `type`.

### The review
`lua/agentic/review/init.lua` (new):
- `agentic.review.Outcome`: `{ report: string, findings:
  agentic.review.Finding[], answers: table }` or `{ error: string }`.
- `M.request(session_id, task, count, on_done): integer|nil, string|nil`.
  Resolves the session in `SessionRegistry.by_id`, starts a `Review` with
  the first `count` (default 2) of `Config.review.reviewers`, and returns
  its id. `on_done(outcome)` runs once when the review ends. Returns
  `nil, reason` for an unknown session, an empty task, a `count` outside
  1 to `#Config.review.reviewers`, or no reviewer started.
- `M.request_rpc(session_id, task, count, channel)`: `request` with an
  `on_done` that sends `rpcnotify(channel, "nvim_exec_lua",
  "_G.agentic_review_done(...)", { id, outcome })` in a `pcall` (the
  server may be gone).
- `M.cancel(session_id, id)`: cancels the review. No-op for an unknown
  session or id.
- `M.setup()`: gives each new session `session.extensions.review = {
  running = {} }` (id to `Review`). On `destroy` and on a non-continued
  `session_changed`, cancels its running reviews. Registers
  `/review-cancel`, which cancels the session's running reviews: the
  fallback when a provider does not cancel the tool call.

`Review` class, one per request; several can run in one session:
- `Review:new(session, task, reviewers, on_done)`: one `BackgroundSession` per
  entry of `reviewers`, with kind `review`, label `review <model>`,
  the session's cwd and widget, `get_config_dir` as the skeptic's, the
  `review` config's `turn_timeout_ms` and `max_refusals`, the `refusal`
  prompt, and no `on_destroy`. Then `_review`.
- `_cancelled: boolean`. Every continuation returns at once when set.
- `_review`: `prompt_all` with the `review` prompt; each reply through
  `Findings.parse`. A failed reviewer, or a reply without a findings
  block, notifies and counts as false.
- `_attack`: one objection per finding: item a running number over all
  findings, checker the reviewer. Stances: `{}` for each reviewer whose
  reply parsed (an empty list included), else false. `CrossCheck.assign`;
  when that is empty, `_report` at once. Else `prompt_all` with each
  assigned reviewer's `attack` text, then `CrossCheck.answers`.
- `_finish(outcome)`: removes the review from `running`, destroys its
  sessions, and calls `on_done(outcome)`.
- `_report`: `_finish({ report = report_text(...), findings, answers })`.
  With no reviewer answering, `_finish({ error = <the reasons> })`.
- `cancel()`: sets `_cancelled`, then `_finish({ error = "cancelled" })`.

`lua/agentic/review/findings.lua` (new):
- `agentic.review.Finding` `{ kind: "defect"|"suggestion", location: string, summary: string, evidence: string }`.
- `Findings.parse(text): agentic.review.Finding[]|nil`: entries of
  `Json.last_fenced_array(text)` with a known kind and a summary. A defect
  with empty evidence becomes a suggestion. Nil without a block.

`lua/agentic/review/prompts.lua` (new), keys `review`, `attack`, `report`,
`refusal`, each overridable in `Config.review.prompts`:
- `review` (`%s`: the task). Read-only; tmp is writable. A defect is
  falsifiable and needs evidence (file and line, or a command and its
  output); a suggestion is an opinion. End with one fenced json array of
  `{kind, location, summary, evidence}`.
- `attack` (`%s`: the other reviewers' findings in `assigned[c]`, numbered
  from 1, each with kind, location, summary and evidence). Find what is
  wrong in each. Answer in the cross-check verdict block: `claim` holds the
  number; `refuted` with evidence; `unsure` with a one-line counterpoint;
  `supported` when it stands.
- `report` (`%s`: the findings): reviewers on other models reviewed the
  task; the caller judges each finding.
- `refusal` (`%s`: the reasons): the skeptic's text, ending "Go on with the
  review without them."

The report body, a local function `report_text(findings, answers, labels)`:
defects, then suggestions, each numbered with its reviewer's label,
location, summary and evidence; under each, its counterpoints, each with
its verdict word and attacker's label. Dropped defects are left out. With
one of two reviewers answering, the report says so.

### Registration and config
- `buffer_names.lua`: kind `review`.
- `config_default.lua`: `review = { reviewers = <the skeptic's pair>,
  turn_timeout_ms = 600000, max_refusals = 3, prompts = {} }`.

### Docs
`doc/agentic.txt`: section `agentic-review` after `agentic-skeptic`: what
the tool does, the report, the `review` table, `/review-cancel`, and that a
provider may ask permission for the tool.

### Tests
- `utils/json.test.lua`: `last_fenced_array`.
- `review/findings.test.lua`: kinds, skipped entries, a defect without
  evidence, no block.
- `review/init.test.lua`, with stub `BackgroundSession`s: each reviewer
  attacks only the others' findings; a reviewer with no findings attacks;
  `CrossCheck.refuted` drops a defect; `refuted` without evidence and
  `unsure` become labelled counterpoints; a refuted suggestion stays; one
  failed reviewer gives no attack; `count` 1 starts the first reviewer only
  and reports with no attack; a `count` out of range is refused; two
  requests in one session run apart; `on_done` runs once, with `findings`
  and `answers`; `cancel` gives `{ error = "cancelled" }` and no report,
  also with prompts pending; `destroy` and a non-continued
  `session_changed` cancel the running reviews; `cancel` of an unknown id
  is a no-op; the sessions are destroyed after the report.
- `acp/mcp_servers.test.lua`: the entry's shape. `_mcp_servers` gives the
  entry for claude only.
- `claude_v2_codec.test.lua`: `type = "stdio"` added on new, load and fork.
- `hooks/mcp_server.test.lua`: the test starts the server with `jobstart`,
  `AGENTIC_SOCK` set to the test nvim's `vim.v.servername`, and stubs in
  `package.loaded["agentic.review"]`. Cases: `initialize`; `ping`,
  answered while a call waits; `tools/list`; `tools/call` with a refused
  request, a report, and a failed review; two calls answered in reverse
  order; `notifications/cancelled` calls `cancel` and sends no answer for
  that call; `cancelled` for an unknown id; a callback for an unknown id;
  a bad `AGENTIC_SOCK`; the test nvim's channel closed while a call waits;
  stdin EOF with a call waiting; bad JSON; an unknown tool; a missing
  `task`; an unknown method.
- Live, once: interrupting a Claude turn during a review destroys the
  reviewer sessions.

## Expected outcome
In a Claude session, an agent, the main agent or a subagent, calls the
`review` tool with a task and a `count` of 1 or 2, and gets the report as
the tool's result. With 2,
reviewers on two LiteLLM models review it, each attacks the other's
findings once, and the report has the findings no evidence refuted, with
their counterpoints. With 1, the report has one reviewer's findings,
without an attack. The tool uses no Claude usage.

## Non-goals
- The skeptic's attack round (`lua/agentic/skeptic/init.lua`).
- Delegation of tasks other than reviews (research, summaries, edits).
- Thought level per reviewer: no measured need; the models' defaults apply.
- An Opus reviewer in the pipeline (§ Three review options).
- The tool in opencode sessions (§ Trigger: an MCP tool).

## Open questions
None.
