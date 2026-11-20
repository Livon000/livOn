#!/usr/bin/env bash
#
# Publishes the TURN/STUN list that every livOn build fetches at call time.
#
#   npm run publish:ice -- --file ./ice.json
#   npm run publish:ice -- --url turn:1.2.3.4:3478 --user livon --pass secret
#
# The file lands at app-updates/ice.json in Supabase Storage. Apps pick it up
# within ten minutes (or immediately on the next cold start) without a new APK.
#
# Verify the relay actually works before publishing:
#   turnutils_uclient -v -u livon -w PASSWORD -p 3478 YOUR_VPS_IP

set -euo pipefail

PROJECT_REF="kysruqhxuwybsunpxudr"
BUCKET="app-updates"
SUPABASE_URL="https://${PROJECT_REF}.supabase.co"

FILE=""
TURN_URL=""
TURN_USER=""
TURN_PASS=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --file)
      FILE="${2:-}"
      shift 2
      ;;
    --url)
      TURN_URL="${2:-}"
      shift 2
      ;;
    --user)
      TURN_USER="${2:-}"
      shift 2
      ;;
    --pass)
      TURN_PASS="${2:-}"
      shift 2
      ;;
    -h | --help)
      sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
OUT="$STAGE/ice.json"

if [[ -n "$FILE" ]]; then
  [[ -f "$FILE" ]] || {
    echo "No such file: $FILE" >&2
    exit 1
  }
  cp "$FILE" "$OUT"
elif [[ -n "$TURN_URL" ]]; then
  [[ -n "$TURN_USER" && -n "$TURN_PASS" ]] || {
    echo "--url needs --user and --pass" >&2
    exit 1
  }
  jq -n \
    --arg url "$TURN_URL" \
    --arg user "$TURN_USER" \
    --arg pass "$TURN_PASS" \
    '{iceServers: [{urls: [$url], username: $user, credential: $pass}]}' >"$OUT"
else
  echo "Pass --file ice.json or --url/--user/--pass." >&2
  exit 1
fi

# Refuse to publish something the app would silently ignore.
if ! jq -e '.iceServers | type == "array" and length > 0' "$OUT" >/dev/null 2>&1; then
  echo "ice.json must contain a non-empty iceServers array." >&2
  exit 1
fi
if ! jq -e '[.iceServers[].urls] | flatten | map(select(startswith("turn:") or startswith("turns:"))) | length > 0' "$OUT" >/dev/null 2>&1; then
  echo "WARNING: no turn:/turns: URL in this file — calls will stay STUN-only." >&2
fi

SERVICE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-}"
if [[ -z "$SERVICE_KEY" ]]; then
  SERVICE_KEY="$(
    npx --no-install supabase projects api-keys \
      --project-ref "$PROJECT_REF" \
      --output json 2>/dev/null |
      jq -r '.[] | select(.name == "service_role") | .api_key' |
      head -1
  )"
fi
if [[ -z "$SERVICE_KEY" ]]; then
  echo "Could not read the Supabase service-role key. Run 'npx supabase login'." >&2
  exit 1
fi

curl -fsS -X POST "${SUPABASE_URL}/storage/v1/object/${BUCKET}/ice.json" \
  -H "Authorization: Bearer ${SERVICE_KEY}" \
  -H "apikey: ${SERVICE_KEY}" \
  -H "x-upsert: true" \
  -H "Cache-Control: no-cache" \
  -H "Content-Type: application/json" \
  --data-binary "@${OUT}" >/dev/null

echo "Published: ${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/ice.json"
jq -c '{servers: (.iceServers | length), urls: [.iceServers[].urls] | flatten}' "$OUT"
