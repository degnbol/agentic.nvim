# Default tools; override like: make NVIM=/opt/homebrew/bin/nvim
NVIM     ?= nvim
LUALS    ?= $(shell which lua-language-server 2>/dev/null || echo "$(HOME)/.local/share/nvim/mason/bin/lua-language-server")
SELENE   ?= $(shell which selene 2>/dev/null || echo "$(HOME)/.local/share/nvim/mason/bin/selene")
STYLUA   ?= $(shell which stylua 2>/dev/null || echo "$(HOME)/.local/share/nvim/mason/bin/stylua")

PROJECT ?= .
LOGDIR  ?= .luals-log

.PHONY: luals selene selene-file format-check format format-file check test validate helptags install-git-hooks plan-index plan-index-check ts-check ts-test ts-lint pi-build

# Each test file runs in a fresh nvim process so module-level state, stubs,
# autocmds, and `vim.schedule`-queued callbacks cannot leak between files.
# mini.test schedules every case via `vim.schedule`, so a `vim.wait` in one
# test pumps the loop and lets queued cases from other files run mid-test —
# breaking isolation. Per-file processes prevent that.
#
# tests/init.lua additionally strips `$XDG_CONFIG_HOME/nvim` from rtp to keep
# the user's outer nvim config out of the test environment, while leaving
# other tools (git's core.excludesFile, etc.) intact.
#
# Files run JOBS at a time under `nice`, so several suites running at once
# (e.g. one per agent) yield to interactive work. Each file's output is held
# back and printed in file order once all have finished. An interrupt lists
# the files that started but did not finish, to name a hung one.
# `-i NONE` keeps concurrent runs from writing the user's shada.
TEST_FILES := $(shell find lua tests scripts -name "*.test.lua") $(shell find tests -name "*_test.lua" -o -name "test_*.lua" 2>/dev/null)
JOBS ?= $(shell echo $$(( ($$(getconf _NPROCESSORS_ONLN || echo 2) + 1) / 2 )))

test:
	@out=$$(mktemp -d) || exit; \
	trap 'rm -r "$$out"' EXIT; \
	trap 'for f in $(TEST_FILES); do [ -f "$$out/$$f.log" ] && ! grep -q "Fails (" "$$out/$$f.log" && echo "Unfinished: $$f"; done; exit 130' INT TERM; \
	printf '%s\n' $(TEST_FILES) | xargs -n1 -P $(JOBS) sh -c \
		'mkdir -p "$$0/$${1%/*}"; nice -n 10 $(NVIM) --headless -i NONE -u tests/init.lua -c "lua require(\"tests.runner\").run_file(\"$$1\")" > "$$0/$$1.log" 2>&1' "$$out"; \
	rc=$$?; \
	for f in $(TEST_FILES); do \
		echo "=== $$f ==="; \
		cat "$$out/$$f.log"; \
	done; \
	exit $$rc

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
	@VIMRUNTIME=$$($(NVIM) --headless -c 'echo $$VIMRUNTIME' -c q 2>&1); \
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
	@$(NVIM) --headless -c "lua local ok,err=pcall(vim.cmd,'helptags doc'); if ok then vim.cmd('qa') else io.stderr:write(tostring(err)) vim.cmd('cq') end"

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

# Dependencies of the pi extensions, with their dev tools (tsc, esbuild, Biome)
pi/node_modules: pi/package.json pi/package-lock.json
	cd pi && npm ci && touch node_modules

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

# Static checks only; `validate` adds helptags and tests
check: format-check luals selene

# Run all validations with output redirection for AI agents
validate:
	@mkdir -p .local; \
	total_start=$$(date +%s); \
	start=$$(date +%s); \
	make format-check > .local/agentic_format_output.log 2>&1; \
	rc_format=$$?; \
	echo "format: $$rc_format (took $$(($$(date +%s) - start))s) - log: .local/agentic_format_output.log"; \
	start=$$(date +%s); \
	make luals > .local/agentic_luals_output.log 2>&1; \
	rc_luals=$$?; \
	echo "luals: $$rc_luals (took $$(($$(date +%s) - start))s) - log: .local/agentic_luals_output.log"; \
	start=$$(date +%s); \
	make selene > .local/agentic_selene_output.log 2>&1; \
	rc_selene=$$?; \
	echo "selene: $$rc_selene (took $$(($$(date +%s) - start))s) - log: .local/agentic_selene_output.log"; \
	start=$$(date +%s); \
	make helptags > .local/agentic_helptags_output.log 2>&1; \
	rc_helptags=$$?; \
	echo "helptags: $$rc_helptags (took $$(($$(date +%s) - start))s) - log: .local/agentic_helptags_output.log"; \
	start=$$(date +%s); \
	make test > .local/agentic_test_output.log 2>&1; \
	rc_test=$$?; \
	echo "test: $$rc_test (took $$(($$(date +%s) - start))s) - log: .local/agentic_test_output.log"; \
	start=$$(date +%s); \
	make ts-check > .local/agentic_ts_check_output.log 2>&1; \
	rc_ts_check=$$?; \
	echo "ts-check: $$rc_ts_check (took $$(($$(date +%s) - start))s) - log: .local/agentic_ts_check_output.log"; \
	start=$$(date +%s); \
	make ts-test > .local/agentic_ts_test_output.log 2>&1; \
	rc_ts_test=$$?; \
	echo "ts-test: $$rc_ts_test (took $$(($$(date +%s) - start))s) - log: .local/agentic_ts_test_output.log"; \
	start=$$(date +%s); \
	make ts-lint > .local/agentic_ts_lint_output.log 2>&1; \
	rc_ts_lint=$$?; \
	echo "ts-lint: $$rc_ts_lint (took $$(($$(date +%s) - start))s) - log: .local/agentic_ts_lint_output.log"; \
	start=$$(date +%s); \
	make plan-index-check > .local/agentic_plans_output.log 2>&1; \
	rc_plans=$$?; \
	echo "plans: $$rc_plans (took $$(($$(date +%s) - start))s) - log: .local/agentic_plans_output.log"; \
	echo "Total: $$(($$(date +%s) - total_start))s"; \
	if [ $$rc_format -ne 0 ] || [ $$rc_luals -ne 0 ] || [ $$rc_selene -ne 0 ] || [ $$rc_helptags -ne 0 ] || [ $$rc_test -ne 0 ] || [ $$rc_ts_check -ne 0 ] || [ $$rc_ts_test -ne 0 ] || [ $$rc_ts_lint -ne 0 ] || [ $$rc_plans -ne 0 ]; then \
		echo "Validation failed! Check log files for details."; \
		exit 1; \
	fi

# Install pre-commit hook that blocks the commit until `make validate` passes.
# Uses `git rev-parse --git-path` so it works for both regular repos and
# submodules (where .git is a file, not a directory).
install-git-hooks:
	@HOOK=$$(git rev-parse --git-path hooks/pre-commit); \
	mkdir -p "$$(dirname "$$HOOK")"; \
	printf '%s\n' \
		'#!/bin/sh' \
		'cd "$$(git rev-parse --show-toplevel)" || exit 1' \
		'exec make validate' \
		> "$$HOOK"; \
	chmod +x "$$HOOK"; \
	echo "Pre-commit hook installed at $$HOOK"
