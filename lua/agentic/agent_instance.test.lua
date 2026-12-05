local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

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
        AgentInstance._client = nil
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
        it("stops the client's usage limit", function()
            new_stub:invokes(function()
                return {
                    usage_limit = { stop = spy.new(function() end) },
                    stop = function() end,
                }
            end)
            local client = AgentInstance.get_instance()

            AgentInstance:cleanup_all()

            assert.spy(client.usage_limit.stop).was.called(1)
            assert.is_nil(AgentInstance._client)
        end)
    end)
end)
