#!/usr/bin/env zsh
# Build pi/dist/: the permission extension as one bundle, the zsh grammar as
# WASM from its pinned revision, and the web-tree-sitter runtime WASM that
# loads it.
#
# --check builds the bundle to a temp dir and exits 1 when pi/dist/ is stale:
# the bundle or the runtime WASM differs, or zsh.wasm is from another
# revision.
set -euo pipefail
cd ${0:A:h}
ROOT=$(git root)

ZSH_GRAMMAR=https://github.com/georgeharker/tree-sitter-zsh
ZSH_REVISION=77eee01fa3226133e7ae49c2297de558ebb75df0

pi=$ROOT/pi
dist=$pi/dist
grammar=$ROOT/.cache/tree-sitter-zsh

# Writes the bundle of the permission extension to $1.
bundle() {
    $pi/node_modules/.bin/esbuild $pi/permissions/index.ts \
        --bundle --platform=node --format=esm --target=node22 --log-level=warning \
        --external:@earendil-works/pi-coding-agent \
        --outfile=$1
}

if [[ ${1:-} == --check ]]; then
    tmp=$(mktemp -d)
    trap 'rm -rf $tmp' EXIT
    bundle $tmp/permissions.js
    stale=()
    cmp -s $tmp/permissions.js $dist/permissions.js || stale+=(permissions.js)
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
bundle $dist/permissions.js
