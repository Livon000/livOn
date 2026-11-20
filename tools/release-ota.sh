#!/usr/bin/env bash
#
# Publishes a silent JavaScript/asset update (CodePush-style OTA).
#
#   npm run release:ota -- --notes "Fix call banner overlap"
#   npm run release:ota -- --notes "Critical ring fix" --mandatory
#   npm run release:ota -- --target 1.0.24 --notes "Backport"
#
# What happens:
#   1. bundles JS for Android and compiles it to Hermes bytecode,
#   2. zips the bundle + assets,
#   3. uploads it to the `codepush` bucket and appends a release entry,
#   4. every matching app downloads it silently in the background and applies
#      it the next time it is started.
#
# Native changes (new modules, permissions, AndroidManifest, icons, splash)
# cannot travel this way — ship those with `npm run release` instead.
#
# The target binary version defaults to the current package.json version. A
# bundle built for 1.0.24 is never delivered to a 1.0.23 app, so always run
# this against the JS that matches the latest shipped APK.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_REF="kysruqhxuwybsunpxudr"
BUCKET="codepush"
SUPABASE_URL="https://${PROJECT_REF}.supabase.co"
BASE_URL="${SUPABASE_URL}/storage/v1/object/public/${BUCKET}"

NOTES=""
TARGET=""
MANDATORY="false"
ROLLOUT_KEEP=10

usage() {
  sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --notes)
      NOTES="${2:-}"
      shift 2
      ;;
    --target)
      TARGET="${2:-}"
      shift 2
      ;;
    --mandatory)
      MANDATORY="true"
      shift
      ;;
    -h | --help)
      usage
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      ;;
  esac
done

APP_VERSION="$(node -e 'console.log(require("./package.json").version)')"
TARGET="${TARGET:-$APP_VERSION}"

if [[ "$TARGET" != "$APP_VERSION" ]]; then
  echo "WARNING: publishing a bundle for ${TARGET} while package.json says ${APP_VERSION}." >&2
  echo "         Make sure the JS really is compatible with the ${TARGET} binary." >&2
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
  echo "Could not read the Supabase service-role key. Run 'npx supabase login' or set SUPABASE_SERVICE_ROLE_KEY." >&2
  exit 1
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

echo "Bundling JS for livOn ${TARGET}…"
npx --no-install react-native bundle \
  --platform android \
  --dev false \
  --minify true \
  --entry-file index.js \
  --bundle-output "$STAGE/index.android.js" \
  --assets-dest "$STAGE" >/dev/null

HERMESC="$ROOT/node_modules/hermes-compiler/hermesc/osx-bin/hermesc"
if [[ ! -x "$HERMESC" ]]; then
  HERMESC="$ROOT/node_modules/hermes-compiler/hermesc/linux64-bin/hermesc"
fi
if [[ ! -x "$HERMESC" ]]; then
  echo "Could not find hermesc. Is hermes-compiler installed?" >&2
  exit 1
fi

echo "Compiling to Hermes bytecode…"
"$HERMESC" -emit-binary -O -out "$STAGE/index.android.bundle" "$STAGE/index.android.js"
rm -f "$STAGE/index.android.js" "$STAGE/index.android.js.map"

ZIP="$STAGE/update.zip"

# CodePush verifies a *folder* hash, not the zip hash: SHA-256 over a sorted
# JSON array of "<relative path>:<sha256 of file>" for every file in the
# package folder. This mirrors org.revopush.ota.utils.HashUtils.getFolderHash.
PACKAGE_HASH="$(
  python3 - "$STAGE" <<'PY'
import hashlib, json, os, sys

root = sys.argv[1]
entries = []
for base, _dirs, files in os.walk(root):
    for name in files:
        path = os.path.join(base, name)
        rel = os.path.relpath(path, root).replace(os.sep, '/')
        if (
            rel.startswith('__MACOSX/')
            or rel == '.DS_Store'
            or rel.endswith('/.DS_Store')
            or rel == '.codepushrelease'
            or rel.endswith('/.codepushrelease')
        ):
            continue
        digest = hashlib.sha256()
        with open(path, 'rb') as fh:
            for chunk in iter(lambda: fh.read(262144), b''):
                digest.update(chunk)
        entries.append(f'{rel}:{digest.hexdigest()}')

