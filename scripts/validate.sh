#!/usr/bin/env zsh
# Runs every check with its output in .local/agentic_<name>_output.log and
# prints one line per check: exit code, duration and log path. Exits 1 if any
# check failed.
#
# Each check runs isolated from the user's environment and config: under
# `env -i` with only HOME, PATH, TMPDIR, TERM and LANG kept, without global and
# system git config, and with XDG_CONFIG_HOME and ZDOTDIR an empty directory,
# so zsh children do not read the user's zshenv. A check that depends on the
# user's setup then fails.
set -uo pipefail
cd $(git rev-parse --show-toplevel)
mkdir -p .local

empty=$(mktemp -d)
trap 'rm -rf $empty' EXIT
isolated=(
	env -i HOME=$HOME PATH=$PATH TMPDIR=${TMPDIR:-/tmp} TERM=${TERM:-dumb} ${LANG:+LANG=$LANG}
	GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME=$empty ZDOTDIR=$empty
)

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
	home_paths home-paths-check
)

failed=0
for name target in $checks; do
	log=.local/agentic_${name}_output.log
	start=$SECONDS
	$isolated make $target > $log 2>&1
	rc=$?
	print "$name: $rc (took $(( SECONDS - start ))s) - log: $log"
	(( rc == 0 )) || failed=1
done
print "Total: ${SECONDS}s"

if (( failed )); then
	print "Validation failed! Check log files for details."
	exit 1
fi
