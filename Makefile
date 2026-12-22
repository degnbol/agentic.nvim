# Default tools; override like: make NVIM=/opt/homebrew/bin/nvim
NVIM     ?= nvim
LUALS    ?= $(shell which lua-language-server 2>/dev/null || echo "$(HOME)/.local/share/nvim/mason/bin/lua-language-server")
SELENE   ?= $(shell which selene 2>/dev/null || echo "$(HOME)/.local/share/nvim/mason/bin/selene")
STYLUA   ?= $(shell which stylua 2>/dev/null || echo "$(HOME)/.local/share/nvim/mason/bin/stylua")

PROJECT ?= .
LOGDIR  ?= .luals-log

.PHONY: luals selene selene-file format-check format format-file home-paths-check check test validate helptags install-git-hooks plan-index plan-index-check ts-check ts-test ts-lint pi-build pi-dist-check pi-extensions

# Lua tests, each file in its own nvim process
test:
	@scripts/test.sh

test-verbose: test

test-file:
	$(NVIM) --headless -i NONE -u tests/init.lua -c "lua require('tests.runner').run_file('$(FILE)')"

# Plan index in TODO.md, generated from the headers of notes/*.md
plan-index:
	@$(NVIM) --clean -l scripts/plan_index.lua

plan-index-check:
	@$(NVIM) --clean -l scripts/plan_index.lua --check

# Lua Language Server headless diagnosis report
luals:
	@VIMRUNTIME=$$($(NVIM) --clean --headless -c 'echo $$VIMRUNTIME' -c q 2>&1); \
	if [ -z "$$VIMRUNTIME" ]; then \
		echo "Error: Could not determine VIMRUNTIME. Check that '$(NVIM)' is on PATH and runnable" >&2; \
		exit 1; \
	fi; \
	for dir in $(PROJECT); do \
		echo "Checking $$dir..."; \
		VIMRUNTIME="$$VIMRUNTIME" "$(LUALS)" --check "$$dir" --checklevel=Warning --configpath="$(CURDIR)/.luarc.json" || exit 1; \
	done

# Vimdoc tag validation — duplicate/malformed tags break :help navigation.
# pcall + cq so a tag error exits nonzero instead of hanging headless nvim
# (a bare `-c helptags` would abort before reaching `-c qa`).
helptags:
	@$(NVIM) --clean --headless -c "lua local ok,err=pcall(vim.cmd,'helptags doc'); if ok then vim.cmd('qa') else io.stderr:write(tostring(err)) vim.cmd('cq') end"

# Selene linter
selene:
	"$(SELENE)" .

# Selene a specific file
selene-file:
	"$(SELENE)" "$(FILE)"

# StyLua formatting check
format-check:
	"$(STYLUA)" --check .

# StyLua formatting (apply)
format:
	"$(STYLUA)" .

# Format a specific file
format-file:
	"$(STYLUA)" "$(FILE)"

# Dependencies of the pi extensions, with their dev tools (tsc, esbuild, Biome).
# --ignore-scripts skips all install scripts: those of the tree-sitter grammar
# packages build native bindings, and only their .wasm is used.
# npm ci empties node_modules, and through a symlink it empties the target.
pi/node_modules: pi/package.json pi/package-lock.json
	@test ! -L $@ || { echo "$@ is a symlink; npm ci would empty its target. Give this checkout its own node_modules." >&2; exit 1; }
	cd pi && npm ci --ignore-scripts && touch node_modules

# Install the runtime dependencies of the extensions in pi/extensions/: the npm
# dependencies, the Python dependencies of web/impersonate.py,
# web/cookies.py and documents/pdf.py, and Playwright's headless Chromium.
pi-extensions: pi/node_modules
	uv sync --script pi/extensions/web/impersonate.py
	uv sync --script pi/extensions/web/cookies.py
	uv sync --script pi/extensions/documents/pdf.py
	pi/node_modules/.bin/playwright-core install chromium-headless-shell

# Type-check the pi extensions
ts-check: pi/node_modules
	cd pi && node_modules/.bin/tsc --noEmit

# Run the tests of the pi extensions (pi/**/*.test.ts). Node runs TypeScript
# without a build step.
ts-test: pi/node_modules
	cd pi && node --test

# Lint the pi extensions
ts-lint: pi/node_modules
	cd pi && node_modules/.bin/biome lint .

# Build pi/dist/ (committed, so the plugin needs no build at runtime)
pi-build: pi/node_modules
	scripts/pi-build.sh

# Fail when pi/dist/ differs from what pi-build gives
pi-dist-check: pi/node_modules
	scripts/pi-build.sh --check

# Fail on a reference to a user's home or config in the tracked files
home-paths-check:
	@scripts/check-home-paths.sh

# Static checks only; `validate` adds helptags and tests
check: format-check luals selene home-paths-check

# Run all checks, one output line and log file each
validate:
	@scripts/validate.sh

# Use the tracked hooks in scripts/hooks/
install-git-hooks:
	git config core.hooksPath scripts/hooks
