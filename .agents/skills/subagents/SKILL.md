---
name: subagents
description:
  Agents in agentic.nvim other than the chat's own — child agents (chat
  sessions linked by `parent_id`, the agents panel, agent notes) and
  background sessions (the skeptic) with their transcripts. Use when editing
  `_on_agent_request`, `_spawn_agent`, `_on_agent_note`, `SessionRegistry.children`,
  `ui/agents_panel.lua`, `pi/pi_agents.lua`, `background_session.lua`,
  `ui/subagent_transcript.lua`, `SubagentInfo`/`SubagentMode` in
  `message_writer.lua`, or when designing or discussing any UI for agents
  ("child agent", "parent", "subagent", "transcript", "agents panel",
  "report").
---

# Subagents

Per-function contracts live in the docstrings of the files below. This skill
is the vocabulary and the cross-file map. User-facing behaviour:
`:h agentic-child-agents`, `:h agentic-skeptic`.

## Vocabulary

| Term | Meaning | Defined at |
| --- | --- | --- |
| child agent | A chat session that pi's `spawn_agent` started, on its own pi process. Linked to its parent by `SessionManager.parent_id` until `/new`, `/clear` or a load | `SessionManager:_spawn_agent` |
| root | The session reached by following `parent_id` to its end. Its permission queue serves every agent below it; each agent's pi process keeps its own grants and always-decisions | `SessionRegistry.root`, `permissions` in `session_manager.lua` |
| children, descendants | The live child agents of a session, directly or at any depth | `SessionRegistry.children`, `SessionRegistry.descendants` |
| agent note | A report (`agent-report`, a run's last reply to its parent) or a message (`agent-message`, from `send_message`). Saved as an `agent_note` history row | `agentic.pi.PiAgents.Note`, `SessionManager:_on_agent_note` |
| waiting | A session with no run while one of its descendants works or has a report on its way to it (`_report_due`) | `SessionManager:_waiting` |
| background session | A session the plugin drives unattended (the skeptic), on the provider's separate unattended process, with no parent | `BackgroundSession` |
| transcript | A background session's chat-style buffer | `agentic.ui.SubagentTranscript` |

## Names that remain from ACP subagents

These names come from ACP child sessions (Claude's Agent/Task tool):

- `BackgroundSession` uses `SubagentTranscript`, a fixed `SubagentInfo` with
  `mode = "background"`, `ToolCallLayout.subagent_heading`, the `subagent`
  panel type and `windows.subagent`.
- Saved ACP chats keep their `SubAgent` launch blocks (heading from
  `block.subagent`, `SubagentMode`), `session_message` rows and
  `subagent_end` rows, which render from history. `ChatHistory.from_data`
  drops their `subagents` and `subagent_messages`; a transcript name with a
  sub id notifies `No transcript: <name>`.
