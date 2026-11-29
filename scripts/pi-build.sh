#!/usr/bin/env zsh
# Build pi/dist/: the zsh grammar as WASM from its pinned revision, and the
# web-tree-sitter runtime WASM that loads it.
set -euo pipefail
cd ${0:A:h}
ROOT=$(git root)

ZSH_GRAMMAR=https://github.com/georgeharker/tree-sitter-zsh
ZSH_REVISION=77eee01fa3226133e7ae49c2297de558ebb75df0

dist=$ROOT/pi/dist
grammar=$ROOT/.cache/tree-sitter-zsh

if [[ ! -d $grammar/.git ]]; then
    git clone --quiet "$ZSH_GRAMMAR" "$grammar"
fi
if [[ $(git -C "$grammar" rev-parse HEAD) != "$ZSH_REVISION" ]]; then
    git -C "$grammar" fetch --quiet origin
    git -C "$grammar" checkout --quiet --detach "$ZSH_REVISION"
fi

mkdir -p "$dist"
tree-sitter build --wasm --output "$dist/zsh.wasm" "$grammar"
cp "$ROOT/pi/node_modules/web-tree-sitter/web-tree-sitter.wasm" "$dist/"
