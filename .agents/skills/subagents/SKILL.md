---
name: subagents
description:
  How agentic.nvim's child agents differ from the subagents of Claude Code
  and pi. Use when changing or designing how one agent spawns, messages or
  hears back from another (`spawn_agent`, `send_message`, reports).
---

# Child agents

A subagent of Claude Code lives inside one tool call of its parent, in the
parent's process. pi has no built-in subagent; its example extension runs one
as a `pi -p --no-session` process, also inside one tool call. Either way the
subagent's output is the call's result, the user cannot talk to it, and no
session of it is kept.

agentic.nvim has child agents instead: a child is a normal chat session
(`SessionManager`) on its own pi process, linked to the session that spawned
it by `parent_id`. It streams, takes the user's input, and pi saves it. Like
a subagent, it ends with its parent (`SessionRegistry.destroy` destroys the
children first), and the session picker leaves it out (`agentTask` in
`pi/session-summary.ts`, set by who wrote the first prompt, not by
`parent_id`).

Branch on `parent_id` only for a difference chosen as useful. The chosen
ones:
- the parent spawns it (`SessionManager:_spawn_agent`) with the parent's cwd,
  model and thinking level, and its first prompt is the parent's task;
- the last reply of each run that is not aborted goes to the parent as a
  report (`pi/agents.ts`, text from `pi/agents/report.ts`);
- its permission prompts go to the queue of the session at the top of the
  parent chain;
- closing its window does not end it;
- `/new`, a load, a fork or a resume makes it an ordinary chat.

`send_message` reaches any agent by its pi session id. Full user-facing
behaviour: `:h agentic-child-agents`.
