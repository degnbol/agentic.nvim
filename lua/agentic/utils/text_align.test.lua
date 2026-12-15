local TextAlign = require("agentic.utils.text_align")
local assert = require("tests.helpers.assert")

describe("agentic.utils.TextAlign", function()
    describe("map_ranges", function()
        it("maps each range of equal texts onto itself", function()
            assert.same(
                { { 6, 10 }, { 0, 10 } },
                TextAlign.map_ranges(
                    "ls && rm x",
                    "ls && rm x",
                    { { 6, 10 }, { 0, 10 } }
                )
            )
        end)

        it("maps across an inserted newline and indent", function()
            assert.same(
                { { 8, 12 }, { 0, 5 }, { 0, 12 } },
                TextAlign.map_ranges(
                    "ls && rm x",
                    "ls &&\n  rm x",
                    { { 6, 10 }, { 0, 5 }, { 0, 10 } }
                )
            )
        end)

        it("maps across a deleted `;`", function()
            assert.same(
                { { 3, 6 }, { 0, 2 } },
                TextAlign.map_ranges(
                    "ls;\npwd",
                    "ls\npwd",
                    { { 4, 7 }, { 0, 3 } }
                )
            )
        end)

        it(
            "keeps a range that ends at a `;` that became a line break on its row",
            function()
                assert.same(
                    { { 0, 2 }, { 5, 8 } },
                    TextAlign.map_ranges(
                        "ls; pwd",
                        "ls\n  pwd",
                        { { 0, 3 }, { 4, 7 } }
                    )
                )
            end
        )

        it("gives a range of dropped bytes one cell", function()
            -- The next cell is a line break, so the cell before it.
            assert.same(
                { { 1, 2 } },
                TextAlign.map_ranges("ls;\npwd", "ls\npwd", { { 2, 3 } })
            )
            assert.same(
                { { 1, 2 } },
                TextAlign.map_ranges("aXb", "ab", { { 1, 2 } })
            )
        end)

        it("gives an empty range one cell", function()
            assert.same(
                { { 1, 2 } },
                TextAlign.map_ranges("abc", "abc", { { 1, 1 } })
            )
        end)

        it("clamps a range to the source", function()
            assert.same(
                { { 0, 3 }, { 2, 3 } },
                TextAlign.map_ranges("abc", "abc", { { -2, 10 }, { 7, 9 } })
            )
        end)

        it("maps across pure insert and delete hunks", function()
            assert.same(
                { { 0, 3 } },
                TextAlign.map_ranges("ab", "aXb", { { 0, 2 } })
            )
            assert.same(
                { { 0, 2 } },
                TextAlign.map_ranges("aXb", "ab", { { 0, 3 } })
            )
        end)

        it(
            "maps multi-byte text by bytes and widens one cell to a character",
            function()
                assert.same(
                    { { 0, 2 }, { 3, 4 } },
                    TextAlign.map_ranges(
                        "é; x",
                        "é\nx",
                        { { 0, 2 }, { 4, 5 } }
                    )
                )
                assert.same(
                    { { 1, 3 } },
                    TextAlign.map_ranges("a;é", "aé", { { 1, 2 } })
                )
            end
        )
    end)
end)
