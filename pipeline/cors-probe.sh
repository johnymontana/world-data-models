#!/bin/bash
# CORS / range header probe.
# usage: cors-probe.sh <url> [<url> ...]
#
# For each URL, sends one anonymous GET with a generic Origin header and a
# 100-byte Range header, then prints the status line and the response headers
# that decide whether a browser can read the object directly:
#   access-control-allow-origin, access-control-expose-headers,
#   accept-ranges, content-range, content-length, content-type, location.
#
# This is a header check only: it sends no OPTIONS preflight and is not a
# substitute for a test in a real browser. It sends no credentials.
for u in "$@"; do
  out=$(curl -sS -m 25 -o /dev/null -D - \
      -H "Origin: https://example.com" \
      -H "Range: bytes=0-99" "$u" 2>&1 \
    | tr -d '\r' \
    | grep -iE '^(HTTP/|access-control-allow-origin|access-control-expose|accept-ranges|content-range|content-length|content-type|location|x-deny)' \
    | tr '\n' ' ')
  echo "$u => $out"
done
