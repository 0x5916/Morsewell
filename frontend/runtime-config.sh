#!/bin/sh
set -eu

# Only interpolate these four fields. Reject quotes, escapes and line breaks
# before writing JavaScript. Never run envsubst on nginx's own variables.
validate() {
    case "$2" in
        *'
'*) ;;
        *) if printf '%s\n' "$2" | LC_ALL=C grep -Eq "^($3)$"; then return; fi ;;
    esac
    echo "Invalid $1" >&2
    exit 1
}

api=${PUBLIC_API_BASE:?PUBLIC_API_BASE is required}
google=${PUBLIC_GOOGLE_CLIENT_ID:-}
test_site=${PUBLIC_TEST_ENVIRONMENT:-false}
official=${PUBLIC_OFFICIAL_URL:-https://morsewell.com}
origin='https?://[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?(:[0-9]{1,5})?'
validate PUBLIC_API_BASE "$api" "($origin)?/v1"
validate PUBLIC_TEST_ENVIRONMENT "$test_site" 'true|false'
validate PUBLIC_OFFICIAL_URL "$official" "$origin(/[a-zA-Z0-9._~/-]*)?"
if [ -n "$google" ]; then
    [ "${#google}" -le 255 ] || exit 1
    validate PUBLIC_GOOGLE_CLIENT_ID "$google" '[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com'
fi

root=${1:-/usr/share/nginx/html}
policy=${2:-/etc/nginx/morsewell/robots}
mkdir -p "$policy"
cat > "$root/runtime-config.js" <<CONFIG
globalThis.__morsewell = {
  PUBLIC_API_BASE: "$api",
  PUBLIC_GOOGLE_CLIENT_ID: "$google",
  PUBLIC_TEST_ENVIRONMENT: "$test_site",
  PUBLIC_OFFICIAL_URL: "$official"
};
CONFIG

rules="$policy/test-environment.conf"
: > "$rules"
if [ "$test_site" = true ]; then
    cat > "$rules" <<'NGINX'
add_header X-Robots-Tag "noindex, nofollow" always;
location = /sitemap.xml { return 404; }
location = /robots.txt {
    default_type text/plain;
    return 200 "User-agent: *\nDisallow:\n";
}
NGINX
fi
