#!/usr/bin/env bash
#
# Builds, signs and publishes a livOn Android update.
#
#   npm run release -- --notes "Camera for all media types"
#   npm run release -- --minor --notes "New feature"
#   npm run release -- --version 1.4.0 --mandatory
#   npm run release -- --patch --install
#
# Every successful run:
#   1. bumps versionCode (and the versionName patch/minor/major),
#   2. builds release APKs split by CPU architecture,
#   3. uploads them plus latest.json to Supabase Storage,
#   4. optionally installs the universal APK on the connected phone.
#
# Users on older builds see the in-app "Update available" prompt.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GRADLE="$ROOT/android/app/build.gradle"
PACKAGE_JSON="$ROOT/package.json"
PBXPROJ="$ROOT/ios/livOn.xcodeproj/project.pbxproj"
PROJECT_REF="kysruqhxuwybsunpxudr"
BUCKET="app-updates"
SUPABASE_URL="https://${PROJECT_REF}.supabase.co"
BASE_URL="${SUPABASE_URL}/storage/v1/object/public/${BUCKET}"

NOTES=""
VERSION=""
LEVEL="patch"
MANDATORY="false"
INSTALL="false"

usage() {
  sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --notes)
      NOTES="${2:-}"
      shift 2
      ;;
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    --major | --minor | --patch)
      LEVEL="${1#--}"
      shift
      ;;
    --mandatory)
      MANDATORY="true"
      shift
      ;;
    --install)
      INSTALL="true"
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

CURRENT_CODE="$(awk '/^[[:space:]]*versionCode[[:space:]]/{print $2; exit}' "$GRADLE")"
CURRENT_NAME="$(awk -F'"' '/^[[:space:]]*versionName[[:space:]]/{print $2; exit}' "$GRADLE")"

if [[ -z "$CURRENT_CODE" || -z "$CURRENT_NAME" ]]; then
  echo "Could not read versionCode/versionName from $GRADLE" >&2
  exit 1
fi

if [[ -z "$VERSION" ]]; then
  VERSION="$(
    node -e '
      const parts = process.argv[1].split(".").map(n => parseInt(n, 10) || 0);
      while (parts.length < 3) parts.push(0);
      const level = process.argv[2];
      if (level === "major") {
        parts[0] += 1; parts[1] = 0; parts[2] = 0;
      } else if (level === "minor") {
        parts[1] += 1; parts[2] = 0;
      } else {
        parts[2] += 1;
      }
      console.log(parts.slice(0, 3).join("."));
    ' "$CURRENT_NAME" "$LEVEL"
  )"
fi

NEW_CODE=$((CURRENT_CODE + 1))

echo "livOn ${CURRENT_NAME} (${CURRENT_CODE}) -> ${VERSION} (${NEW_CODE})"

# Write the new version into Gradle and package.json.
perl -0pi -e "s/(versionCode\\s+)\\d+/\${1}${NEW_CODE}/" "$GRADLE"
perl -0pi -e "s/(versionName\\s+\")[^\"]+(\")/\${1}${VERSION}\${2}/" "$GRADLE"
node -e '
  const fs = require("fs");
  const path = process.argv[1];
  const version = process.argv[2];
  const pkg = JSON.parse(fs.readFileSync(path, "utf8"));
  pkg.version = version;
  fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
  const lockPath = path.replace(/package\.json$/, "package-lock.json");
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    lock.version = version;
    if (lock.packages && lock.packages[""]) lock.packages[""].version = version;
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
  }
' "$PACKAGE_JSON" "$VERSION"

# Keep the iOS target in lockstep: the App Store build number must also move
# forward, and an iOS build should never advertise a different version than the
# APK it shares a CodePush target with.
if [[ -f "$PBXPROJ" ]]; then
  perl -0pi -e "s/CURRENT_PROJECT_VERSION = \\d+;/CURRENT_PROJECT_VERSION = ${NEW_CODE};/g" "$PBXPROJ"
  perl -0pi -e "s/MARKETING_VERSION = [^;]+;/MARKETING_VERSION = ${VERSION};/g" "$PBXPROJ"
fi

echo "Building release APKs…"
(cd "$ROOT/android" && ./gradlew assembleRelease)

OUT="$ROOT/android/app/build/outputs/apk/release"
DIST="$ROOT/dist"
mkdir -p "$DIST"

