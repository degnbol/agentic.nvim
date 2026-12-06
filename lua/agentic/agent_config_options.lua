local BufHelpers = require("agentic.utils.buf_helpers")
local Config = require("agentic.config")
local Logger = require("agentic.utils.logger")

--- How a model or thought level change should be reported to the user.
--- @class agentic.AgentConfigOptions.ChangeOpts
--- @field as_notice? boolean The user picked this value, so announce it as a command notice

--- @alias agentic.AgentConfigOptions.OnChange fun(value: string, opts: agentic.AgentConfigOptions.ChangeOpts|nil)

--- @class agentic.AgentConfigOptions
--- @field model? agentic.ConfigOption
--- @field thought_level? agentic.ConfigOption
--- @field _pending_model_select boolean
--- @field _pending_initial_model? string model id to apply once options arrive
--- @field _set_model_callback agentic.AgentConfigOptions.OnChange
--- @field _set_thought_level_callback agentic.AgentConfigOptions.OnChange
local AgentConfigOptions = {}
AgentConfigOptions.__index = AgentConfigOptions

--- @param set_model_callback agentic.AgentConfigOptions.OnChange
--- @param set_thought_level_callback agentic.AgentConfigOptions.OnChange
--- @return agentic.AgentConfigOptions
function AgentConfigOptions:new(set_model_callback, set_thought_level_callback)
    self = setmetatable({
        model = nil,
        thought_level = nil,
        _pending_model_select = false,
        _pending_initial_model = nil,
        _set_model_callback = set_model_callback,
        _set_thought_level_callback = set_thought_level_callback,
    }, self)

    return self
end

--- Bind the model and thought level selector maps on a buffer.
--- @param bufnr integer
function AgentConfigOptions:bind_keymaps(bufnr)
    BufHelpers.multi_keymap_set(
        Config.keymaps.widget.switch_model,
        bufnr,
        function()
            self:show_model_selector(self._set_model_callback)
        end,
        { desc = "Agentic: Select Model" }
    )

    BufHelpers.multi_keymap_set(
        Config.keymaps.widget.switch_thought_level,
        bufnr,
        function()
            self:show_thought_level_selector(self._set_thought_level_callback)
        end,
        { desc = "Agentic: Select Thought Level" }
    )
end

function AgentConfigOptions:clear()
    self.model = nil
    self.thought_level = nil
    self._pending_model_select = false
    self._pending_initial_model = nil
end

--- @param configOptions agentic.ConfigOption[]|nil
function AgentConfigOptions:set_options(configOptions)
    local was_pending = self._pending_model_select
    local pending_initial = self._pending_initial_model
    self:clear()

    if not configOptions then
        self._pending_initial_model = pending_initial
        return
    end

    for _i, option in ipairs(configOptions) do
        if option.category == "model" then
            self.model = option
        elseif option.category == "thought_level" then
            self.thought_level = option
        else
            Logger.debug("Unknown config option", option)
        end
    end

    if was_pending then
        self:_flush_pending_model_select()
    end

    if pending_initial then
        self._pending_initial_model = pending_initial
        self:_flush_pending_initial_model()
    end
end

--- The model the session runs: the `model` config option's value.
--- @return string|nil model_id
function AgentConfigOptions:current_model_id()
    return self.model and self.model.currentValue
end

--- The thought level the session runs at: the `thought_level` config
--- option's value.
--- @return string|nil level
function AgentConfigOptions:current_thought_level()
    return self.thought_level and self.thought_level.currentValue
end

--- Whether the provider offers a model.
--- @param model_id string
--- @return boolean
function AgentConfigOptions:has_model(model_id)
    return self:get_model(model_id) ~= nil
end

--- Queue a model id to apply once configOptions become available, or apply
--- it now if it already is.
--- @param model_id string
function AgentConfigOptions:set_pending_initial_model(model_id)
    self._pending_initial_model = model_id
    if self:has_model(model_id) then
        self:_flush_pending_initial_model()
    end
end

--- Apply a queued initial model if it's now available.
function AgentConfigOptions:_flush_pending_initial_model()
    local model_id = self._pending_initial_model
    if not model_id then
        return
    end

    if self:current_model_id() == model_id then
        self._pending_initial_model = nil
        return
    end

    if not self:has_model(model_id) then
        return
    end

    self._pending_initial_model = nil
    self._set_model_callback(model_id)
end

