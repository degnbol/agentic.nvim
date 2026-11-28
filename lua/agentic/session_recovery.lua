-- Recovery flows for the session manager:
--   - A new ACP session that carries the conversation, after a usage_limit
--     error.
--   - The automatic "continue" queued after a usage limit.
--   - Silent auto-retry after transient server errors.
--   - Surfacing of "successful but empty" prompt responses.
--   - Return of a refused prompt: its text and context go back to the input,
--     and everything queued behind it becomes draft.
--   - Requeue of a prompt the usage limit turned away, and return of one the
--     agent never took in.
-- All functions take the SessionManager (`sm`) as the first argument and
-- read/write its fields (`_transient_attempt`, `_session_epoch`, `destroyed`, ...).
-- LuaLS treats those underscore-prefixed fields as private to SessionManager;
-- this module is a tightly-coupled helper that legitimately reaches in.
--- @diagnostic disable: invisible

local BufHelpers = require("agentic.utils.buf_helpers")
local Config = require("agentic.config")
local Duration = require("agentic.utils.duration")
local UsageLimit = require("agentic.acp.usage_limit")

local M = {}

--- Surface a turn that ended with a non-terminal stop reason (`max_tokens`,
--- `max_turn_requests`, `refusal`). These end the turn without an error, so
--- a chat that only inspects errors would silently miss them. `end_turn` and
--- `cancelled` are the normal terminal/user-acknowledged reasons and are
--- skipped.
--- @param sm agentic.SessionManager
--- @param state agentic.AgentClient.TurnState The `idle` that ended the turn
function M.surface_unexpected_response(sm, state)
    local stop_reason = state.stop_reason
    if
        stop_reason == nil
        or stop_reason == "end_turn"
        or stop_reason == "cancelled"
    then
        return
    end

    local lines = {
        string.format("stopReason: %s", tostring(stop_reason)),
    }
    local usage = type(state.usage) == "table" and state.usage or nil
    if usage then
        for _, key in ipairs({ "inputTokens", "outputTokens", "totalTokens" }) do
            if usage[key] ~= nil then
                table.insert(
                    lines,
                    string.format("usage.%s: %s", key, tostring(usage[key]))
                )
            end
        end
    end

    --- @type agentic.AgentClient.Error
    local synthetic_error = {
        code = 0,
        message = table.concat(lines, "\n"),
    }
    sm.message_writer:write_error_message(synthetic_error)
end

--- Attach the context panel items a prompt consumed again.
--- @param sm agentic.SessionManager
--- @param consumed agentic.SessionManager.PanelContext
local function reattach_context(sm, consumed)
    for _, selection in ipairs(consumed.selections) do
        sm.code_selection:add(selection)
    end
    for _, file in ipairs(consumed.files) do
        sm.file_list:add(file)
    end
    sm.diagnostics_list:add_many(consumed.diagnostics)
end

--- Give a refused prompt back for editing. Every queued block becomes draft,
--- since it was written expecting the prompt to succeed. The prompt's text
--- goes on top of the input in `bufnr` and the context panels it consumed are
--- attached again. The provider keeps the refused message in its conversation, so the
--- history prefix and system info it carried are not sent again. Writes what
--- was returned, the fork key that leaves the refused prompt behind, and the
--- number of drafted prompts to the chat. No-op once the widget is destroyed.
--- @param sm agentic.SessionManager
--- @param text string The refused prompt as the user wrote it
--- @param consumed agentic.SessionManager.PanelContext What the prompt took from the context panels
--- @param bufnr integer|nil Input to put the text in, default the session's input
function M.restore_refused_prompt(sm, text, consumed, bufnr)
    if sm.destroyed then
        return
    end
    local count = sm.widget.input_dispatch:queued_block_count()
    sm.widget.input_dispatch:cancel_queue()
    sm._continue_mark = nil

    BufHelpers.prepend_draft(
        bufnr or sm.widget:panel_buf("input") --[[@as integer]],
        text
    )
    reattach_context(sm, consumed)

    local key = BufHelpers.first_key(Config.keymaps.widget.switch_model)
    if key then
        sm.message_writer:write_error_action(
            string.format(
                "Prompt returned to the input. Switch model with [%s] to send it again.",
                key
            )
        )
    else
        sm.message_writer:write_error_action("Prompt returned to the input.")
    end
    local fork_key = BufHelpers.first_key(Config.keymaps.agent.fork)
    if fork_key then
        sm.message_writer:write_error_action(
            string.format(
                "The refused prompt stays in this session. Fork before it with [%s] on its turn.",
                fork_key
            )
        )
    end
    if count > 0 then
        sm.message_writer:write_error_action(
            string.format("%d queued prompt(s) left as draft.", count)
        )
    end
