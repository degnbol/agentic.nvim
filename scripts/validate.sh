#!/usr/bin/env zsh
# Runs every check with its output in .local/agentic_<name>_output.log and
# prints one line per check: exit code, duration and log path. Exits 1 if any
# check failed.
set -uo pipefail
cd $(git root)
mkdir -p .local

# Pairs of log name and make target
checks=(
	format format-check
	luals luals
	selene selene
	helptags helptags
	test test
	ts_check ts-check
	ts_test ts-test
	ts_lint ts-lint
	pi_dist pi-dist-check
	plans plan-index-check
)

failed=0
for name target in $checks; do
	log=.local/agentic_${name}_output.log
	start=$SECONDS
	make $target > $log 2>&1
	rc=$?
	print "$name: $rc (took $(( SECONDS - start ))s) - log: $log"
	(( rc == 0 )) || failed=1
done
print "Total: ${SECONDS}s"

if (( failed )); then
	print "Validation failed! Check log files for details."
	exit 1
fi
