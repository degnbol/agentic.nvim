local assert = require("tests.helpers.assert")
local deferred_helper = require("tests.helpers.deferred")
local spy = require("tests.helpers.spy")

describe("agentic.utils.Logger", function()
    local Logger = require("agentic.utils.logger")
    local WARN = vim.log.levels.WARN
    local ERROR = vim.log.levels.ERROR

    describe("notify", function()
        --- @type tests.helpers.Deferred
        local deferred
        --- @type TestStub
        local notify_stub
        --- @type TestStub
        local log_stub

        before_each(function()
            deferred = deferred_helper.capture()
            notify_stub = spy.stub(vim, "notify")
            log_stub = spy.stub(Logger, "debug_to_file")
        end)

        after_each(function()
            log_stub:revert()
            notify_stub:revert()
            deferred.revert()
        end)

        --- @return string[] messages The messages shown, oldest first
        local function shown_messages()
            deferred.drain()
            return vim.tbl_map(function(call)
                return call[1]
            end, notify_stub.calls)
        end

        it(
            "hides a repeat of the same level and text, and logs both",
            function()
                local shown = {}
                Logger.notify("rate 77%", WARN, { shown = shown })
                Logger.notify("rate 77%", WARN, { shown = shown })
                assert.same({ "rate 77%" }, shown_messages())
                assert.equal(2, log_stub.call_count)
                assert.is_true(vim.tbl_contains(log_stub.calls[2], "hidden"))
                assert.is_true(vim.tbl_contains(log_stub.calls[2], "rate 77%"))
            end
        )

        it("shows another level or text", function()
            local shown = {}
            Logger.notify("rate 77%", WARN, { shown = shown })
            Logger.notify("rate 80%", WARN, { shown = shown })
            Logger.notify("rate 80%", vim.log.levels.INFO, { shown = shown })
            assert.same(
                { "rate 77%", "rate 80%", "rate 80%" },
                shown_messages()
            )
        end)

        it("hides another text with a key already shown", function()
            local shown = {}
            Logger.notify(
                "unknown block: a",
                WARN,
                { key = "k", shown = shown }
            )
            Logger.notify(
                "unknown block: b",
                WARN,
                { key = "k", shown = shown }
            )
            assert.same({ "unknown block: a" }, shown_messages())
            assert.equal(2, log_stub.call_count)
        end)

        it("keeps each shown set apart", function()
            Logger.notify("rate 77%", WARN, { shown = {} })
            Logger.notify("rate 77%", WARN, { shown = {} })
            assert.same({ "rate 77%", "rate 77%" }, shown_messages())
        end)

        it(
            "hides a repeated key across calls that give no shown set",
            function()
                Logger.notify("block a", WARN, { key = "session-wide" })
                Logger.notify("block b", WARN, { key = "session-wide" })
                assert.same({ "block a" }, shown_messages())
            end
        )

        it("shows and logs every repeat that gives no key or set", function()
            Logger.notify("Deleted session", WARN)
            Logger.notify("Deleted session", WARN)
            assert.same(
                { "Deleted session", "Deleted session" },
                shown_messages()
            )
            assert.equal(2, log_stub.call_count)
        end)

        it(
            "shows a message with no level as a warning, with its title",
            function()
                Logger.notify("no level", nil, { title = "t", shown = {} })
                deferred.drain()
                assert.same(
                    { "no level", WARN, { title = "t" } },
                    { unpack(notify_stub.calls[1], 1, 3) }
                )
            end
        )

        it("always shows an error", function()
            local shown = {}
            Logger.notify("Blocked", ERROR, { shown = shown })
            Logger.notify("Blocked", ERROR, { shown = shown })
            assert.same({ "Blocked", "Blocked" }, shown_messages())
        end)
    end)
end)
