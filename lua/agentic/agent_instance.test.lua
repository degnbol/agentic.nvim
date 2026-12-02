local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")
local MiniTest = require("mini.test")

describe("agentic.AgentInstance", function()
    local AgentInstance = require("agentic.agent_instance")
    local PiClient = require("agentic.pi.pi_client")

    --- Stub of `PiClient:new`
    --- @type TestStub
    local new_stub

    before_each(function()
        new_stub = spy.stub(PiClient, "new")
        new_stub:invokes(function()
            return {}
        end)
    end)

    after_each(function()
        new_stub:revert()
        AgentInstance._instances = {}
    end)

    describe("get_instance", function()
        it("sets the provider name on the client", function()
            local client = AgentInstance.get_instance()

            assert.equal("pi", client.provider_name)
        end)

        it("returns the same client for a second call", function()
            local first = AgentInstance.get_instance()
            local second = AgentInstance.get_instance()

            assert.equal(first, second)
            assert.spy(new_stub).was.called(1)
        end)

        describe("unattended", function()
            local Config = require("agentic.config")
            local Logger = require("agentic.utils.logger")

            --- @type TestStub
            local args_stub
            --- @type TestStub
            local notify_stub

            before_each(function()
                args_stub = spy.stub(PiClient, "unattended_args")
                args_stub:returns({ "--background" })
                notify_stub = spy.stub(Logger, "notify")
            end)

            after_each(function()
                notify_stub:revert()
                args_stub:revert()
            end)

            it("gets its own client with the added arguments", function()
                local saved_args = Config.pi.args
                Config.pi.args = { "--bar" }
                MiniTest.finally(function()
                    Config.pi.args = saved_args
                end)
                local before = vim.deepcopy(Config.pi)
                local plain = AgentInstance.get_instance()
                local unattended = AgentInstance.get_instance(nil, true)

                assert.is_false(rawequal(plain, unattended))
                assert.equal("pi", unattended.provider_name)
                assert.is_true(rawequal(plain, AgentInstance.get_instance()))
                local config = new_stub.calls[2][2]
                assert.same({ "--bar", "--background" }, config.args)
                assert.same(before, Config.pi)
            end)

            it("asks for the arguments once", function()
                local first = AgentInstance.get_instance(nil, true)
                local second = AgentInstance.get_instance(nil, true)

                assert.is_true(rawequal(first, second))
                assert.spy(args_stub).was.called(1)
            end)

            it(
                "notifies and returns nil when there are no arguments",
                function()
                    args_stub:invokes(function()
                        return nil, "no extension"
                    end)
                    local on_ready = spy.new(function() end)

                    local client = AgentInstance.get_instance(on_ready, true)

                    assert.is_nil(client)
                    assert.spy(on_ready).was.called(0)
                    assert.spy(notify_stub).was.called(1)
                    assert.spy(new_stub).was.called(0)
                end
            )
        end)

        it("hands a cached client the callback to wait", function()
            local client = { when_ready = spy.new(function() end) }
            new_stub:invokes(function()
                return client
            end)
            AgentInstance.get_instance()
            local on_ready = spy.new(function() end)

            local returned = AgentInstance.get_instance(on_ready)

            assert.equal(client, returned)
            assert.spy(on_ready).was.called(0)
            assert.equal(on_ready, client.when_ready.calls[1][2])
        end)
    end)

    describe("cleanup_all", function()
        it("stops each client's usage limit", function()
            new_stub:invokes(function()
                return {
                    usage_limit = { stop = spy.new(function() end) },
                    stop = function() end,
                }
            end)
            local args_stub = spy.stub(PiClient, "unattended_args")
            args_stub:returns({})
            MiniTest.finally(function()
                args_stub:revert()
            end)
            local clients = {
                AgentInstance.get_instance(),
                AgentInstance.get_instance(nil, true),
            }

            AgentInstance:cleanup_all()

            for _, client in ipairs(clients) do
                assert.spy(client.usage_limit.stop).was.called(1)
            end
        end)
    end)
end)
