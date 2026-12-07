local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

describe("agentic.SessionResumeSnacks", function()
    local SessionResume = require("agentic.session_resume")
    local SessionResumeSnacks = require("agentic.session_resume_snacks")

    --- @type TestStub
    local delete_each_stub
    --- @type TestStub
    local show_picker_stub
    --- The options the last `Snacks.picker.pick` call got.
    --- @type table|nil
    local pick_opts
    local original_snacks = package.loaded.snacks

    --- A fake snacks picker whose selection is `selected`.
    --- @param selected table[]
    local function fake_picker(selected)
        return {
            selected = function()
                return selected
            end,
            refresh = spy.new(function() end),
            close = spy.new(function() end),
        }
    end

    --- @return agentic.SessionResume.PickerItem[]
    local function make_items()
        return SessionResume.build_items({
            {
                id = "a",
                path = "/a",
                cwd = "/p",
                first_message = "A",
                modified = 2,
                agent_task = false,
            },
            {
                id = "b",
                path = "/b",
                cwd = "/p",
                first_message = "B",
                modified = 1,
                agent_task = false,
            },
        })
    end

    before_each(function()
        pick_opts = nil
        package.loaded.snacks = {
            picker = {
                pick = function(opts)
                    pick_opts = opts
                end,
            },
        }
        delete_each_stub = spy.stub(SessionResume, "delete_each")
        show_picker_stub = spy.stub(SessionResume, "show_picker")
    end)

    after_each(function()
        package.loaded.snacks = original_snacks
        delete_each_stub:revert()
        show_picker_stub:revert()
    end)

    it("drops the deleted rows from the list it shows", function()
        local items = make_items()
        SessionResumeSnacks.show(items, function() end, { scope = "local" })
        --- @cast pick_opts table
        local rows = pick_opts.finder()
        delete_each_stub:returns({ a = true })
        local picker = fake_picker({ rows[1], rows[2] })

        pick_opts.actions.agentic_session_delete(picker)

        assert.same(
            { "a", "b" },
            vim.tbl_map(function(item)
                return item.id
            end, delete_each_stub.calls[1][1])
        )
        assert.same(
            { items[1].display },
            vim.tbl_map(function(row)
                return row.text
            end, pick_opts.finder())
        )
        assert.equal(1, picker.refresh.call_count)
    end)

    it("deletes nothing on an empty list", function()
        SessionResumeSnacks.show({}, function() end, { scope = "local" })

        --- @cast pick_opts table
        pick_opts.actions.agentic_session_delete(fake_picker({}))

        assert.spy(delete_each_stub).was.called(0)
    end)

    it("closes, then gives the pick", function()
        local items = make_items()
        local picked = spy.new(function() end)
        SessionResumeSnacks.show(items, picked, { scope = "local" })
        --- @cast pick_opts table
        local picker = fake_picker({})

        pick_opts.confirm(picker, pick_opts.finder()[2])

        assert.equal(1, picker.close.call_count)
        assert.equal("b", picked.calls[1][1].id)
    end)

    it("opens again in the other scope", function()
        SessionResumeSnacks.show(
            {},
            function() end,
            { scope = "all", marked_id = "m" }
        )
        --- @cast pick_opts table

        pick_opts.actions.agentic_session_scope(fake_picker({}))

        local opts = show_picker_stub.calls[1][1]
        assert.equal("local", opts.scope)
        assert.equal("m", opts.marked_id)
    end)
end)
