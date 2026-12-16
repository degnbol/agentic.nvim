local MiniTest = require("mini.test")
local assert = require("tests.helpers.assert")
local spy = require("tests.helpers.spy")

describe("tool_call_diff", function()
    --- @type agentic.ui.ToolCallDiff
    local ToolCallDiff
    --- @type agentic.utils.FileSystem
    local FileSystem

    local read_stub
    local path_stub

    before_each(function()
        FileSystem = require("agentic.utils.file_system")
        ToolCallDiff = require("agentic.ui.tool_call_diff")

        read_stub = spy.stub(FileSystem, "read_from_buffer_or_disk")
        path_stub = spy.stub(FileSystem, "to_absolute_path")
        path_stub:invokes(function(path)
            return path
        end)
    end)

    after_each(function()
        read_stub:revert()
        path_stub:revert()
    end)

    --- @param old_lines string[]
    --- @param new_lines string[]
    --- @param old_start integer|nil
    --- @param new_start integer|nil
    --- @return agentic.utils.UnifiedDiff.Hunk
    local function hunk(old_lines, new_lines, old_start, new_start)
        return {
            old_lines = old_lines,
            new_lines = new_lines,
            old_start = old_start,
            new_start = new_start,
        }
    end

    --- `{ start_line, end_line, new_start }` of each block.
    --- @param blocks agentic.ui.ToolCallDiff.DiffBlock[]
    --- @return integer[][]
    local function lines_of(blocks)
        return vim.tbl_map(function(block)
            return { block.start_line, block.end_line, block.new_start }
        end, blocks)
    end

    describe("positioned_blocks", function()
        it("places a change on a hunk's last line at that line", function()
            local blocks = ToolCallDiff.positioned_blocks({
                hunk({ "j", "k" }, { "j" }, 10, 11),
                hunk({ "a", "b" }, { "a", "b", "c" }, 20, 20),
            })

            assert.same({ { 11, 11, 12 }, { 22, 21, 22 } }, lines_of(blocks))
        end)

        it("places each hunk's changed lines at its starts", function()
            local blocks = ToolCallDiff.positioned_blocks({
                hunk({ "a", "b", "c" }, { "a", "B", "c" }, 4, 4),
                hunk({ "x", "y", "z" }, { "x", "z" }, 20, 20),
                hunk({ "p", "r" }, { "p", "q", "r" }, 30, 29),
            })

            -- A removed row's new_start is the line after it; an added row's
            -- start_line is the line it goes before.
            assert.same(
                { { 5, 5, 5 }, { 21, 21, 21 }, { 31, 30, 30 } },
                lines_of(blocks)
            )
        end)
    end)

    describe("pre_edit_lines", function()
        it(
            "splices the old lines back into a file that holds the new",
            function()
                assert.same(
                    { "a", "x", "b", "c", "y" },
                    ToolCallDiff.pre_edit_lines(
                        { "a", "X", "X2", "b", "c", "Y" },
                        {
                            hunk({ "x" }, { "X", "X2" }, 2, 2),
                            hunk({ "y" }, { "Y" }, 5, 6),
                        },
                        true
                    )
                )
            end
        )

        it("checks the new side first for an applied edit", function()
            -- An append: the old side is a prefix of the new, so the
            -- applied file also holds the old side at its start.
            local hunks = { hunk({ "a" }, { "a", "b" }, 1, 1) }
            assert.same(
                { "a", "c" },
                ToolCallDiff.pre_edit_lines({ "a", "b", "c" }, hunks, true)
            )
            assert.same(
                { "a", "b", "c" },
                ToolCallDiff.pre_edit_lines({ "a", "b", "c" }, hunks, false)
            )
        end)

        it("is nil when the file holds neither side at the starts", function()
            assert.is_nil(ToolCallDiff.pre_edit_lines({ "a", "x" }, {
                hunk({ "x" }, { "y" }, 1, 1),
            }, true))
        end)
    end)

    describe("diff_blocks of positioned hunks", function()
        local disk_stub

        before_each(function()
            disk_stub = spy.stub(FileSystem, "read_from_disk")
        end)

        after_each(function()
            disk_stub:revert()
        end)

        it("keeps the starts when the file holds neither side", function()
            read_stub:returns({ "unrelated" })

            local blocks, source_lines = ToolCallDiff.diff_blocks(
                { hunk({ "x" }, { "y" }, 6, 7) },
                "/f.lua",
                true
            )

            assert.same({ { 6, 6, 7 } }, lines_of(blocks))
            assert.is_true(blocks[1].unmatched)
            assert.same({}, source_lines)
        end)

        it("finds a replayed hunk whose text moved for context", function()
            -- A later edit put three lines above the hunk.
            read_stub:returns({ "p", "q", "r", "s", "x = 2", "t" })

            local blocks, source_lines = ToolCallDiff.diff_blocks(
                { hunk({ "s", "x = 1" }, { "s", "x = 2" }, 1, 1) },
                "/f.lua",
                true
            )

            assert.same({ "p", "q", "r", "s", "x = 1", "t" }, source_lines)
            assert.same({ { 5, 5, 5 } }, lines_of(blocks))
            assert.is_nil(blocks[1].unmatched)
        end)

        it("gives an applied append its pre-edit file", function()
            read_stub:returns({ "a", "b", "c" })

            local blocks, source_lines = ToolCallDiff.diff_blocks(
                { hunk({ "a" }, { "a", "b" }, 1, 1) },
                "/f.lua",
                true
            )

            assert.same({ "a", "c" }, source_lines)
            assert.same({ { 2, 1, 2 } }, lines_of(blocks))
        end)
    end)

    describe("diff_blocks", function()
        it("creates new file block when the old side is empty", function()
            read_stub:returns(nil)

            local blocks = ToolCallDiff.diff_blocks(
                { hunk({}, { "line1", "line2", "line3" }) },
                "/new_file.lua",
                false
            )

            assert.equal(1, #blocks)
            assert.equal(1, blocks[1].start_line)
            assert.equal(0, blocks[1].end_line)
            assert.equal(0, #blocks[1].old_lines)
            assert.equal(3, #blocks[1].new_lines)
        end)

        it(
            "returns empty blocks when both old and new are empty (Write tool initial call)",
            function()
                read_stub:returns(nil)

                local blocks = ToolCallDiff.diff_blocks(
                    { hunk({}, {}) },
                    "/new_file.md",
                    false
                )
                assert.equal(0, #blocks)
            end
        )

        it(
            "treats an empty old side as full file replacement when file exists",
            function()
                local file_content = {
                    "import { useQueryClient } from '@tanstack/react-query';",
                    "",
                    "import { useAuthState } from '@org/auth/react';",
                }
                read_stub:returns(file_content)

                local new_content = {
                    "import type { QueryClient } from '@tanstack/react-query';",
                    "import { useQueryClient } from '@tanstack/react-query';",
                    "",
                    "import { useAuthState } from '@org/auth/react';",
                }

                local blocks = ToolCallDiff.diff_blocks(
                    { hunk({}, new_content) },
                    "/test.tsx",
                    false
                )

                assert.is_true(#blocks > 0)
                assert.equal(1, blocks[1].start_line)
            end
        )

        it(
            "strips trailing empty string from adapter vim.split of \\n-terminated ACP text",
            function()
                local file_lines = { "line 1." }
                read_stub:returns(file_lines)

                local blocks = ToolCallDiff.diff_blocks(
                    { hunk({ "line 1.", "" }, { "line 1.", "line 2.", "" }) },
                    "/test.md",
                    false
                )

                assert.equal(1, #blocks)
                assert.same({}, blocks[1].old_lines)
                assert.same({ "line 2." }, blocks[1].new_lines)
                assert.equal(2, blocks[1].start_line)
            end
        )

        it("handles single line modification via substring match", function()
            local file_lines = {
                "const x = 1;",
                "const y = 2;",
                "const z = 3;",
            }
            read_stub:returns(file_lines)

            local blocks = ToolCallDiff.diff_blocks(
                { hunk({ "const y = 2;" }, { "const y = 42;" }) },
                "/test.js",
                false
            )

            assert.equal(1, #blocks)
            assert.equal(2, blocks[1].start_line)
            assert.equal(2, blocks[1].end_line)
            assert.same({ "const y = 2;" }, blocks[1].old_lines)
            assert.same({ "const y = 42;" }, blocks[1].new_lines)
        end)

        it(
            "handles prefix boundary pure deletion with empty new_lines",
            function()
                local file_lines = {
                    "local x = 1",
                    "local y = 2",
                    "local z = 3",
                }
                read_stub:returns(file_lines)

                local blocks = ToolCallDiff.diff_blocks(
                    { hunk({ "local x = 1", "local y" }, {}) },
                    "/test.lua",
                    false
                )

                assert.equal(1, #blocks)
                local block = blocks[1]
                assert.equal(1, block.start_line)
                assert.equal(2, block.end_line)
                assert.same({ "local x = 1", "local y = 2" }, block.old_lines)
                assert.same({}, block.new_lines)
            end
        )

        it("handles partial last line via prefix boundary matching", function()
            local file_lines = {
                "  vi.mocked(generateText).mockResolvedValue(mockResult('corporate text'));",
                "",
                "  const { executeWithPool } = await import('./pool.ts');",
                "  const result = await executeWithPool(pool, { input: 'test' }, 'system');",
            }
            read_stub:returns(file_lines)

            local blocks = ToolCallDiff.diff_blocks({
                hunk({
                    "  vi.mocked(generateText).mockResolvedValue(mockResult('corporate text'));",
                    "",
                    "  const { executeWithPool } = await import('./pool.ts');",
                    "  const result",
                }, {
                    "  vi.mocked(generateText).mockResolvedValue(mockResult('corporate text'));",
                    "",
                    "  const result",
                }),
            }, "/test.ts", false)

            assert.equal(1, #blocks)
            local block = blocks[1]
            assert.equal(3, block.start_line)
            assert.equal(3, block.end_line)
            assert.same(
                { "  const { executeWithPool } = await import('./pool.ts');" },
                block.old_lines
            )
            assert.same({}, block.new_lines)
        end)

        it(
            "returns empty when old_string isn't in the file (caller emits Not-found marker)",
            function()
                local file_lines = { "alpha", "beta", "gamma" }
                read_stub:returns(file_lines)
                local disk_stub = spy.stub(FileSystem, "read_from_disk")
                disk_stub:returns(file_lines)

                local blocks = ToolCallDiff.diff_blocks(
                    { hunk({ "delta" }, { "epsilon" }) },
                    "/test.lua",
                    false
                )

                assert.equal(0, #blocks)

                disk_stub:revert()
            end
        )

        it("returns the buffer content the blocks index into", function()
            local file_lines = { "alpha", "beta", "gamma" }
            read_stub:returns(file_lines)

            local blocks, source_lines = ToolCallDiff.diff_blocks(
                { hunk({ "beta" }, { "delta" }) },
                "/test.lua",
                false
            )

            assert.equal(1, #blocks)
            assert.same(file_lines, source_lines)
            assert.same(
                blocks[1].old_lines,
                { source_lines[blocks[1].start_line] }
            )
        end)

        it("returns the disk content when the disk retry matched", function()
            -- Buffer lags disk: only the fresh disk content holds old_text.
            read_stub:returns({ "stale" })
            local disk_lines = { "alpha", "beta", "gamma" }
            local disk_stub = spy.stub(FileSystem, "read_from_disk")
            disk_stub:returns(disk_lines)

            local blocks, source_lines = ToolCallDiff.diff_blocks(
                { hunk({ "beta" }, { "delta" }) },
                "/test.lua",
                false
            )

            assert.equal(1, #blocks)
            assert.same(disk_lines, source_lines)
            assert.equal(2, blocks[1].start_line)
            assert.equal("beta", source_lines[blocks[1].start_line])

            disk_stub:revert()
        end)

        it("rebuilds the pre-edit file when the file holds the edit", function()
            local file_lines = { "a", "x = 1", "y = 3", "z" }
            read_stub:returns(file_lines)
            local disk_stub = spy.stub(FileSystem, "read_from_disk")
            disk_stub:returns(file_lines)

            local blocks, source_lines = ToolCallDiff.diff_blocks(
                { hunk({ "x = 1", "y = 2" }, { "x = 1", "y = 3" }) },
                "/test.py",
                true
            )

            assert.same({ "a", "x = 1", "y = 2", "z" }, source_lines)
            assert.equal(1, #blocks)
            assert.equal(3, blocks[1].start_line)
            assert.same({ "y = 2" }, blocks[1].old_lines)
            assert.same({ "y = 3" }, blocks[1].new_lines)

            disk_stub:revert()
        end)

        it("gives each hunk its post-edit line", function()
            read_stub:returns({ "x", "a", "b" })

            local blocks = ToolCallDiff.diff_blocks({
                hunk({ "b" }, { "B" }),
                hunk({ "x" }, { "y1", "y2" }),
            }, "/test.lua", false)

            assert.same({ { 1, 1, 1 }, { 3, 3, 4 } }, lines_of(blocks))
        end)

        it("does not place two hunks at one place", function()
            -- A failed edit's arguments: its oldText is not unique.
            read_stub:returns({ "foo", "bar", "foo" })
            local disk_stub = spy.stub(FileSystem, "read_from_disk")
            MiniTest.finally(function()
                disk_stub:revert()
            end)

            local blocks = ToolCallDiff.diff_blocks({
                hunk({ "foo" }, { "x" }),
                hunk({ "foo" }, { "y" }),
            }, "/test.lua", false)

            assert.same({}, blocks)
        end)

        it("rebuilds the pre-edit file around every applied hunk", function()
            read_stub:returns({ "A", "m", "B" })
            local disk_stub = spy.stub(FileSystem, "read_from_disk")
            MiniTest.finally(function()
                disk_stub:revert()
            end)

            local blocks, source_lines = ToolCallDiff.diff_blocks({
                hunk({ "a" }, { "A" }),
                hunk({ "b" }, { "B" }),
            }, "/test.lua", true)

            assert.same({ "a", "m", "b" }, source_lines)
            assert.same({ { 1, 1, 1 }, { 3, 3, 3 } }, lines_of(blocks))
        end)

        it("returns empty source lines for a created file", function()
            read_stub:returns(nil)

            local _, source_lines = ToolCallDiff.diff_blocks(
                { hunk({}, { "line1" }) },
                "/new_file.lua",
                false
            )

            assert.same({}, source_lines)
        end)
    end)

    describe("filter_unchanged_lines", function()
        it("filters unchanged lines and preserves indices", function()
            local old_lines = {
                "line1",
                "old2",
                "line3",
                "line4",
                "old5",
            }
            local new_lines = {
                "line1",
                "new2",
                "line3",
                "line4",
                "new5",
            }

            local filtered =
                ToolCallDiff.filter_unchanged_lines(old_lines, new_lines)

            assert.same({ "old2", "old5" }, filtered.old_lines)
            assert.same({ "new2", "new5" }, filtered.new_lines)
            assert.equal(2, #filtered.pairs)
            assert.equal(2, filtered.pairs[1].old_idx)
            assert.equal(5, filtered.pairs[2].old_idx)
        end)

        it("handles pure insertions (empty old)", function()
            local filtered = ToolCallDiff.filter_unchanged_lines(
                {},
                { "new1", "new2" }
            )

            assert.equal(0, #filtered.old_lines)
            assert.same({ "new1", "new2" }, filtered.new_lines)
            assert.equal(2, #filtered.pairs)
            assert.is_nil(filtered.pairs[1].old_line)
        end)

        it("handles pure deletions (empty new)", function()
            local filtered = ToolCallDiff.filter_unchanged_lines(
                { "old1", "old2" },
                {}
            )

            assert.same({ "old1", "old2" }, filtered.old_lines)
            assert.equal(0, #filtered.new_lines)
            assert.equal(2, #filtered.pairs)
            assert.is_nil(filtered.pairs[1].new_line)
        end)

        it("returns empty when all lines unchanged", function()
            local filtered = ToolCallDiff.filter_unchanged_lines(
                { "line1", "line2" },
                { "line1", "line2" }
            )

            assert.equal(0, #filtered.old_lines)
            assert.equal(0, #filtered.new_lines)
            assert.equal(0, #filtered.pairs)
        end)

        it("handles insertion with unchanged context line", function()
            local filtered = ToolCallDiff.filter_unchanged_lines(
                { "ignore-scripts=false" },
                { "ignore-scripts=false", "test=true" }
            )

            assert.equal(0, #filtered.old_lines)
            assert.same({ "test=true" }, filtered.new_lines)
            assert.equal(1, #filtered.pairs)
            assert.is_nil(filtered.pairs[1].old_line)
            assert.equal("test=true", filtered.pairs[1].new_line)
        end)
    end)

    describe("unapply", function()
        it(
            "puts each hunk's old lines back where the file holds its new",
            function()
                local blocks, pre_edit_lines = ToolCallDiff.unapply(
                    { "a", "M", "b", "N", "c" },
                    { hunk({ "p" }, { "N" }), hunk({ "o1", "o2" }, { "M" }) }
                )

                assert.same({ "a", "o1", "o2", "b", "p", "c" }, pre_edit_lines)
                assert.same(
                    { { 2, 3, 2 }, { 5, 5, 4 } },
                    lines_of(
                        blocks --[[@as agentic.ui.ToolCallDiff.DiffBlock[] ]]
                    )
                )
            end
        )

        it("returns nil when an unpositioned new side occurs twice", function()
            local blocks, pre_edit_lines = ToolCallDiff.unapply(
                { "N", "b", "N" },
                { hunk({ "o" }, { "N" }) }
            )

            assert.is_nil(blocks)
            assert.is_nil(pre_edit_lines)
        end)

        it("takes the place nearest the start among several", function()
            local blocks = ToolCallDiff.unapply(
                { "N", "b", "c", "N" },
                { hunk({ "o" }, { "N" }, 3, 3) }
            )

            assert.same(
                { { 4, 4, 4 } },
                lines_of(blocks --[[@as agentic.ui.ToolCallDiff.DiffBlock[] ]])
            )
        end)
    end)

    describe("minimize_diff_blocks", function()
        it("filters unchanged blocks (single and multi-line)", function()
            local single = {
                {
                    start_line = 1,
                    end_line = 1,
                    new_start = 1,
                    old_lines = { "same" },
                    new_lines = { "same" },
                },
            }
            local multi = {
                {
                    start_line = 1,
                    end_line = 3,
                    new_start = 1,
                    old_lines = { "a", "b", "c" },
                    new_lines = { "a", "b", "c" },
                },
            }

            assert.equal(0, #ToolCallDiff.minimize_diff_blocks(single))
            assert.equal(0, #ToolCallDiff.minimize_diff_blocks(multi))
        end)

        it("keeps changed single-line block as-is", function()
            local diff_blocks = {
                {
                    start_line = 1,
                    end_line = 1,
                    new_start = 1,
                    old_lines = { "old" },
                    new_lines = { "new" },
                },
            }

            local minimized = ToolCallDiff.minimize_diff_blocks(diff_blocks)
            assert.equal(1, #minimized)
            assert.same({ "old" }, minimized[1].old_lines)
            assert.same({ "new" }, minimized[1].new_lines)
        end)

        it(
            "reduces an insertion after an unchanged line to the insertion",
            function()
                local diff_blocks = {
                    {
                        start_line = 5,
                        end_line = 5,
                        new_start = 5,
                        old_lines = { "ignore-scripts=false" },
                        new_lines = { "ignore-scripts=false", "test=true" },
                    },
                }

                local minimized = ToolCallDiff.minimize_diff_blocks(diff_blocks)

                assert.same({ { 6, 5, 6 } }, lines_of(minimized))
                assert.same({}, minimized[1].old_lines)
                assert.same({ "test=true" }, minimized[1].new_lines)
            end
        )

        it("extracts only changed lines from multi-line block", function()
            local diff_blocks = {
                {
                    start_line = 1,
                    end_line = 4,
                    new_start = 1,
                    old_lines = { "a", "old2", "c", "old4" },
                    new_lines = { "a", "new2", "c", "new4" },
                },
            }

            local minimized = ToolCallDiff.minimize_diff_blocks(diff_blocks)

            assert.equal(2, #minimized)
            assert.equal(2, minimized[1].new_start)
            assert.equal(4, minimized[2].new_start)
            assert.same({ "old2" }, minimized[1].old_lines)
            assert.same({ "new2" }, minimized[1].new_lines)
            assert.same({ "old4" }, minimized[2].old_lines)
            assert.same({ "new4" }, minimized[2].new_lines)
        end)

        it("handles pure insertion and pure deletion", function()
            local insertion = {
                {
                    start_line = 2,
                    end_line = 2,
                    new_start = 2,
                    old_lines = {},
                    new_lines = { "new line" },
                },
            }
            local deletion = {
                {
                    start_line = 1,
                    end_line = 1,
                    new_start = 1,
                    old_lines = { "deleted" },
                    new_lines = {},
                },
            }

            local min_ins = ToolCallDiff.minimize_diff_blocks(insertion)
            assert.equal(1, #min_ins)
            assert.equal(0, #min_ins[1].old_lines)
            assert.same({ "new line" }, min_ins[1].new_lines)

            local min_del = ToolCallDiff.minimize_diff_blocks(deletion)
            assert.equal(1, #min_del)
            assert.same({ "deleted" }, min_del[1].old_lines)
            assert.equal(0, #min_del[1].new_lines)
        end)
    end)
end)
