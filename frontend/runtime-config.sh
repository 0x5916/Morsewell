#!/bin/sh
set -eu

# Only interpolate allowlisted public fields. Reject quotes, escapes and line breaks
# before writing JavaScript. Never run envsubst on nginx's own variables.
invalid=0
validate() {
    case "$2" in
        *'
'*) ;;
        *) if printf '%s\n' "$2" | LC_ALL=C grep -Eq "^($3)$"; then return; fi ;;
    esac
    echo "${4:-Invalid $1}" >&2
    invalid=1
}

api=${PUBLIC_API_BASE:?PUBLIC_API_BASE is required}
discord=${PUBLIC_DISCORD_INVITE_URL:-}
if [ -n "$discord" ]; then
    validate PUBLIC_DISCORD_INVITE_URL "$discord" 'https://(discord[.]gg|discord[.]com/invite)/[A-Za-z0-9_-]+/?'
fi
google=${PUBLIC_GOOGLE_CLIENT_ID:-}
test_site=${PUBLIC_TEST_ENVIRONMENT:-false}
official=${PUBLIC_OFFICIAL_URL:-https://morsewell.com}
# Preserve proxy prefixes, bracketed IPv6, and official links with query/fragment.
label='[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?'
host="($label(\\.$label)*\\.?|\\[[0-9a-fA-F:.]+:[0-9a-fA-F:.]*\\])"
origin="https?://$host(:[0-9]{1,5})?"
path='[a-zA-Z0-9._~%/:@!$&()*+,;=-]'
validate PUBLIC_API_BASE "$api" "/v1|$origin(/$path*)?" \
    'PUBLIC_API_BASE must be an absolute URL (HTTP or HTTPS) or /v1'
validate PUBLIC_TEST_ENVIRONMENT "$test_site" 'true|false'
validate PUBLIC_OFFICIAL_URL "$official" "$origin(/$path*)?([?#]($path|[?#])*)?"
for url in "$api" "$official"; do
    authority=${url#*://}
    authority=${authority%%[/?#]*}
    port=${authority##*:}
    case "$port" in
        ''|*[!0-9]*) continue ;;
    esac
    if [ "$port" != "$authority" ] && [ "${#port}" -le 5 ] && [ "$port" -gt 65535 ]; then
        echo 'Invalid URL port' >&2
        invalid=1
    fi
done
if [ -n "$google" ]; then
    if [ "${#google}" -gt 255 ]; then
        echo 'PUBLIC_GOOGLE_CLIENT_ID exceeds 255 characters' >&2
        invalid=1
    fi
    validate PUBLIC_GOOGLE_CLIENT_ID "$google" '[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com'
fi
[ "$invalid" = 0 ] || exit 1
[ "${1:-}" != --check ] || exit 0

root=${1:-/usr/share/nginx/html}
policy=${2:-/etc/nginx/morsewell}
mkdir -p "$policy"
cat > "$root/runtime-config.js" <<CONFIG
globalThis.__morsewell = {
  PUBLIC_API_BASE: "$api",
  PUBLIC_DISCORD_INVITE_URL: "$discord",
  PUBLIC_GOOGLE_CLIENT_ID: "$google",
  PUBLIC_TEST_ENVIRONMENT: "$test_site",
  PUBLIC_OFFICIAL_URL: "$official"
};
CONFIG

# Only the validated authority belongs in connect-src, never a proxy path.
# Observe violations in the browser. No report destination receives user URLs.
api_origin=
if [ "$api" != /v1 ]; then
    authority=${api#*://}
    api_origin="${api%%:*}://${authority%%/*}"
fi
hashes=$(cat "$policy/script-hashes")
cat > "$policy/csp.conf" <<CONFIG
map \$sent_http_content_type \$document_policy {
    default "";
    ~^text/html "default-src 'self'; script-src 'self' $hashes https://accounts.google.com/gsi/client; connect-src 'self' $api_origin https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data:; worker-src 'self'; object-src 'none'; base-uri 'self'; report-to csp";
}
add_header Content-Security-Policy-Report-Only \$document_policy always;
CONFIG

rules="$policy/test-environment.conf"
: > "$rules"
if [ "$test_site" = true ]; then
    cat > "$rules" <<'NGINX'
# Emit noindex, nofollow on non-test hosts; test.morsewell.com is already covered by nginx.conf.
add_header X-Robots-Tag $non_test_host_robots always;
location = /sitemap.xml { return 404; }
location = /robots.txt {
    default_type text/plain;
    return 200 "User-agent: *\nDisallow:\n";
}
NGINX
fi