--- @param target agentic.ConfigOption|nil
--- @param value string
--- @return agentic.ConfigOption.Option|nil
local function getter(target, value)
    if not target or not target.options or #target.options == 0 then
        return nil
    end

    for _, option in ipairs(target.options) do
        if option.value == value then
            return option
        end
    end

    return nil
end

--- @param model_value string
--- @return agentic.ConfigOption.Option|nil
function AgentConfigOptions:get_model(model_value)
    return getter(self.model, model_value)
end

--- @param model_value string
--- @return string|nil model_name
function AgentConfigOptions:get_model_name(model_value)
    local model = self:get_model(model_value)
    return model and model.name
end

--- How a model id reads to a human: its display name and description. Falls
--- back to `fallback`'s entry when this one is missing or has no description,
--- then to the id. A `Default…` name gives way to the description's first word, the
--- model it stands for.
--- @param model_id string
--- @param fallback agentic.AgentConfigOptions|nil
--- @return string name
--- @return string|nil description
function AgentConfigOptions:model_display(model_id, fallback)
    local model = self:get_model(model_id)
    if fallback and not (model and model.description) then
        model = fallback:get_model(model_id) or model
    end
    local name = model and model.name or model_id
    local description = model and model.description

    if name:find("^Default") and description then
        name = description:match("^(%S+)") or name
    end

    return name, description
end

--- `label`, `model_id` and, for the current model, its thought level, joined
--- by ` · `. The provider reports no thought level for other models.
--- @param label string
--- @param model_id string
--- @return string title
function AgentConfigOptions:model_title(label, model_id)
    local parts = { label, model_id }
    local thought_label = model_id == self:current_model_id()
        and self:current_thought_level_label()
    if thought_label then
        table.insert(parts, thought_label)
    end
    return table.concat(parts, " · ")
end

--- The thought level the session runs at, as `<option name>: <level name>`.
--- @return string|nil label Nil without a thought level option, or when its
---   current value is not among its options
function AgentConfigOptions:current_thought_level_label()
    local level = self.thought_level
    if not level then
        return nil
    end
    local option = getter(level, level.currentValue)
    return option and (level.name .. ": " .. option.name)
end

--- Pick a model interactively. Every selection made here is a user switch, so
--- the callback is told to render it as such — the queued-initial-model path
--- calls the same callback without that flag.
--- @param handle_model_change agentic.AgentConfigOptions.OnChange
--- @return boolean shown
function AgentConfigOptions:show_model_selector(handle_model_change)
    local shown = self:_show_selector(
        self.model,
        "Select model to change:",
        function(model_id)
            handle_model_change(model_id, { as_notice = true })
        end
    )

    if shown then
        return true
    end

    self._pending_model_select = true
    Logger.notify(
        "Waiting for session to start...",
        vim.log.levels.INFO,
        { title = "Agentic" }
    )
    return false
end

--- Pick a thought level interactively and pass it on flagged `as_notice`.
--- Notifies instead when the session has no thought level option.
--- @param handle_change agentic.AgentConfigOptions.OnChange
--- @return boolean shown
function AgentConfigOptions:show_thought_level_selector(handle_change)
    local level = self.thought_level
    local shown = level ~= nil
        and self:_show_selector(
            level,
            "Select " .. level.name .. ":",
            function(value)
                handle_change(value, { as_notice = true })
            end
        )

    if not shown then
        Logger.notify(
            "This provider or model has no thought levels",
            vim.log.levels.WARN,
            { title = "Agentic" }
        )
    end

    return shown
end

--- Show the model selector if it was requested before models were available
function AgentConfigOptions:_flush_pending_model_select()
    self._pending_model_select = false
    vim.schedule(function()
        self:show_model_selector(self._set_model_callback)
    end)
end

--- @param target agentic.ConfigOption|nil
--- @param prompt string
--- @param handle_change fun(value: string): any
--- @return boolean shown
function AgentConfigOptions:_show_selector(target, prompt, handle_change)
    if not target or not target.options or #target.options == 0 then
        return false
    end

    vim.ui.select(target.options, {
        prompt = prompt,
        format_item = function(item)
            --- @cast item agentic.ConfigOption.Option -- need to cast because `select` has a Generic, but not for `format_item`
            local prefix = item.value == target.currentValue and "● " or "  "

            if item.description and item.description ~= "" then
                return string.format(
                    "%s%s: %s",
                    prefix,
                    item.name,
                    item.description
                )
            end
            return prefix .. item.name
        end,
    }, function(selected)
        if selected and selected.value ~= target.currentValue then
            handle_change(selected.value)
        end
    end)

    return true
end

return AgentConfigOptions
