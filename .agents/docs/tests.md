---
path: ["**/*.test.lua", "tests/**"]
required: [edit, create, rewrite]
---

# Tests

**Framework:** [mini.test](https://github.com/nvim-mini/mini.test) with
`emulate_busted = true`. `make test` (also `test-verbose`, `test-file FILE=…`).
mini.nvim clones into `deps/` on first run.

Tests are **co-located** with sources: `<module>.test.lua` next to `<module>.lua`.

**Always read these before writing tests** — they document the actual API
surface, including LuaCATS types:

- `tests/helpers/assert.lua` — custom luassert-style API wrapping
  `MiniTest.expect`.
- `tests/helpers/spy.lua` — spy/stub helpers (mini.test ships no equivalent).
- `tests/helpers/child.lua` — child-neovim wrapper.
- `tests/helpers/deferred.lua` — runs `vim.schedule` callbacks on demand.

## Spy/stub API differences from luassert

- No `spy.call(n)` method. Read `spy.calls[n]` directly — each entry is
  `{ arg1, ..., n = arg_count }`.
- Methods called with `:` syntax include `self` as the first arg in `.calls[i]`.
- `called_with` uses `vim.deep_equal` and cannot match function arguments
  (callbacks). Inspect `.calls[i]` manually.
- `returns` and `invokes` are mutually exclusive on the same stub — last one
  wins.
- `reset` clears `.calls`/`.call_count` only, **not** behaviour (`returns`
  / `invokes`).
- Always call `revert` in `after_each`. Failing to revert poisons sibling
  tests in the same file.

## Test isolation: per-file, not per-test

Each test FILE runs in its own neovim process. Cross-file pollution is
impossible. Within a file, tests share the same neovim — `require()` cache,
globals, autocmds, and `vim.schedule` queues carry over.

**Never `vim.wait` in a test.** mini.test queues every case, and the final
quit, on the event loop up front, so a wait runs the later cases inside the
current one and can quit mid-case. The runner fails any case that does not
reach Pass or Fail (`Unfinished case:` on stderr). To let scheduled work
land, capture it with `tests/helpers/deferred.lua` and `drain()` it. Revert
in `after_each`, or with `MiniTest.finally(deferred.revert)` for a capture
inside a case.

Work that needs the real event loop (timers, subprocesses) goes in a
**per-test child neovim**:

```lua
local Child = require("tests.helpers.child")
describe("X", function()
    local child = Child:new()
    before_each(child.setup)
    after_each(child.stop)
end)
```

~50ms per test overhead. See `tests/integration/*` for working examples.

## `package.loaded` nilling

If a test nils a shared module (`package.loaded["agentic.config"] = nil`)
and re-requires it, sibling test files that captured the module at
file-load time hold a stale reference. Save+restore:

```lua
local original = {}
local mods = { "agentic.config", "agentic.other" }
before_each(function()
    for _, m in ipairs(mods) do
        original[m] = package.loaded[m]; package.loaded[m] = nil
    end
end)
after_each(function()
    for _, m in ipairs(mods) do package.loaded[m] = original[m] end
end)
```

## Multi-session tests

`:Agentic` in a new tabpage shows the last active session; a second session
comes from `require("agentic").new_session()`. Any test that touches
session/widget/registry state must verify isolation across sessions —
create two, assert independence, close one, assert no leaks.

## The pi process mock

A test never starts pi: a real pi process can bill model calls and write
credentials to test output. `tests/mocks/pi_process_mock.lua` takes the
place of each pi process, and the real `PiClient` runs. It holds every command until
the test answers it, and the test drives the session with pi's events.
`tests/helpers/child.lua` installs it in each child; a test that makes a
`PiClient` in the test process calls `install()` and `revert()` itself.

## Child process gotchas

- `child.lua_get([[expr]])` auto-prepends `return` — single expression only.
  Multi-line code goes through `child.lua([[…]])`.
- `vim.wait()` errors with E5560 inside `child.lua(...)`. Use `vim.uv.sleep`
  in the **parent** test instead — the child continues independently.
- The child starts clean, without the zsh parser: a test that parses shell
  commands appends the parser's directory to the child's rtp.
  `ZshParse.parse_untrusted` waits on a subprocess, so it fails inside
  `child.lua(...)`. Run it
  from a `vim.schedule` callback in the child (`tests/integration/test_bash_cwd.lua`).
- Functions and userdata can't cross the RPC boundary. Compute inside the
  child and return a serialisable result.
