local assert = require("tests.helpers.assert")
local deferred_helper = require("tests.helpers.deferred")
local spy = require("tests.helpers.spy")

describe("agentic.pi.PiDialogs", function()
    local PiDialogs = require("agentic.pi.pi_dialogs")
    local Logger = require("agentic.utils.logger")

    describe("show", function()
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

        --- @param message string
        --- @param notify_type string|nil
        --- @param shown table<string, true>
        local function notify(message, notify_type, shown)
            PiDialogs.show({
                id = "u1",
                method = "notify",
                message = message,
                notifyType = notify_type,
            }, function() end, shown)
        end

        it("hides a repeat in one shown set", function()
            local shown = {}
            notify("rate 77%", "warning", shown)
            notify("rate 77%", "warning", shown)
            deferred.drain()
            assert.equal(1, notify_stub.call_count)
        end)

        it("counts a notify with no type as info", function()
            local shown = {}
            notify("ready", nil, shown)
            notify("ready", "info", shown)
            deferred.drain()
            assert.equal(1, notify_stub.call_count)
            assert.equal(vim.log.levels.INFO, notify_stub.calls[1][2])
        end)

        it("shows the repeat again with a new shown set", function()
            notify("rate 77%", "warning", {})
            notify("rate 77%", "warning", {})
            deferred.drain()
            assert.equal(2, notify_stub.call_count)
        end)
    end)
end)
