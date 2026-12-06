/**
 * The custom entry type that marks the next user entry as written by an
 * agent, not the user: that user entry's parentId is the id of this entry.
 * Data: `{ author: "agent" }`.
 */
export const PROMPT_AUTHOR_TYPE = "agentic-prompt-author";
