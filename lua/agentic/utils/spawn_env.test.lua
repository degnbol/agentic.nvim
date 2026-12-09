local assert = require("tests.helpers.assert")

local SpawnEnv = require("agentic.utils.spawn_env")

describe("agentic.utils.SpawnEnv", function()
    it("gives the editor's environment with the additions, as K=V", function()
        local home = vim.fn.environ().HOME
        local list = SpawnEnv.list({ AGENTIC_TEST = "1", HOME = "/elsewhere" })

        assert.truthy(vim.list_contains(list, "AGENTIC_TEST=1"))
        assert.truthy(vim.list_contains(list, "HOME=/elsewhere"))
        assert.is_false(vim.list_contains(list, "HOME=" .. home))
        assert.equal(vim.tbl_count(vim.fn.environ()) + 1, #list)
    end)
end)
