#!/usr/bin/env bash
# Black-box checks against a running stack (docker compose up -d). No login needed:
# it verifies that everything private refuses anonymous requests and that the basics are up.
# Usage: npm run smoke [base-url]
set -uo pipefail
base="${1:-http://localhost:3000}"
fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1 (expected $2, got $3)"; fail=1; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }
hdr()  { curl -s -D - -o /dev/null --max-time 10 "$@" | tr -d '\r'; }

check "health"                          200 "$(code "$base/api/health")"
check "login page"                      200 "$(code "$base/login")"
check "library requires sign-in"        307 "$(code "$base/")"
check "ask requires sign-in"            307 "$(code "$base/ask")"
check "import requires sign-in"         307 "$(code "$base/import")"
check "admin requires sign-in"          307 "$(code "$base/admin/users")"
check "upload refuses anonymous"        401 "$(code -X POST --data-binary x "$base/api/imports?filename=a.zip")"
a="$(code -X POST -H 'content-type: application/json' --data '{}' "$base/api/ask")"   # proxy redirect or the route's own 401
if [ "$a" = 307 ] || [ "$a" = 401 ]; then echo "ok    ask api refuses anonymous ($a)"; else echo "FAIL  ask api refuses anonymous (got $a)"; fail=1; fi
m="$(code "$base/api/media/00000000-0000-0000-0000-000000000000")"   # the proxy redirects to /login; the route itself would answer 401
if [ "$m" = 307 ] || [ "$m" = 401 ]; then echo "ok    media refuses anonymous ($m)"; else echo "FAIL  media refuses anonymous (got $m)"; fail=1; fi

h="$(hdr "$base/login")"
for want in "x-content-type-options: nosniff" "x-frame-options: DENY" "referrer-policy: same-origin" "content-security-policy: frame-ancestors"; do
  if echo "$h" | grep -qi "^$want"; then echo "ok    header $want"; else echo "FAIL  missing header $want"; fail=1; fi
done
if echo "$h" | grep -qi "^x-powered-by"; then echo "FAIL  x-powered-by is exposed"; fail=1; else echo "ok    no x-powered-by"; fi

[ "$fail" = 0 ] && echo "all checks passed" || { echo "some checks failed"; exit 1; }