UNIVERSAL="$OUT/app-universal-release.apk"
if [[ ! -f "$UNIVERSAL" ]]; then
  echo "Expected $UNIVERSAL to exist. Build output was:" >&2
  ls -1 "$OUT" >&2
  exit 1
fi

cp "$UNIVERSAL" "$DIST/livOn-${VERSION}-universal.apk"

# The CLI's `storage cp` refuses to overwrite existing objects (such as
# latest.json), so upload through the Storage API with x-upsert instead.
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

upload() {
  local src="$1"
  local name="$2"
  local cache="$3"
  local type="$4"

  local size
  size="$(wc -c < "$src" | tr -d ' ')"
  if [[ "$size" -gt 52428800 ]]; then
    echo "ERROR: $name is $((size / 1024 / 1024)) MB; Supabase Storage allows 50 MB per file." >&2
    exit 1
  fi

  echo "Uploading $name ($((size / 1024 / 1024)) MB)…"
  curl -fsS -X POST "${SUPABASE_URL}/storage/v1/object/${BUCKET}/${name}" \
    -H "Authorization: Bearer ${SERVICE_KEY}" \
    -H "apikey: ${SERVICE_KEY}" \
    -H "x-upsert: true" \
    -H "Cache-Control: ${cache}" \
    -H "Content-Type: ${type}" \
    --data-binary "@${src}" >/dev/null
}

APKS_JSON=""
for ABI in arm64-v8a armeabi-v7a x86 x86_64; do
  SPLIT="$OUT/app-${ABI}-release.apk"
  if [[ ! -f "$SPLIT" ]]; then
    echo "Missing split APK for $ABI: $SPLIT" >&2
    exit 1
  fi

  NAME="livOn-${VERSION}-${ABI}.apk"
  cp "$SPLIT" "$DIST/$NAME"
  upload "$SPLIT" "$NAME" "max-age=31536000, immutable" "application/vnd.android.package-archive"

  if [[ -n "$APKS_JSON" ]]; then APKS_JSON+=","; fi
  APKS_JSON+=$'\n'"    \"${ABI}\": \"${BASE_URL}/${NAME}\""
done

NOTES_JSON="$(
  node -e 'console.log(JSON.stringify(process.argv[1] || ""))' "$NOTES"
)"
PUBLISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

cat > "$DIST/latest.json" <<JSON
{
  "versionCode": ${NEW_CODE},
  "versionName": "${VERSION}",
  "apks": {${APKS_JSON}
  },
  "apkUrl": "${BASE_URL}/livOn-${VERSION}-arm64-v8a.apk",
  "notes": ${NOTES_JSON},
  "mandatory": ${MANDATORY},
  "publishedAt": "${PUBLISHED_AT}"
}
JSON

upload "$DIST/latest.json" "latest.json" "no-cache" "application/json"

# Keep storage small: the manifest only ever points at the current version.
# Earlier APKs are removed after the new manifest is live.
cleanup_old_apks() {
  local keep="livOn-${VERSION}-"
  local names

  names="$(
    curl -fsS -X POST "${SUPABASE_URL}/storage/v1/object/list/${BUCKET}" \
      -H "Authorization: Bearer ${SERVICE_KEY}" \
      -H "apikey: ${SERVICE_KEY}" \
      -H "Content-Type: application/json" \
      --data '{"prefix":"","limit":1000}' |
      jq -r '.[].name'
  )" || return 0

  while IFS= read -r name; do
    [[ -z "$name" ]] && continue
    [[ "$name" == livOn-*.apk ]] || continue
    [[ "$name" == ${keep}* ]] && continue

    echo "Removing old ${name}…"
    curl -fsS -X DELETE "${SUPABASE_URL}/storage/v1/object/${BUCKET}/${name}" \
      -H "Authorization: Bearer ${SERVICE_KEY}" \
      -H "apikey: ${SERVICE_KEY}" >/dev/null || true
  done <<< "$names"
}

cleanup_old_apks

if [[ "$INSTALL" == "true" ]]; then
  echo "Installing ${VERSION} on the connected phone…"
  adb install -r "$DIST/livOn-${VERSION}-universal.apk"
fi

echo
echo "Published livOn ${VERSION} (versionCode ${NEW_CODE})."
echo "Manifest: ${BASE_URL}/latest.json"
echo "APKs:     ${DIST}/livOn-${VERSION}-<abi>.apk"
echo "Users on older builds will be prompted on their next launch."
