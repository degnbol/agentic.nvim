#!/usr/bin/env zsh
# Fetches the API responses of four repositories, without a token, trimmed to the fields
# repositories.ts reads: GitHub RosettaCommons/foundry (directory models/rfd3) and
# citation-file-format/citation-file-format, GitLab gitlab-org/cli, Codeberg Codeberg/pages-server.
# READMEs keep their first 20 lines.
set -euo pipefail
cd ${0:A:h}
out=repositories
mkdir -p $out
get() { curl -sfS "$@" }
release='{tag_name, name, published_at, released_at, html_url}'

gh=https://api.github.com/repos
repo='{full_name, html_url, description, default_branch, license, homepage, stargazers_count, pushed_at, topics, archived, fork}'
tree='{truncated, tree: [.tree[] | {path, type}]}'
get $gh/RosettaCommons/foundry | jq $repo > $out/github-foundry.json
get "$gh/RosettaCommons/foundry/git/trees/production:models/rfd3?recursive=1" | jq $tree > $out/github-foundry-tree.json
get $gh/RosettaCommons/foundry/releases/latest | jq $release > $out/github-foundry-release.json
get "$gh/RosettaCommons/foundry/contents/models/rfd3/README.md?ref=production" -H 'accept: application/vnd.github.raw' | awk 'NR <= 20' > $out/github-foundry-README.md
cff=$gh/citation-file-format/citation-file-format
get $cff | jq $repo > $out/github-cff.json
get "$cff/git/trees/main?recursive=1" | jq $tree > $out/github-cff-tree.json
get "$cff/contents/README.md?ref=main" -H 'accept: application/vnd.github.raw' | awk 'NR <= 20' > $out/github-cff-README.md
get "$cff/contents/CITATION.cff?ref=main" -H 'accept: application/vnd.github.raw' > $out/github-cff-CITATION.cff

gl=https://gitlab.com/api/v4/projects/gitlab-org%2Fcli
get "$gl?license=true" | jq '{path_with_namespace, web_url, description, default_branch, license, star_count, last_activity_at, topics, archived}' > $out/gitlab-cli.json
for page in 1 2 3; do
    get -D $out/gitlab-cli-tree-$page.headers "$gl/repository/tree?ref=main&recursive=true&per_page=100&page=$page" |
        jq '[.[] | {path, type}]' > $out/gitlab-cli-tree-$page.json
    rg -i '^(x-total|x-next-page):' $out/gitlab-cli-tree-$page.headers | tr -d '\r' > $out/gitlab-cli-tree-$page.headers.tmp
    mv $out/gitlab-cli-tree-$page.headers.tmp $out/gitlab-cli-tree-$page.headers
done
get "$gl/releases?per_page=1" | jq "[.[] | $release]" > $out/gitlab-cli-release.json
get "$gl/repository/files/README.md/raw?ref=main" | awk 'NR <= 20' > $out/gitlab-cli-README.md

cb=https://codeberg.org/api/v1/repos/Codeberg/pages-server
get $cb | jq '{full_name, html_url, description, default_branch, website, stars_count, updated_at, topics, archived, fork}' > $out/codeberg-pages-server.json
get "$cb/contents?ref=main" | jq '[.[] | {name, path, type}]' > $out/codeberg-pages-server-root.json
get "$cb/git/trees/main?recursive=true&per_page=300" | jq '{total_count, truncated, tree: [.tree[] | {path, type}]}' > $out/codeberg-pages-server-tree.json
get $cb/releases/latest | jq $release > $out/codeberg-pages-server-release.json
get "$cb/raw/README.md?ref=main" | awk 'NR <= 20' > $out/codeberg-pages-server-README.md
