#!/usr/bin/env zsh
# Prints each reference to a user's home or config in the tracked files of the
# git repo of the cwd, as `<file>:<line>: <rule>: <match>`. Exits 1 if any.
#
# Rules:
# - home: the path in $HOME, in any file.
# - user-home: ~/dotfiles, /Users/<name> or /home/<name>, in a non-test file.
# - config: a ~/.config or $XDG_CONFIG_HOME path in a non-test file, unless
#   the whole token is in CONFIG_PATHS or allowlisted. ~/.config counts as
#   $XDG_CONFIG_HOME.
# - getter: a call that reads the home or config directory, in non-test code,
#   unless allowlisted.
# - require: a Lua require of a top-level module not in LUA_MODULES, taken as a
#   module of the user's Neovim config.
# - stale-allow: a row of the allowlist that passes no line.
#
# The allowlist, scripts/check-home-paths.allow.tsv, has the columns path and
# text. A row passes the config and getter findings on the lines of file
# `path` that hold `text`.
#
# notes/, pi/dist/ and the files of this check are skipped.
set -euo pipefail
setopt extendedglob
cd $(git rev-parse --show-toplevel)

CONFIG_PATHS=('$XDG_CONFIG_HOME/lsp/servers.json' '$XDG_CONFIG_HOME/nvim')
LUA_MODULES=(agentic tests scripts vim mini snacks fzf-lua img-clip)
ALLOW=scripts/check-home-paths.allow.tsv

SKIPPED=(':(exclude)notes' ':(exclude)pi/dist' ':(exclude,glob)scripts/check-home-paths.*')
TEST_GLOBS=('**/*.test.ts' '**/*.test.lua' '**/*_test.lua' '**/test_*.lua' '**/tests/**' '**/test/**' '**/fixtures/**')
NON_TEST=($SKIPPED ${TEST_GLOBS/#/:(exclude,glob)})
CODE=('*.ts' '*.js' '*.lua' '*.py' '*.sh' '*.zsh' '*.vim' 'Makefile' 'scripts/hooks/*')

failed=0

# Prints the matches of `git grep -P` with the further arguments $@, one
# record per line: file, line number and text, separated by NUL.
records() {
    local rc=0
    git grep -z -n -I --no-color -P "$@" || rc=$?
    (( rc <= 1 )) || return $rc
}

# Prints a finding: file $1, line $2, rule $3, match $4.
report() {
    print -r -- "$1:$2: $3: $4"
    failed=1
}

local -a allowed
local -A used
[[ -f $ALLOW ]] && allowed=("${(@f)$(tail -n +2 $ALLOW)}")

# Whether a row of the allowlist passes file $1 with line text $2. Records
# the row as used.
is_allowed() {
    local i
    local -a row
    for (( i = 1; i <= $#allowed; i++ )); do
        row=("${(@ps:\t:)allowed[i]}")
        if [[ $1 == $row[1] && $2 == *"$row[2]"* ]]; then
            used[$i]=1
            return 0
        fi
    done
    return 1
}

local line file n text token i
local -a fields

if [[ -n $HOME && $HOME != / ]]; then
    records -o "\\Q$HOME\\E(?![\\w.-])" -- $SKIPPED | while IFS= read -r line; do
        fields=("${(@0)line}")
        report $fields[1] $fields[2] home $fields[3]
    done
fi

records -o '(~|\$\{?HOME\}?)/dotfiles\b|(?<![\w.:/-])/(Users|home)/[\w.-]+' -- $NON_TEST | while IFS= read -r line; do
    fields=("${(@0)line}")
    report $fields[1] $fields[2] user-home $fields[3]
done

# `-o` prints only the token, so the allowlist reads the whole line from the
# file.
records -o '(~|\$\{?HOME\}?)/\.config[\w./-]*|\$\{?XDG_CONFIG_HOME\}?[\w./-]*' -- $NON_TEST | while IFS= read -r line; do
    fields=("${(@0)line}")
    token=${${fields[3]%%.#}/#(\~|\$\{HOME\}|\$HOME)\/.config/\$XDG_CONFIG_HOME}
    token=${token/#\$\{XDG_CONFIG_HOME(\}|)/\$XDG_CONFIG_HOME}
    (( ${CONFIG_PATHS[(Ie)$token]} )) && continue
    is_allowed $fields[1] "$(sed -n "${fields[2]}p" -- $fields[1])" || report $fields[1] $fields[2] config $fields[3]
done

records 'homedir\(|(?<![$\{\w])XDG_CONFIG_HOME|stdpath\(\s*["\x27]config|os_homedir|getenv\(\s*["\x27]HOME["\x27]|\b(vim|process)\.env\.HOME\b|Path\.home\(|expanduser\(|environ(\.get\(|\[)\s*["\x27]HOME|(expand|normalize)\(\s*["\x27]~' \
    -- ${CODE/#/:(glob)**/} $NON_TEST | while IFS= read -r line; do
    fields=("${(@0)line}")
    file=$fields[1] n=$fields[2] text=${(pj:\0:)fields[3,-1]}
    is_allowed $file $text || report $file $n getter "${text##[[:space:]]#}"
done

records -o 'require\s*[(,]?\s*["\x27][^"\x27.]+' -- '*.lua' $SKIPPED | while IFS= read -r line; do
    fields=("${(@0)line}")
    token=${fields[3]##*[\"\']}
    (( ${LUA_MODULES[(Ie)$token]} )) || report $fields[1] $fields[2] require $fields[3]
done

for (( i = 1; i <= $#allowed; i++ )); do
    (( ${+used[$i]} )) || report $ALLOW $(( i + 1 )) stale-allow $allowed[i]
done

exit $failed