end

--- Put a prompt the usage limit turned away back in the input, as the first
--- queued region, ahead of the text already queued, and attach the context
--- panels it consumed again. No-op once the widget is
--- destroyed.
--- @param sm agentic.SessionManager
--- @param text string The prompt as the user wrote it
--- @param consumed agentic.SessionManager.PanelContext What the prompt took from the context panels
function M.requeue_limited_prompt(sm, text, consumed)
    if sm.destroyed then
        return
    end
    -- The automatic "continue" stays recognisable, so `/new` and a give-up
    -- still withdraw it.
    local is_auto_continue = sm._continue_mark ~= nil and text == "continue"
    local mark = sm:_queue_input(text, { first = true })
    if is_auto_continue then
        sm._continue_mark = mark
    end
    reattach_context(sm, consumed)
end

--- Put a returned prompt back as a draft on top of the input in `bufnr`, and
--- attach the context panels it consumed again. Leaves the queue alone. No-op
--- once the widget is destroyed.
--- @param sm agentic.SessionManager
--- @param text string The prompt as the user wrote it
--- @param consumed agentic.SessionManager.PanelContext What the prompt took from the context panels
--- @param bufnr integer|nil Input to put the text in, default the session's input
function M.return_as_draft(sm, text, consumed, bufnr)
    if sm.destroyed then
        return
    end
    if bufnr then
        BufHelpers.prepend_draft(bufnr, text)
    else
        -- Making the input makes its dispatch.
        sm.widget:panel_buf("input")
        sm.widget.input_dispatch:prepend_draft(text)
    end
    reattach_context(sm, consumed)
end

--- Move the session to a new ACP session on the same client, carrying its
--- model and, as context for the next submit, its conversation. Clears `sm.session_id` and the todo list and cancels pending
--- permission requests at once. The old session is closed first, so its
--- cancelled turns answer before the new session exists. Nothing is created
--- when `sm` is destroyed or moves on (its epoch changes) before then.
--- @param sm agentic.SessionManager
--- @param on_created fun()|nil Runs after the new session is created
function M.renew_session(sm, on_created)
    local old_id = sm.session_id
    local epoch = sm._session_epoch
    local model = sm.config_options:current_model_id()
    sm.session_id = nil
    sm.permission_manager:cancel_requests()
    sm.todo_list:clear()

    local function create()
        if sm.destroyed or sm._session_epoch ~= epoch then
            return
        end
        sm:new_session({
            history = sm.chat_history,
            quiet_welcome = true,
            on_created = function()
                sm:_reapply_model(model)
                if on_created then
                    on_created()
                end
            end,
        })
    end

    if old_id then
        sm.agent:close_session(old_id, create)
    else
        create()
    end
end

