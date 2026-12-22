#!/usr/bin/env zsh
# Runs every Lua test file, each in a fresh nvim process, so module-level
# state, stubs, autocmds, and `vim.schedule`-queued callbacks cannot leak
# between files. mini.test schedules every case via `vim.schedule`, so a
# `vim.wait` in one test pumps the loop and lets queued cases from other files
# run mid-test — breaking isolation. Per-file processes prevent that.
#
# tests/init.lua additionally strips `$XDG_CONFIG_HOME/nvim` from rtp to keep
# the user's outer nvim config out of the test environment, while leaving
# other tools (git's core.excludesFile, etc.) intact.
#
# Files run $JOBS at a time under `nice`, so several suites running at once
# (e.g. one per agent) yield to interactive work. Each file's output is held
# back and printed in file order once all have finished. An interrupt lists
# the files that started but did not finish, to name a hung one.
# `-i NONE` keeps concurrent runs from writing the user's shada.
set -euo pipefail
cd $(git rev-parse --show-toplevel)
export NVIM=${NVIM:-nvim}
JOBS=${JOBS:-$(( ($(getconf _NPROCESSORS_ONLN || echo 2) + 1) / 2 ))}

files=({lua,tests,scripts}/**/*.test.lua(N) tests/**/(*_test|test_*).lua(N))
out=$(mktemp -d)
trap 'rm -r $out' EXIT
trap 'for f in $files; do [[ -f $out/$f.log ]] && ! grep -q "Fails (" $out/$f.log && print "Unfinished: $f"; done; exit 130' INT TERM

rc=0
print -rNC1 -- $files | xargs -0 -n1 -P $JOBS sh -c \
	'mkdir -p "$0/${1%/*}"; nice -n 10 "$NVIM" --headless -i NONE -u tests/init.lua -c "lua require(\"tests.runner\").run_file(\"$1\")" > "$0/$1.log" 2>&1' \
	$out || rc=$?

for f in $files; do
	print "=== $f ==="
	cat $out/$f.log
done
exit $rc
