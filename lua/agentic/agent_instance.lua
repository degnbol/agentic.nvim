local Config = require("agentic.config")
local Logger = require("agentic.utils.logger")

--- @class agentic.AgentInstance
local AgentInstance = {}

--- The pi client; nil until the first `get_instance`.
--- @private
--- @type agentic.AgentClient|nil
AgentInstance._client = nil

--- The pi client, created on first use.
--- @param on_ready fun(client: agentic.AgentClient)|nil Called when the client is ready
--- @return agentic.AgentClient client
function AgentInstance.get_instance(on_ready)
    local client = AgentInstance._client

    if client then
        if on_ready then
            client:when_ready(on_ready)
        end
        return client
    end

    Logger.debug("Creating new agent instance")

    local PiClient = require("agentic.pi.pi_client")
    client = PiClient:new(Config.pi, on_ready)
    client.provider_name = "pi"
    AgentInstance._client = client

    return client
end

--- Cleanup the active client and its processes.
--- Called automatically on VimLeavePre (covers :q, :qa, :qa!, :cq),
--- SIGTERM, and SIGINT. Each session's process is killed with SIGTERM then
--- SIGKILL, and the usage-limit timer stops.
function AgentInstance:cleanup_all()
    local client = self._client
    if client then
        client.usage_limit:stop()
        pcall(function()
            client:stop()
        end)
    end

    self._client = nil
end

return AgentInstance
