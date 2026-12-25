#!/usr/bin/env bash
# Runs the whole flow against running services: token -> upload -> poll -> row errors.
# Usage: bash scripts/smoke.sh [file.csv]
set -euo pipefail
BASE_URL="${BASE_URL:-http://localhost:3000}"
FILE="${1:-samples/transactions-with-errors.csv}"
json() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).$1 ?? ''"; }

TOKEN=$(curl -sS --fail-with-body -X POST "$BASE_URL/auth/token" -H 'Content-Type: application/json' \
  -d '{"clientId":"bank-abc-backoffice","clientSecret":"demo-secret-change-me"}' | json accessToken)

RESPONSE=$(curl -sS -X POST "$BASE_URL/imports" -H "Authorization: Bearer $TOKEN" -F "file=@$FILE;type=text/csv")
echo "upload : $RESPONSE"
ID=$(echo "$RESPONSE" | json importId)
[ -n "$ID" ] || exit 1

while :; do
  STATUS=$(curl -sS --fail-with-body "$BASE_URL/imports/$ID" -H "Authorization: Bearer $TOKEN")
  case "$(echo "$STATUS" | json status)" in COMPLETED | FAILED) break ;; esac
  sleep 1
done
echo "status : $STATUS"
echo "errors : $(curl -sS "$BASE_URL/imports/$ID/errors?limit=5" -H "Authorization: Bearer $TOKEN")"
