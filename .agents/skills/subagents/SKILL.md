---
name: subagents
description:
  Child agents in agentic.nvim (chat sessions linked by `parent_id`, the
  agents panel, agent notes). Use when
  editing `_on_agent_request`, `_spawn_agent`, `_on_agent_note`,
  `SessionRegistry.children`, `ui/agents_panel.lua`, `pi/pi_agents.lua`,
  `pi/agents.ts`, `pi/agents/`,
  `SubagentInfo`/`SubagentMode` in `message_writer.lua`, or when designing or
  discussing any UI for agents ("child agent", "parent", "subagent",
  "agents panel", "report").
---

# Subagents

Per-function contracts live in the docstrings of the files below. This skill
is the vocabulary and the cross-file map. User-facing behaviour:
`:h agentic-child-agents`.

## Vocabulary

| Term | Meaning | Defined at |
| --- | --- | --- |
| child agent | A chat session that pi's `spawn_agent` started, on its own pi process. Linked to its parent by `SessionManager.parent_id` until `/new`, `/clear` or a load. Its task's user entry follows an `agentic-prompt-author` entry (`/agent-author`), which marks it an agent's in the transcript and leaves the session out of the resume picker | `SessionManager:_spawn_agent` |
| agent definition | A Markdown file in the Claude Code subagent format, named by the `agent` parameter of `spawn_agent`. Its instructions and the text of its skills come before the task in the child's first prompt | `pi/agents/definitions.ts` |
| root | The session reached by following `parent_id` to its end. Its permission queue serves every agent below it; each agent's pi process keeps its own grants and always-decisions | `SessionRegistry.root`, `permissions` in `session_manager.lua` |
| children, descendants | The live child agents of a session, directly or at any depth | `SessionRegistry.children`, `SessionRegistry.descendants` |
| agent note | A report (`agent-report`, a run's last reply to its parent) or a message (`agent-message`, from `send_message`). A `custom_message` entry of the receiving pi session | `agentic.pi.PiAgents.Note`, `SessionManager:_on_agent_note`, `SessionManager:_report_to_parent`, `reportText` in `pi/agents/report.ts` |
| waiting | A session with no run while one of its descendants works or has a report on its way to it (`_report_due`) | `SessionManager:_waiting` |

## Names that remain from ACP subagents

These names come from ACP child sessions (Claude's Agent/Task tool):
`SubAgent` launch blocks (heading from `block.subagent` through
`ToolCallLayout.subagent_heading`, `SubagentMode`). No pi event produces
them, and the saved ACP chats that held them are no longer resumable.