entries.sort()
payload = json.dumps(entries, separators=(',', ':'), ensure_ascii=False).replace('\\/', '/')
print(hashlib.sha256(payload.encode('utf-8')).hexdigest())
PY
)"

(cd "$STAGE" && zip -q -X -r "$ZIP" . -x 'update.zip')

PACKAGE_SIZE="$(wc -c < "$ZIP" | tr -d ' ')"
echo "Bundle ${PACKAGE_SIZE} bytes, package hash ${PACKAGE_HASH:0:16}…"

# ---------------------------------------------------------------------------
# Existing releases (for the next label and for retention).
# ---------------------------------------------------------------------------
MANIFEST_URL="${BASE_URL}/releases.json"
EXISTING="$(curl -fsS "$MANIFEST_URL?t=$(date +%s)" 2>/dev/null || echo '{"releases":[]}')"
echo "$EXISTING" | jq -e . >/dev/null 2>&1 || EXISTING='{"releases":[]}'

NEXT_NUM="$(
  echo "$EXISTING" |
    jq -r '[.releases[]?.label | select(test("^v[0-9]+$")) | sub("^v"; "") | tonumber] | (max // 0) + 1'
)"
LABEL="v${NEXT_NUM}"
BUNDLE_NAME="livOn-${TARGET}-${LABEL}-${PACKAGE_HASH:0:8}.zip"

upload() {
  local src="$1"
  local name="$2"
  local cache="$3"
  local type="$4"

  curl -fsS -X POST "${SUPABASE_URL}/storage/v1/object/${BUCKET}/${name}" \
    -H "Authorization: Bearer ${SERVICE_KEY}" \
    -H "apikey: ${SERVICE_KEY}" \
    -H "x-upsert: true" \
    -H "Cache-Control: ${cache}" \
    -H "Content-Type: ${type}" \
    --data-binary "@${src}" >/dev/null
}

echo "Uploading ${BUNDLE_NAME} ($((PACKAGE_SIZE / 1024)) KB)…"
upload "$ZIP" "$BUNDLE_NAME" "max-age=31536000, immutable" "application/zip"

CREATED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
NEW_MANIFEST="$(
  echo "$EXISTING" | jq \
    --arg label "$LABEL" \
    --arg hash "$PACKAGE_HASH" \
    --argjson size "$PACKAGE_SIZE" \
    --arg url "${BASE_URL}/${BUNDLE_NAME}" \
    --arg target "$TARGET" \
    --argjson mandatory "$MANDATORY" \
    --arg notes "$NOTES" \
    --arg created "$CREATED_AT" \
    '.releases += [{
        label: $label,
        packageHash: $hash,
        packageSize: $size,
        downloadUrl: $url,
        targetBinaryRange: $target,
        isMandatory: $mandatory,
        description: $notes,
        createdAt: $created
      }]
     | .deploymentKey = "livon-android-prod"'
)"

printf '%s' "$NEW_MANIFEST" > "$STAGE/releases.json"
upload "$STAGE/releases.json" "releases.json" "no-cache" "application/json"

# ---------------------------------------------------------------------------
# Retention: keep the newest ROLLOUT_KEEP bundles, delete the rest.
# ---------------------------------------------------------------------------
KEEP="$(
  echo "$NEW_MANIFEST" |
    jq -r '.releases[-'"$ROLLOUT_KEEP"':][]?.downloadUrl' |
    sed 's#.*/##'
)"
DROP="$(
  echo "$NEW_MANIFEST" |
    jq -r '.releases[0:-'"$ROLLOUT_KEEP"'][].downloadUrl' |
    sed 's#.*/##'
)"

while IFS= read -r name; do
  [[ -z "$name" ]] && continue
  echo "Removing old bundle ${name}…"
  curl -fsS -X DELETE "${SUPABASE_URL}/storage/v1/object/${BUCKET}/${name}" \
    -H "Authorization: Bearer ${SERVICE_KEY}" \
    -H "apikey: ${SERVICE_KEY}" >/dev/null || true
done <<< "$DROP"

echo
echo "Published OTA ${LABEL} for livOn ${TARGET}."
echo "  bundle:   ${BASE_URL}/${BUNDLE_NAME}"
echo "  manifest: ${MANIFEST_URL}"
echo "Android apps pick it up in the background and apply it on next launch."
