local MiniTest = require("mini.test")
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

describe("agentic.AgentConfigOptions", function()
    --- @type agentic.AgentConfigOptions
    local AgentConfigOptions

    --- @type agentic.AgentConfigOptions
    local config_options

    --- @type TestStub
    local multi_keymap_stub

    --- @type agentic.ConfigOption
    local model_option = {
        id = "model-1",
        category = "model",
        currentValue = "claude-sonnet",
        description = "Model selection",
        name = "Model",
        options = {
            {
                value = "claude-sonnet",
                name = "Sonnet",
                description = "Fast model",
            },
        },
    }

    --- @type agentic.ConfigOption
    local thought_option = {
        id = "thought-1",
        category = "thought_level",
        currentValue = "normal",
        description = "Thinking depth",
        name = "Thought Level",
        options = {
            { value = "normal", name = "Normal", description = "Standard" },
        },
    }

    --- @type integer
    local test_bufnr

    before_each(function()
        local BufHelpers = require("agentic.utils.buf_helpers")
        multi_keymap_stub = spy.stub(BufHelpers, "multi_keymap_set")

        AgentConfigOptions = require("agentic.agent_config_options")
        test_bufnr = vim.api.nvim_create_buf(false, true)
        config_options = AgentConfigOptions:new(function() end, function() end)
    end)

    after_each(function()
        multi_keymap_stub:revert()
        vim.api.nvim_buf_delete(test_bufnr, { force = true })
    end)

    describe("bind_keymaps", function()
        it(
            "binds the model and thought level selectors on the buffer",
            function()
                config_options:bind_keymaps(test_bufnr)

                assert.stub(multi_keymap_stub).was.called(2)
                for _, call in ipairs(multi_keymap_stub.calls) do
                    assert.equal(test_bufnr, call[2])
                    assert.equal("function", type(call[3]))
                end
            end
        )
    end)

    describe("set_options", function()
        it("assigns all known categories from a single call", function()
            config_options:set_options({
                model_option,
                thought_option,
            })

            assert.equal("model-1", config_options.model.id)
            assert.equal("thought-1", config_options.thought_level.id)
        end)

        it("does nothing when configOptions is nil", function()
            config_options:set_options(nil)

            assert.is_nil(config_options.model)
            assert.is_nil(config_options.thought_level)
        end)

        it("ignores unknown categories", function()
            --- @type agentic.ConfigOption
            local unknown = vim.tbl_extend("force", model_option, {
                category = "unknown_cat",
            }) --[[@as agentic.ConfigOption]]

            config_options:set_options({ unknown })

            assert.is_nil(config_options.model)
        end)
    end)

    describe("get_model", function()
        it("returns matching model option by value", function()
            config_options:set_options({ model_option })

            local result = config_options:get_model("claude-sonnet")

            assert.is_not_nil(result)
            if result then
                assert.equal("Sonnet", result.name)
            end
        end)

        it("returns nil when model is unset or value not found", function()
            assert.is_nil(config_options:get_model("claude-sonnet"))

            config_options:set_options({ model_option })
            assert.is_nil(config_options:get_model("nonexistent"))
        end)
    end)

    describe("current_model_id", function()
        it("returns the config value, else nil", function()
            assert.is_nil(config_options:current_model_id())

            config_options:set_options({ model_option })
            assert.equal("claude-sonnet", config_options:current_model_id())
        end)
    end)

    describe("has_model", function()
        it("finds a config option model", function()
            assert.is_false(config_options:has_model("claude-sonnet"))

            config_options:set_options({ model_option })

            assert.is_true(config_options:has_model("claude-sonnet"))
            assert.is_false(config_options:has_model("nonexistent"))
        end)
    end)

    describe("current_thought_level_label", function()
        it("returns the option name and the current value's name", function()
            config_options:set_options({ thought_option })

            assert.equal(
                "Thought Level: Normal",
                config_options:current_thought_level_label()
            )
        end)

        it("returns nil without a thought level option", function()
            config_options:set_options({ model_option })

            assert.is_nil(config_options:current_thought_level_label())
        end)

        it("returns nil when the current value is not an option", function()
            config_options:set_options({
                vim.tbl_extend("force", thought_option, {
                    currentValue = "ghost",
                }) --[[@as agentic.ConfigOption]],
            })

            assert.is_nil(config_options:current_thought_level_label())
        end)
    end)

    describe("model_display", function()
        --- Options offering `models`.
        --- @param models agentic.ConfigOption.Option[]
        --- @return agentic.AgentConfigOptions
        local function offering(models)
            local options = AgentConfigOptions:new(
                function() end,
                function() end
            )
            options:set_options({
                vim.tbl_extend("force", model_option, { options = models }) --[[@as agentic.ConfigOption]],
            })
            return options
        end

        it("returns the model's name and description", function()
            config_options:set_options({ model_option })

            local name, description =
                config_options:model_display("claude-sonnet")

            assert.equal("Sonnet", name)
            assert.equal("Fast model", description)
        end)

        it("takes a Default model's name from its description", function()
            local options = offering({
                {
                    value = "default",
                    name = "Default (recommended)",
                    description = "Opus 4.8 with 1M context window.",
                },
            })

            assert.equal("Opus", (options:model_display("default")))
        end)

        it("falls back to the id for a model never described", function()
            local name, description = config_options:model_display("ghost")

            assert.equal("ghost", name)
            assert.is_nil(description)
        end)

        it("takes a model without description from the fallback", function()
            local child = offering({
                -- The bridge sends a child's model without a description.
                --- @diagnostic disable-next-line: missing-fields
                { value = "default", name = "Default (recommended)" },
            })
            local root = offering({
                {
                    value = "default",
                    name = "Default (recommended)",
                    description = "Opus 4.8 with 1M context window.",
                },
            })

            local name, description = child:model_display("default", root)

            assert.equal("Opus", name)
            assert.equal("Opus 4.8 with 1M context window.", description)
        end)

        it("keeps its own entry when it has a description", function()
            local child = offering({
                { value = "m", name = "Own", description = "own" },
            })
            local root = offering({
                { value = "m", name = "Root", description = "root" },
            })

            local name, description = child:model_display("m", root)

            assert.equal("Own", name)
            assert.equal("own", description)
        end)
    end)

    describe("model_title", function()
        it("adds the thought level of the current model", function()
            config_options:set_options({ model_option, thought_option })

            assert.equal(
                "Label · claude-sonnet · Thought Level: Normal",
                config_options:model_title("Label", "claude-sonnet")
            )
        end)

        it("omits the thought level of a model not current", function()
            config_options:set_options({ model_option, thought_option })

            assert.equal(
                "Label · other",
                config_options:model_title("Label", "other")
            )
        end)
    end)

    describe("show_thought_level_selector", function()
        --- @type TestStub
        local select_stub

        --- @type agentic.ConfigOption
        local effort_option = {
            id = "effort",
            category = "thought_level",
            currentValue = "high",
            description = "Effort level",
            name = "Effort",
            options = {
                { value = "low", name = "Low", description = "" },
                { value = "high", name = "High", description = "" },
            },
        }

        before_each(function()
            select_stub = spy.stub(vim.ui, "select")
        end)

        after_each(function()
            select_stub:revert()
        end)

        it("shows the levels and calls back with as_notice", function()
            config_options:set_options({ effort_option })
            local handler = spy.new(function() end)
            select_stub:invokes(function(items, opts, on_choice)
                assert.equal(2, #items)
                assert.equal("Select Effort:", opts.prompt)
                on_choice(items[1])
            end)

            local shown = config_options:show_thought_level_selector(
                handler --[[@as fun(value: string, opts: agentic.AgentConfigOptions.ChangeOpts|nil): any]]
            )

            assert.is_true(shown)
            assert.spy(handler).was.called_with("low", { as_notice = true })
        end)

        it("does not call back on the current value or a cancel", function()
            config_options:set_options({ effort_option })
            local handler = spy.new(function() end)
            -- `false` stands for a cancel, which picks nil.
            for _, pick in ipairs({ 2, false }) do
                select_stub:invokes(function(items, _opts, on_choice)
                    on_choice(pick and items[pick] or nil)
                end)

                config_options:show_thought_level_selector(
                    handler --[[@as fun(value: string, opts: agentic.AgentConfigOptions.ChangeOpts|nil): any]]
                )
            end

            assert.spy(handler).was.called(0)
        end)

        it("warns without a thought level option", function()
            local Logger = require("agentic.utils.logger")
            local notify_stub = spy.stub(Logger, "notify")
            MiniTest.finally(function()
                notify_stub:revert()
            end)
            config_options:set_options({ model_option })

            assert.is_false(
                config_options:show_thought_level_selector(function() end)
            )
            assert.stub(select_stub).was.called(0)
            assert.stub(notify_stub).was.called(1)
            assert.equal(vim.log.levels.WARN, notify_stub.calls[1][2])
        end)
    end)

    describe("show_model_selector", function()
        --- @type TestStub
        local select_stub

        before_each(function()
            config_options:set_options({ model_option })
            select_stub = spy.stub(vim.ui, "select")
        end)

        after_each(function()
            select_stub:revert()
        end)

        it("opens vim.ui.select with model options", function()
            local shown = config_options:show_model_selector(function() end)

            assert.is_true(shown)
            assert.stub(select_stub).was.called(1)
        end)

        it(
            "calls handler with the selected model, flagged as a notice",
            function()
                local handler = spy.new(function() end)
                --- Add a second model so selection differs from current
                local multi_model = vim.tbl_extend("force", model_option, {
                    options = {
                        {
                            value = "claude-sonnet",
                            name = "Sonnet",
                            description = "Fast",
                        },
                        {
                            value = "claude-opus",
                            name = "Opus",
                            description = "Smart",
                        },
                    },
                }) --[[@as agentic.ConfigOption]]
                config_options:set_options({ multi_model })

                select_stub:invokes(function(items, _opts, on_choice)
                    on_choice(items[2])
                end)

                config_options:show_model_selector(
                    handler --[[@as agentic.AgentConfigOptions.OnChange]]
                )

                assert
                    .spy(handler).was
                    .called_with("claude-opus", { as_notice = true })
            end
        )

        it(
            "queues pending select and notifies when no model options exist",
            function()
                local Logger = require("agentic.utils.logger")
                local notify_stub = spy.stub(Logger, "notify")

                local fresh = AgentConfigOptions:new(
                    function() end,
                    function() end
                )

                assert.is_false(fresh:show_model_selector(function() end))
                assert.stub(select_stub).was.called(0)
                assert.stub(notify_stub).was.called(1)
                assert.truthy(string.find(notify_stub.calls[1][1], "Waiting"))
                assert.equal(vim.log.levels.INFO, notify_stub.calls[1][2])

                notify_stub:revert()
            end
        )
    end)

    describe("pending model select", function()
        --- @type TestStub
        local select_stub
        --- @type TestStub
        local schedule_stub
        --- @type TestStub
        local notify_stub

        before_each(function()
            select_stub = spy.stub(vim.ui, "select")
            schedule_stub = spy.stub(vim, "schedule")
            schedule_stub:invokes(function(fn)
                fn()
            end)
            local Logger = require("agentic.utils.logger")
            notify_stub = spy.stub(Logger, "notify")
        end)

        after_each(function()
            select_stub:revert()
            schedule_stub:revert()
            notify_stub:revert()
        end)

        it("shows model selector when set_options delivers models", function()
            local fresh = AgentConfigOptions:new(function() end, function() end)

            -- Trigger pending before models arrive
            fresh:show_model_selector(function() end)
            assert.stub(select_stub).was.called(0)

            -- Deliver models via set_options
            fresh:set_options({ model_option })

            -- Pending flush should have opened the selector
            assert.stub(select_stub).was.called(1)
        end)

        it("clear() prevents pending select from firing", function()
            -- Trigger pending, then clear, then deliver models
            config_options:show_model_selector(function() end)
            config_options:clear()
            config_options:set_options({ model_option })

            -- No selector should have opened
            assert.stub(select_stub).was.called(0)
        end)

        it("does not show selector on set_options when not pending", function()
            config_options:set_options({ model_option })
            assert.stub(select_stub).was.called(0)
        end)
    end)

    describe("clear", function()
        it("resets all fields", function()
            config_options:set_options({
                model_option,
                thought_option,
            })

            config_options:clear()

            assert.is_nil(config_options.model)
            assert.is_nil(config_options.thought_level)
        end)
    end)
end)
