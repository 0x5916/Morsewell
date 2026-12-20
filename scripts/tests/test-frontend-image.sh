#!/usr/bin/env bash
set -euo pipefail
image=${1:?supply a local frontend image}
for mode in true false; do
  api=/v1
  if [[ $mode == false ]]; then api=https://api.example.org:8443/prefix/v1; fi
  docker run --rm --network none -e PUBLIC_API_BASE="$api" -e PUBLIC_TEST_ENVIRONMENT="$mode" \
    -e PUBLIC_GOOGLE_CLIENT_ID=123-example.apps.googleusercontent.com \
    -e PUBLIC_OFFICIAL_URL='https://example.org/a%20b?lang=en&ref=test#about' \
    -e PUBLIC_UNKNOWN=hidden -e DB_PASSWORD=hidden "$image" sh -ec '
    /docker-entrypoint.sh nginx
    base=http://127.0.0.1
    wget -S -O /tmp/config "$base/runtime-config.js" 2>/tmp/headers
    grep -q "Cache-Control: no-store" /tmp/headers
    grep -q "PUBLIC_TEST_ENVIRONMENT: \"$PUBLIC_TEST_ENVIRONMENT\"" /tmp/config
    for value in "$PUBLIC_API_BASE" "$PUBLIC_GOOGLE_CLIENT_ID" "$PUBLIC_OFFICIAL_URL"; do
      grep -Fq "\"$value\"" /tmp/config
    done
    if grep -q hidden /tmp/config; then exit 1; fi
    wget -S -O /dev/null "$base/service-worker.js" 2>/tmp/headers
    grep -q "Cache-Control: no-store" /tmp/headers
    wget -S -O /tmp/page "$base/en" 2>/tmp/headers
    grep -q "Cache-Control: no-cache" /tmp/headers
    asset=$(grep -oE "/_app/immutable/entry/start[.][A-Za-z0-9_-]+[.]js" /tmp/page | head -1)
    test -n "$asset"
    wget -S -O /dev/null "$base$asset" 2>/tmp/asset-headers
    grep -q "Cache-Control: public, max-age=31536000, immutable" /tmp/asset-headers
    grep -q "https://morsewell.com/en" /tmp/page
    wget -O /tmp/robots "$base/robots.txt"
    if [ "$PUBLIC_TEST_ENVIRONMENT" = true ]; then
      grep -q "X-Robots-Tag: noindex, nofollow" /tmp/headers
      if grep -q Sitemap /tmp/robots; then exit 1; fi
      wget -S -O /dev/null "$base/sitemap.xml" 2>/tmp/status && exit 1
      grep -q "404 Not Found" /tmp/status
    else
      if grep -q X-Robots-Tag /tmp/headers; then exit 1; fi
      grep -q Sitemap /tmp/robots
      wget -O /dev/null "$base/sitemap.xml"
    fi'
done
if message=$(docker run --rm --network none -e PUBLIC_API_BASE='/v1";alert(1)' "$image" nginx -t 2>&1); then
  exit 1
fi
grep -q 'PUBLIC_API_BASE must be' <<< "$message"
