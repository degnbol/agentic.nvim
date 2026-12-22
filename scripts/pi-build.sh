#!/usr/bin/env zsh
# Build pi/dist/: the permission, plans and ledger extensions as one bundle each, the
# session-summary CLI as a bundle that includes pi (it runs with node, without
# pi/node_modules), the triggers CLI for Claude Code hooks, with its inclusion
# expansion in a chunk of triggers-chunks/ that it loads only to inject a text,
# the zsh grammar as WASM from its pinned revision, the
# web-tree-sitter runtime WASM that loads the grammars, and in grammars/ the
# WASM, tags query and license of each grammar that the plans extension reads.
#
# --check builds the bundles and grammars/ in a temp dir and exits 1 when pi/dist/ is stale:
# a bundle, the runtime WASM or a file in triggers-chunks/ or grammars/
# differs, or zsh.wasm is from another revision.
set -euo pipefail
cd ${0:A:h}
ROOT=$(git rev-parse --show-toplevel)

ZSH_GRAMMAR=https://github.com/georgeharker/tree-sitter-zsh
ZSH_REVISION=77eee01fa3226133e7ae49c2297de558ebb75df0

pi=$ROOT/pi
dist=$pi/dist
grammar=$ROOT/.cache/tree-sitter-zsh

# The grammars in grammars/: name to the package directory and the WASM file
# in it. tsx is in the typescript package: it has no tags query of its own,
# and its license is typescript's.
typeset -A GRAMMARS=(
    typescript tree-sitter-typescript/tree-sitter-typescript.wasm
    tsx tree-sitter-typescript/tree-sitter-tsx.wasm
    javascript tree-sitter-javascript/tree-sitter-javascript.wasm
    python tree-sitter-python/tree-sitter-python.wasm
    lua @tree-sitter-grammars/tree-sitter-lua/tree-sitter-lua.wasm
)

# Writes the bundle of the entry $1 to the file $2, with the further esbuild
# options $3.... With $2 empty, these options give the output (--outdir).
# The banner defines `require` for the CommonJS dependencies that require
# node builtins.
bundle() {
    $pi/node_modules/.bin/esbuild $1 \
        --bundle --platform=node --format=esm --target=node22 --log-level=warning \
        --banner:js='import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' \
        ${2:+--outfile=$2} ${@:3}
}

BUNDLES=(permissions.js plans.js ledger.js session-summary.js triggers-cli.js)

# Writes the files of BUNDLES, and triggers-chunks/, into directory $1. pi
# loads the extensions and provides their pi package.
bundles() {
    bundle $pi/permissions/index.ts $1/permissions.js --external:@earendil-works/pi-coding-agent
    bundle $pi/plans/index.ts $1/plans.js --external:@earendil-works/pi-coding-agent
    bundle $pi/ledger.ts $1/ledger.js --external:@earendil-works/pi-coding-agent
    # pi's session search imports fuzzyMatch from the pi-tui package root,
    # which bundles the TUI: the bundle grows from 84 to 391 KB and crashes on
    # load (a second `createRequire`). fuzzy.js is the string matching alone.
    bundle $pi/session-summary.ts $1/session-summary.js \
        --alias:@earendil-works/pi-tui=$pi/node_modules/@earendil-works/pi-tui/dist/fuzzy.js
    rm -rf $1/triggers-chunks
    bundle $pi/triggers/cli.ts '' --splitting --outdir=$1 \
        '--entry-names=triggers-[name]' '--chunk-names=triggers-chunks/[name]-[hash]'
}

# Copies the WASM, tags query and license of each grammar to directory $1.
grammars() {
    mkdir -p $1
    local name wasm package
    for name wasm in ${(kv)GRAMMARS}; do
        package=${wasm:h}
        cp $pi/node_modules/$wasm $1/$name.wasm
        [[ $name == tsx ]] && continue
        cp $pi/node_modules/$package/queries/tags.scm $1/$name.tags.scm
        cp $pi/node_modules/$package/LICENSE* $1/${package:t}.LICENSE
    done
}

if [[ ${1:-} == --check ]]; then
    tmp=$(mktemp -d)
    trap 'rm -rf $tmp' EXIT
    bundles $tmp
    grammars $tmp/grammars
    stale=()
    for file in $BUNDLES; do
        cmp -s $tmp/$file $dist/$file || stale+=($file)
    done
    diff -rq $tmp/triggers-chunks $dist/triggers-chunks >/dev/null 2>&1 || stale+=(triggers-chunks/)
    diff -rq $tmp/grammars $dist/grammars >/dev/null 2>&1 || stale+=(grammars/)
    cmp -s $pi/node_modules/web-tree-sitter/web-tree-sitter.wasm $dist/web-tree-sitter.wasm || stale+=(web-tree-sitter.wasm)
    [[ $(<$dist/zsh.wasm.revision) == $ZSH_REVISION ]] || stale+=(zsh.wasm)
    if (( $#stale )); then
        print -u2 "pi/dist/ is stale (${(j:, :)stale}): run make pi-build"
        exit 1
    fi
    exit 0
fi

if [[ ! -d $grammar/.git ]]; then
    git clone --quiet $ZSH_GRAMMAR $grammar
fi
if [[ $(git -C $grammar rev-parse HEAD) != $ZSH_REVISION ]]; then
    git -C $grammar fetch --quiet origin
    git -C $grammar checkout --quiet --detach $ZSH_REVISION
fi

mkdir -p $dist
tree-sitter build --wasm --output $dist/zsh.wasm $grammar
print -r -- $ZSH_REVISION > $dist/zsh.wasm.revision
cp $pi/node_modules/web-tree-sitter/web-tree-sitter.wasm $dist/
rm -rf $dist/grammars
grammars $dist/grammars
bundles $dist
