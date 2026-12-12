local PiTurns = require("agentic.pi.pi_turns")
local assert = require("tests.helpers.assert")

--- Feed `events` in order and collect every signal.
--- @param turns agentic.pi.PiTurns
--- @param events table[]
--- @return agentic.pi.TurnSignal[]
local function feed(turns, events)
    local signals = {}
    for _, event in ipairs(events) do
        vim.list_extend(signals, turns:on_event(event))
    end
    return signals
end

local USER = { type = "message_start", message = { role = "user" } }

--- @param reason string
--- @param error_message string|nil
local function assistant_end(reason, error_message)
    return {
        type = "message_end",
        message = {
            role = "assistant",
            stopReason = reason,
            errorMessage = error_message,
        },
    }
end

describe("agentic.pi.PiTurns", function()
    it("starts a turn, takes the prompt and ends at agent_settled", function()
        local turns = PiTurns:new()
        local p1 = { "p1" }
        turns:on_send(p1)
        local signals = feed(turns, {
            { type = "agent_start" },
            USER,
            assistant_end("toolUse"),
            { type = "agent_end" },
            assistant_end("stop"),
            { type = "agent_settled", aborted = false },
        })
        assert.same({
            { turn = { state = "running" } },
            { taken = p1, entry = true },
            {
                turn = {
                    state = "idle",
                    stop_reason = "end_turn",
                    more = false,
                },
            },
        }, signals)
        assert.equal(p1, signals[2].taken)
    end)

    it("ends the first turn when a queued prompt is taken in", function()
        local turns = PiTurns:new()
        local p1, p2 = { "p1" }, { "p2" }
        turns:on_send(p1)
        turns:on_send(p2)
        local signals = feed(turns, {
            { type = "agent_start" },
            USER,
            assistant_end("length"),
            USER,
        })
        assert.same({
            { turn = { state = "running" } },
            { taken = p1, entry = true },
            {
                turn = {
                    state = "idle",
                    stop_reason = "max_tokens",
                    more = true,
                },
            },
            { turn = { state = "running" } },
            { taken = p2, entry = true },
        }, signals)
        assert.equal(p2, signals[5].taken)
    end)

    --- @param deliver_as string
    local function note_start(deliver_as)
        return {
            type = "message_start",
            message = {
                role = "custom",
                customType = "agent-message",
                details = { deliverAs = deliver_as },
            },
        }
    end

    it("gives each follow-up note after the assistant's stop a turn", function()
        local turns = PiTurns:new()
        local p1 = { "p1" }
        turns:on_send(p1)
        local signals = feed(turns, {
            { type = "agent_start" },
            USER,
            assistant_end("stop"),
            note_start("followUp"),
            assistant_end("stop"),
            note_start("followUp"),
            assistant_end("stop"),
            { type = "agent_settled", aborted = false },
        })
        local ends = {}
        for _, signal in ipairs(signals) do
            if signal.turn and signal.turn.state == "idle" then
                table.insert(ends, signal.turn.more)
            end
        end
        assert.same({ true, true, false }, ends)
        assert.equal(7, #signals)
    end)

    it("keeps a steer note within the turn", function()
        local turns = PiTurns:new()
        turns:on_send({})
        local signals = feed(turns, {
            { type = "agent_start" },
            USER,
            assistant_end("toolUse"),
            note_start("steer"),
            assistant_end("stop"),
            { type = "agent_settled", aborted = false },
        })
        assert.equal(3, #signals)
    end)

    it("ends a note's turn when a queued prompt is taken in", function()
        local turns = PiTurns:new()
        local p1 = { "p1" }
        turns:on_send(p1)
        local signals = feed(turns, {
            { type = "agent_start" },
            note_start("followUp"),
            assistant_end("stop"),
            note_start("followUp"),
            assistant_end("stop"),
            USER,
        })
        assert.same({
            { turn = { state = "running" } },
            {
                turn = { state = "idle", stop_reason = "end_turn", more = true },
            },
            { turn = { state = "running" } },
            {
                turn = { state = "idle", stop_reason = "end_turn", more = true },
            },
            { turn = { state = "running" } },
            { taken = p1, entry = true },
        }, signals)
    end)

    it("maps an error stop to an error with pi's message", function()
        local turns = PiTurns:new()
        turns:on_send({})
        local signals = feed(turns, {
            { type = "agent_start" },
            USER,
            assistant_end("error", "401 bad key"),
            { type = "agent_settled", aborted = false },
        })
        local idle = signals[#signals].turn
        assert.equal("error", idle.stop_reason)
        assert.equal("401 bad key", idle.error.message)
    end)

    it("reports cancelled for an aborted run", function()
        local turns = PiTurns:new()
        turns:on_send({})
        local signals = feed(turns, {
            { type = "agent_start" },
            USER,
            { type = "agent_settled", aborted = true },
        })
        assert.equal("cancelled", signals[#signals].turn.stop_reason)
    end)

    it("ignores a user message no prompt of the client's sent", function()
        local turns = PiTurns:new()
        assert.same({}, feed(turns, { USER }))
    end)

    it("takes a handled prompt in a turn of its own when idle", function()
        local turns = PiTurns:new()
        local p1 = { "p1" }
        turns:on_send(p1)
        assert.same({
            { turn = { state = "running" } },
            { taken = p1 },
            { turn = { state = "idle", stop_reason = "end_turn" } },
        }, turns:on_answer(p1, { disposition = "handled" }, nil))
        assert.same({}, turns:cancel_untaken())
    end)

    it("holds a handled prompt until the running turn settles", function()
        local turns = PiTurns:new()
        local p1, p2 = { "p1" }, { "p2" }
        turns:on_send(p1)
        turns:on_send(p2)
        feed(turns, { { type = "agent_start" }, USER })
        assert.same({}, turns:on_answer(p2, { disposition = "handled" }, nil))
        local signals = feed(turns, {
            assistant_end("stop"),
            { type = "agent_settled", aborted = false },
        })
        assert.same({
            {
                turn = {
                    state = "idle",
                    stop_reason = "end_turn",
                    more = false,
                },
            },
            { turn = { state = "running" } },
            { taken = p2 },
            { turn = { state = "idle", stop_reason = "end_turn" } },
        }, signals)
        assert.equal(p2, signals[3].taken)
        assert.same({}, turns:cancel_untaken())
    end)

    it("cancels only the prompts pi answered queued", function()
        local turns = PiTurns:new()
        local p1, p2, p3 = { "p1" }, { "p2" }, { "p3" }
        turns:on_send(p1)
        turns:on_send(p2)
        turns:on_send(p3)
        turns:on_answer(p1, { disposition = "started" }, nil)
        turns:on_answer(p2, { disposition = "queued" }, nil)
        local queued = turns:cancel_queued()
        assert.equal(1, #queued)
        assert.equal(p2, queued[1])
        local untaken = turns:cancel_untaken()
        assert.equal(2, #untaken)
        assert.equal(p1, untaken[1])
        assert.equal(p3, untaken[2])
    end)

    it("ends a running turn with an error at a process exit", function()
        local turns = PiTurns:new()
        turns:on_send({})
        assert.same({}, turns:on_exit())
        feed(turns, { { type = "agent_start" }, USER })
        local signals = turns:on_exit()
        assert.equal(1, #signals)
        assert.equal("error", signals[1].turn.stop_reason)
        assert.equal(
            require("agentic.agent_client").ERROR_CODES.TRANSPORT_ERROR,
            signals[1].turn.error.code
        )
        assert.same({}, turns:on_exit())
    end)

    it("drops a rejected prompt and keeps the others", function()
        local turns = PiTurns:new()
        local p1, p2 = { "p1" }, { "p2" }
        turns:on_send(p1)
        turns:on_send(p2)
        assert.same({}, turns:on_answer(p1, nil, { code = -1, message = "x" }))
        local untaken = turns:cancel_untaken()
        assert.equal(1, #untaken)
        assert.equal(p2, untaken[1])
    end)

    describe("manual compaction", function()
        local INTERNAL =
            require("agentic.agent_client").ERROR_CODES.INTERNAL_ERROR

        it("starts a turn when the compaction is sent", function()
            assert.same(
                { { turn = { state = "running", compaction = true } } },
                PiTurns:new():on_compact()
            )
        end)

        it("ends the turn at the answer, by the compaction's end", function()
            local cases = {
                {
                    name = "completed",
                    ending = { result = { summary = "S" } },
                    idle = { state = "idle", stop_reason = "end_turn" },
                },
                {
                    name = "aborted",
                    ending = { aborted = true },
                    idle = { state = "idle", stop_reason = "cancelled" },
                },
                {
                    name = "failed",
                    ending = { errorMessage = "Already compacted" },
                    idle = {
                        state = "idle",
                        stop_reason = "error",
                        error = {
                            code = INTERNAL,
                            message = "Already compacted",
                        },
                    },
                },
            }
            for _, case in ipairs(cases) do
                local turns = PiTurns:new()
                turns:on_compact()
                local ending = vim.tbl_extend(
                    "force",
                    { type = "compaction_end", reason = "manual" },
                    case.ending
                )
                assert.same({}, feed(turns, { ending }))
                assert.same(
                    { { turn = case.idle } },
                    turns:on_compact_answer(nil)
                )
            end
        end)

        it("ends the turn with the answer's error when no end came", function()
            local turns = PiTurns:new()
            turns:on_compact()
            local err = { code = -32000, message = "pi exited" }
            assert.same({
                {
                    turn = {
                        state = "idle",
                        stop_reason = "error",
                        error = err,
                    },
                },
            }, turns:on_compact_answer(err))
            assert.same({}, turns:on_exit())
        end)

        it("forgets a run that the compaction aborts", function()
            local turns = PiTurns:new()
            feed(turns, { { type = "agent_start" } })
            turns:on_compact()
            assert.same(
                {},
                feed(turns, { { type = "agent_settled", aborted = true } })
            )
            turns:on_compact_answer(nil)
            assert.same(
                { { turn = { state = "running" } } },
                feed(turns, { { type = "agent_start" } })
            )
        end)

        -- pi aborts the run that is active when the compaction starts.
        it("gives no signal for a run during the compaction", function()
            local turns = PiTurns:new()
            turns:on_compact()
            assert.same(
                {},
                feed(turns, {
                    { type = "agent_start" },
                    { type = "agent_settled", aborted = true },
                })
            )
            assert.equal(
                "end_turn",
                turns:on_compact_answer(nil)[1].turn.stop_reason
            )
        end)

        it("leaves an automatic compaction to its run", function()
            local turns = PiTurns:new()
            turns:on_send({})
            local signals = feed(turns, {
                { type = "agent_start" },
                USER,
                { type = "compaction_start", reason = "threshold" },
                {
                    type = "compaction_end",
                    reason = "threshold",
                    errorMessage = "x",
                },
                assistant_end("stop"),
                { type = "agent_settled", aborted = false },
            })
            assert.equal(3, #signals)
            assert.equal("end_turn", signals[3].turn.stop_reason)
        end)
    end)

    it("waits for events for a started or queued prompt", function()
        local turns = PiTurns:new()
        local p1 = { "p1" }
        turns:on_send(p1)
        assert.same({}, turns:on_answer(p1, { disposition = "started" }, nil))
        assert.equal(1, #turns:cancel_untaken())
        assert.same({}, turns:cancel_untaken())
    end)
end)
