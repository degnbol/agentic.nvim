# Log panel vs context panel

The chat mixes two categories: a log of user actions (prompts, `/grant`,
model and mode switches) and what the model receives and returns (system
prompt, messages, tool calls). The two have different timelines: a model
switch happens at one time, but the context it changes starts with the system
prompt of the next request.

Idea: a toggle, or two buffer types, that shows one category at a time:

- **Log panel:** user actions in time order.
- **Context panel:** the context the model receives, from its first message
  (the system prompt) on.

Related: plan `chat-system-prompt` (the rendering rule that keeps the two
categories apart, and the row that marks a model's first response).
