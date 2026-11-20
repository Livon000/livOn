# Silent updates (CodePush)

livOn has two independent update channels. They solve different problems and
must not be confused:

| | CodePush (this document) | APK gate (`latest.json`) |
| --- | --- | --- |
| Ships | JavaScript + bundled assets | Native code, permissions, manifest, icons, new native packages |
| User sees | Nothing — download in background, applied on next launch | "Update available" sheet with download + installer |
| Command | `npm run release:ota` | `npm run release` |
| Server | `codepush` Edge Function + `codepush` bucket | `latest.json` + APKs in `app-updates` bucket |

Rule of thumb: if the change touches `android/`, `ios/`, `app.json` native
config, or adds/removes an npm package with native code, it needs
`npm run release`. Everything else can go out silently.

## How it works

- `App.tsx` is wrapped in `codePush()` with `checkFrequency: ON_APP_START`,
  `installMode: ON_NEXT_RESTART` and `mandatoryInstallMode: ON_NEXT_RESTART`.
  A check runs on every cold start, the bundle downloads in the background, and
  it is applied the next time the app starts. It never reloads mid-session,
  because a reload during a call would drop the call.
- `MainApplication.kt` passes `CodePush.getJSBundleFile()` to
  `getDefaultReactHost(...)`, so the runtime decides between the bundle shipped
  in the APK and the newest downloaded bundle.
- `android/app/src/main/res/values/strings.xml` holds the deployment key and
  the update server URL.
- `supabase/functions/codepush/index.ts` answers the standard CodePush
  `update_check` call and serves bundles from the public `codepush` bucket.

## Publishing an update

```bash
npm run release:ota -- --notes "Fix call banner overlap"
npm run release:ota -- --notes "Critical ring fix" --mandatory
```

The script bundles JS, compiles it to Hermes bytecode, zips the bundle plus
assets, computes the CodePush package hash, uploads the zip and appends a
release entry to `codepush/releases.json`.

`--target` overrides which binary version the bundle targets; it defaults to
`package.json` version, so publish only against the version of the APK that is
currently shipped. A 1.0.24 bundle is never delivered to a 1.0.23 app.

Keep the last 10 bundles; older ones are deleted automatically.

## Verifying on a device

```bash
adb logcat -c && adb shell am force-stop com.livon
adb shell am start -n com.livon/.MainActivity
adb logcat -d | grep '\[CodePush\]'
```

A successful cycle looks like:

```
[CodePush] Checking for update.
[CodePush] Downloading package.
[CodePush] Update is installed and will be run on the next app restart.
```

Restart the app, and the next log line shows the bundle path:

```
[CodePush] Loading JS bundle from "/data/user/0/com.livon/files/CodePush/<hash>/index.android.bundle"
[CodePush] Reporting CodePush update success (v1)
```

Settings also shows `livOn 1.0.24 · update v1` when a silent update is running.

## Rolling back

Publishing a new bundle that reverts the JS is the normal rollback: it lands on
the next launch like any other update. To force every device back to the APK's
own bundle, point `releases.json` at an empty release list (or delete it), and
clear the app's updates with `codePush.clearUpdates()` if needed.

## iOS

The iOS target is wired the same way in `ios/livOn/Info.plist`
(`CodePushDeploymentKey=livon-ios-prod`, `CodePushServerURL` pointing at the
same function), but the Edge Function only recognises `livon-android-prod`
today. An iOS build therefore checks, gets "no update", and stays quiet. The
server and release-script changes needed before the first iOS OTA are listed in
[`ios.md`](./ios.md#7-codepush-on-ios).

## Limits

- No native changes. Anything that requires a rebuild must go through
  `npm run release`.
- Bundle size is capped by Supabase Storage (50 MB per object); current
  bundles are about 1.3 MB.
- The package hash is the CodePush *folder* hash: SHA-256 over the sorted
  `<relative path>:<file sha256>` list. Do not switch it to the zip hash — the
  client rejects the update with "The update contents failed the data integrity
  check."