--- Report when queued prompts send, and queue a "continue" in an empty input
--- so the stopped turn resumes then. Queues nothing when
--- `auto_continue_on_usage_limit` is off, the input holds text or is being
--- typed in, or the limit came back `UsageLimit.MAX_ATTEMPTS` times in a row.
--- @param sm agentic.SessionManager
--- @param limit agentic.acp.UsageLimit The limit the turn hit
function M.offer_auto_continue(sm, limit)
    local auto_continue = sm.agent:auto_continue_on_usage_limit()
    local attempt_suffix = ""
    if
        auto_continue
        and limit.attempt > 1
        and limit.attempt <= UsageLimit.MAX_ATTEMPTS
    then
        attempt_suffix = string.format(
            " (attempt %d/%d)",
            limit.attempt,
            UsageLimit.MAX_ATTEMPTS
        )
    end
    sm.message_writer:write_error_action(
        string.format(
            "Usage limit: queued prompts send in %s%s.",
            Duration.format(limit.lifts_at - os.time()),
            attempt_suffix
        )
    )

    if not auto_continue then
        return
    end
    if limit.attempt > UsageLimit.MAX_ATTEMPTS then
        sm.message_writer:write_error_action(
            string.format(
                "Auto-continue gave up after %d attempts.",
                UsageLimit.MAX_ATTEMPTS
            )
        )
        -- One the limit turned away was queued again.
        sm:_withdraw_auto_continue()
        return
    end
    -- Queued text is already the continuation, and a draft is the user's next
    -- prompt: a turn sent ahead of it changes its context.
    local input = sm.widget:panel_buf("input") --[[@as integer]]
    local typing = vim.api.nvim_get_current_buf() == input
        and BufHelpers.in_insert_mode()
    if typing or not BufHelpers.is_buffer_blank(input) then
        return
    end
    sm._continue_mark = sm:_queue_input("continue")
end

--- How many consecutive transient failures are retried before the error
--- surfaces. Each attempt is a full turn, so the budget also bounds how much
--- work an unrecoverable failure (offline machine, sustained 529) repeats.
local MAX_TRANSIENT_RETRIES = 3

--- Whether a failed turn will be resent as a fresh prompt.
---
--- Answers the caller's real question — "does a retry go out?" — because the
--- caller suppresses the error block, bell, completion hook and queue drain on
--- the strength of this one answer. Every reason a retry could not be
--- dispatched therefore has to be decided here, or a declined retry would
--- leave the failure with nothing reporting it.
---
--- Classification is keyed on the bridge's structured `errorKind` rather than
--- message text, and deliberately kept off ErrorReport's display axis:
--- mapping `server_error` into `error_kind_class` would outrank an embedded 529
--- `overloaded_error` and cost it its hint. Retryability and display class are
--- independent axes.
---
--- `server_error` covers mid-stream truncation, 529 overload and
--- connection-refused/ENOTFOUND alike, and nothing structural separates them
--- (a CLI-generated 529 is prose, but JSON-bearing 529s also exist). The
--- unrecoverable subsets burn the budget in fast failures and then surface as
--- a normal error block. Bridges that attach no `data` never retry.
--- @param sm agentic.SessionManager
--- @param err agentic.AgentClient.Error
--- @param prompts_waiting boolean Another prompt is still to run after the failed turn
--- @return boolean should_retry
function M.should_retry_transient(sm, err, prompts_waiting)
    if not Config.auto_retry_on_transient_error then
        return false
    end
    if type(err.data) ~= "table" or err.data.errorKind ~= "server_error" then
        return false
    end
    if sm.destroyed or sm._transient_attempt >= MAX_TRANSIENT_RETRIES then
        return false
    end
    -- A session renewal is under way.
    if sm.session_id == nil then
        return false
    end
    -- The user submitted mid-turn and has taken over. A silent resend would
    -- land behind their prompt and read as a follow-up to it, so the failure
    -- is reported instead.
    if prompts_waiting then
        return false
    end
    -- send_prompt has no ready-state guard of its own (unlike
    -- _handle_input_submit, which defers). Writing to an
    -- up-but-not-ready subprocess would leave is_generating stuck true.
    return sm.agent ~= nil and sm.agent.state == "ready"
end

--- Resume a turn that died on a transient server error.
--- ACP has no turn-level resume — `session/resume` re-attaches to a *session*,
--- and only `session/prompt` makes an agent generate — so a fresh prompt on the
--- still-live session is the whole recovery. `failActive` rejects the turn
--- without tearing down the provider's consumer, so no new session is needed. No
--- delay: the retry goes out immediately.
--- Only call when `should_retry_transient` returned true; it owns the guards.
--- @param sm agentic.SessionManager
function M.retry_after_transient_error(sm)
    -- Increment before dispatch, not after: send_prompt's callback can run
    -- synchronously, so a post-dispatch increment never terminates.
    sm._transient_attempt = sm._transient_attempt + 1
    sm:_send_synthetic_prompt("continue")
end

return M
