---
name: subagents
description:
  How agentic.nvim's child agents differ from the subagents of Claude Code
  and pi. Use when changing or designing how one agent spawns, messages or
  hears back from another (`spawn_agent`, `send_message`, reports).
---

# Child agents

A subagent of Claude Code runs in its parent's process, and so does one of
the popular pi extensions (`pi-subagents`, `@tintinweb/pi-subagents`; the
former moves a background run to a runner process). The parent's tool call
starts it, its output comes back as a tool result, and the user sees and
steers it only through views of the parent, not as a chat of its own.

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
  and the model and thinking level that `spawn_agent` or the agent
  definition names, else the parent's;
  its first prompt is the parent's task;
- the last reply of each run that is not aborted goes to the parent as a
  report (`pi/agents.ts`, text from `pi/agents/report.ts`);
- its permission prompts go to the queue of the session at the top of the
  parent chain;
- closing its window does not end it;
- it gets no list of the other agents in its repository at its first
  prompt (`pi/extensions/agents/index.ts`);
- `/new`, a load, a fork or a resume makes it an ordinary chat.

`send_message` reaches any live agent, not only children and not only in
this Neovim: each pi process with `pi/extensions/agents/` joins a directory
of agents (an entry and a Unix socket per process), and the sender writes to
the target's socket. The host (agentic.nvim, through `pi/agents/host.ts`) runs only `spawn`,
`stop`, reports, and the `enter` and `exit` of the worktree tool
(`pi/worktree.ts`), which a child agent does not have.
Full user-facing behaviour: `:h agentic-child-agents`, `:h agentic-live-agents`.
