#!/usr/bin/env zsh
# Fetches the responses of the supplement sources, trimmed to the fields supplements.ts reads:
# figshare for DOI 10.1021/acs.jcim.1c00201, PMC (JATS and Cloud bucket) for PMC8371605.
set -euo pipefail
out=${0:A:h}/supplements
mkdir -p $out

figshare=https://api.figshare.com/v2/articles
curl -sfS -X POST $figshare/search -H 'content-type: application/json' -d '{"resource_doi":"10.1021/acs.jcim.1c00201"}' |
    jq '[.[] | {id, resource_doi}]' > $out/figshare-search.json
for id in $(jq '.[].id' $out/figshare-search.json); do
    curl -sfS $figshare/$id | jq '{id, license, files}' > $out/figshare-$id.json
done

curl -sfS 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=8371605&tool=pi-web' |
    xmllint --xpath '//front/article-meta/article-id | //supplementary-material' - |
    { print '<pmc-articleset><article><front><article-meta>'; cat; print '</article-meta></front></article></pmc-articleset>'; } > $out/PMC8371605.xml
curl -sfS 'https://pmc-oa-opendata.s3.amazonaws.com/?list-type=2&prefix=PMC8371605.' > $out/PMC8371605-bucket.xml
