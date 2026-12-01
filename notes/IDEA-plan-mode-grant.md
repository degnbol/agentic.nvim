# Idea: plan mode as a grant state

Claude Code's plan mode is two prompts: one that tells the model to plan and
not edit, and one that tells it that planning is done and it can edit.
Under pi a prompt change makes `pi-claude-bridge` import the history into a
new Claude Code session, which drops the earlier thinking blocks and misses
the prompt cache (`REFACTOR-pi-only.md` § Thinking across an instruction
change).

A `/plan` command could instead put the session's `/grant` state into a
planning state: every edit, write and file-changing shell command is
rejected unless its path is under `/tmp` (scratch files). Leaving the state
restores the earlier grant scopes. The prompt does not change.

Low priority: an agent seldom plans and then starts to implement in the
same session.

Open points:
- Whether the model is told of the state (a message costs no prompt change)
  or learns of it only from the rejections.
- Whether the state is a grant scope set of its own or a flag that
  `PermissionManager` reads before the grant scopes.
