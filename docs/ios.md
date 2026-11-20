# iOS release: where the port stands

The iOS target exists and is configured as far as it can be without Xcode, an
Apple account and a Mac with free disk. This document is the exact remainder:
what is already in the repo, what still has to be built, and the order to do it
in.

The app is React Native **0.88** with the new architecture and a deployment
target of **iOS 15.5** (CodePush requires 15.5; React Native's own floor is
15.1). React Native 0.88 requires **Xcode 16.1 or newer**.

## Snapshot

| Area | State |
| --- | --- |
| Bundle id | `com.livon` (both build configurations) |
| Version | `1.0.27` / build `28`, matching the Android APK |
| URL scheme | `livon://` registered in `Info.plist`; `SceneDelegate` forwards `openURLContexts` |
| Permissions | microphone, camera, photo library (+add), local network strings |
| Background modes | `audio`, `remote-notification` |
| CodePush | `CodePushDeploymentKey=livon-ios-prod`, `CodePushServerURL` → Supabase function |
| Call audio route | local pod `ios/LivonCallAudio` (`AVAudioSession` speaker/earpiece) |
| Microphone permission | `ensureMicPermission()` returns `true` on iOS so WebRTC raises the system prompt |
| Push (FCM/APNs) | **not wired** — `PUSH_PLATFORM_READY` is Android-only |
| CodePush server | accepts `livon-android-prod` only; iOS key returns "no update" |
| Signing | no certificate, no team on this Mac |
| Build | **verified**: Xcode 26.3 + iOS 26.3.1 simulator, `BUILD SUCCEEDED`, app launches |

`npm run release` rewrites both `MARKETING_VERSION` and
`CURRENT_PROJECT_VERSION` in the Xcode project along with the Android version,
so the two platforms never drift. Bump the iOS build with a normal Android
release instead of editing the project by hand.

## Hard blockers

1. **Xcode — resolved on this Mac.** Xcode 26.3 is installed with the iOS
   26.3.1 simulator runtime; `xcode-select` points at it. A clean simulator
   build succeeds.
2. **Disk.** 20 GB free after Xcode, Pods (2.1 GB) and DerivedData (1.4 GB) —
   enough for simulator work, but an App Store archive plus a device build
   wants 30 GB+ again. `ios/build/DerivedData` is disposable.
3. **Apple Developer Program, $99/year.** TestFlight and the App Store have no
   free path. A free Apple ID can sideload to one iPhone for 7 days, but it
   cannot use APNs — so incoming calls while the app is closed cannot ring.
   That is the main calling feature, not an optional extra.
4. **Firebase iOS app + APNs key.** Needs `GoogleService-Info.plist` in the
   target and an APNs auth key (`.p8`) uploaded to Firebase Cloud Messaging.
   Until then the app logs "default Firebase app has not been configured" and
   push stays disabled on iOS.

## What works today

- The app **builds and launches** on the iOS 26.3.1 simulator (Xcode 26.3).
- Sign-in opens the Supabase Google OAuth flow; chat, realtime messages,
  presence and profiles use the same JS as Android.
- Foreground and background **audio calls while the app is running** (Supabase
  Realtime signaling + WebRTC P2P + Metered TURN), including the speaker pill.
- In-app incoming-call banner while the app is active.
- Deep links (`livon://incoming-call`, `livon://open-chat`, …).
- Photo picking for avatars via `react-native-image-picker`.
- Silent CodePush checks (they resolve to "no update" until the server learns
  the iOS key).

## What iOS does not have yet

| Feature | Why | Where the JS expects it |
| --- | --- | --- |
| Background / killed-app ringing | Needs PushKit VoIP push + CallKit | `src/notifications.ts`, `src/call/callSignaling.ts` |
| Foreground ringtone | Android rings through its native call notification; iOS has no audio bridge yet, so the banner only vibrates | `src/call/IncomingCallBanner.tsx` |
| Chat push notifications | Needs APNs + Firebase iOS config | `src/notifications.ts`, `src/pushBackground.ts` |
| Call notification actions | CallKit or `UNNotificationAction` | native notification bridge |
| QR generate / scan | `LivonQr` is Android-only | `src/qr.ts` (`supportsQr = false`) |
| Voice notes | `LivonAudio` is Android-only | `src/audio.ts` (`supportsVoice = false`) |
| Photo/video/music sending | `LivonMedia` is Android-only | `src/media.ts` (`supportsMedia = false`) |
| Mic level auras | `LivonMic` is Android-only | `src/call/micMeter.ts` (auras stay ember) |
| APK update gate | Android-only by design | `src/updates.ts` (correctly hidden) |
| Rich haptics | `LivonNotifications.haptic` is Android-only | `src/haptics.ts` (falls back to `Vibration`) |

Every one of those degrades safely: the JS checks the module or a `supports*`
flag before calling, so a missing bridge hides the control instead of crashing.

---

## 1. Xcode (done)

Xcode **26.3** and the **iOS 26.3.1** simulator runtime are installed, and
`xcode-select -p` points at `/Applications/Xcode.app/Contents/Developer`. Check
with:

```bash
xcodebuild -version
xcrun simctl list runtimes
```

Xcode plus its runtime took roughly 20 GB. Keep at least **20 GB** free for
simulator work; an archive for TestFlight wants more. Regenerable space:

```bash
rm -rf ~/Library/Developer/Xcode/DerivedData/*
rm -rf ~/Desktop/livOn/livOn/ios/build/DerivedData
brew cleanup --prune=all
```

The build products live in `ios/build/DerivedData` (1.4 GB) because the build
command below passes `-derivedDataPath`; deleting that folder is always safe.

## 2. CocoaPods (done, 100 pods)

`pod install` has been run. `ios/Podfile.lock` now contains the full graph
(Firebase via SPM, WebRTC/JitsiWebRTC, CodePush, screens, safe-area, gradient,
async-storage, image-picker). Three Podfile decisions are required and are
already committed — keep them when regenerating:

1. **`platform :ios, '15.5'`** — CodePush's podspec requires 15.5, above
   React Native's 15.1 floor. The Xcode target is set to 15.5 too.
2. **`use_frameworks! :linkage => :dynamic`** — React Native Firebase 13 ships
   Firebase only through Swift Package Manager, and static pod linkage produces
   duplicate FirebaseCore symbols. Without this line `pod install` fails.
3. **Image-picker linker flags** — `react-native-image-picker` uses
   `UTType` / `kUTType*` but doesn't link `MobileCoreServices` /
   `UniformTypeIdentifiers`; the `post_install` hook adds both to that pod
   target. Static pods hid this; dynamic frameworks do not.

To regenerate after a native dependency change:

```bash
cd ios && pod install
```

Always open `ios/livOn.xcworkspace`, never the `.xcodeproj`.

## 3. Build and run (verified)

```bash
npm start -- --reset-cache          # separate terminal

xcodebuild -workspace ios/livOn.xcworkspace -scheme livOn \
  -configuration Debug -sdk iphonesimulator \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=26.3.1' \
  -derivedDataPath ios/build/DerivedData build
```

The build finishes with `** BUILD SUCCEEDED **`. Then:

```bash
xcrun simctl boot "iPhone 17"
open -a Simulator
xcrun simctl install booted \
  ios/build/DerivedData/Build/Products/Debug-iphonesimulator/livOn.app
xcrun simctl launch booted com.livon
```

This Mac has both an iOS 18.6 and an iOS 26.3.1 runtime, so a bare
`name=iPhone 16` destination is ambiguous (`iPhone 16` only exists on 18.6).
Add `OS=` or pass the simulator UDID from `xcrun simctl list devices`.

Expected messages in the log:

| Symptom | Cause / fix |
| --- | --- |
| "default Firebase app has not been configured" | Correct for now — the plist is absent. Do not add `FirebaseApp.configure()` until step 4. |
| No push token | Expected; push is gated off on iOS. |
| `LivonQr` / `LivonAudio` / `LivonMedia` absent | Expected; features are hidden. |
| Google OAuth sheet opens on Sign in | Correct; it is the Supabase auth flow. |

## 4. Firebase + APNs

1. Firebase console → project → **Add app → iOS**, bundle id `com.livon`.
2. Download `GoogleService-Info.plist` and add it to
   `ios/livOn/` **and to the livOn target** in Xcode (checkbox "Copy items if
   needed" off, target membership on).
3. Apple Developer portal → Keys → create an **APNs Auth Key (.p8)**, note the
   Key ID and Team ID. Upload it in Firebase → Project settings → Cloud
   Messaging → Apple app configuration.
4. Xcode → target → Signing & Capabilities:
   - add **Push Notifications**;
   - **Background Modes** should already show *Audio* and *Remote
     notifications* (they come from `Info.plist`);
   - confirm `aps-environment` appears in the generated entitlements.
5. `AppDelegate.swift` (this is a new iOS build, so it is safe to add now):

   ```swift
   import Firebase
   import UserNotifications

   @main
   class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
     func application(
       _ application: UIApplication,
       didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
     ) -> Bool {
       FirebaseApp.configure()
       UNUserNotificationCenter.current().delegate = self
       application.registerForRemoteNotifications()
       return true
     }
   }
   ```

   `RNFBMessaging` handles the rest, but the default-app configuration must run
   before any Firebase module is touched.
6. Flip the JS gate in `src/notifications.ts`:

   ```ts
   const PUSH_PLATFORM_READY = Platform.OS === 'android' || Platform.OS === 'ios';
   ```

   Keep it Android-only until the plist and `FirebaseApp.configure()` are
   actually in the build; touching Firebase without them raises an Objective-C
   exception that JS cannot catch.
7. Server side: `supabase/functions/notify-call` and the message trigger must
   send an `apns` block. iOS does not display data-only messages on its own and
   `content-available` alone will not wake a killed app for a call.

## 5. Background calls: PushKit + CallKit

On iOS there is no equivalent of Android's full-screen-intent notification.
An incoming call that must ring while the app is closed needs:

- a **VoIP push** (`PKPushRegistry`, topic `<bundle-id>.voip`) carrying the
  session id and caller name;
- a **CallKit** `CXProvider.reportNewIncomingCall` immediately on receipt
  (Apple rejects apps that use VoIP pushes for anything else);
- Answer / Decline routed back to `src/call/callSignaling.ts` through the
  existing `livon://incoming-call` / `livon://decline-call` links;
- the WebRTC audio session activated with `RTCAudioSession.audioSessionDidActivate`
  (already exposed by `react-native-webrtc`).

That is a native module plus entitlements and server work — the largest single
piece left. Until it exists, calls ring only while livOn is active, which is
what the current build documents.

## 6. Remaining native bridges

Implement these as local pods next to `ios/LivonCallAudio` and add one line each
to `ios/Podfile`. Keep the **module names and method names identical to the
Android modules** — the JS is already written against them.

| Pod | JS contract | Suggested implementation |
| --- | --- | --- |
| `LivonQr` | `generate(payload, size)`, `scan()` | CoreImage `CIFilter.qrCodeGenerator`; `AVCaptureSession` + `AVCaptureMetadataOutput` |
| `LivonAudio` | `startRecording`, `stopRecording`, `cancelRecording`, playback + `onLevel` events | `AVAudioRecorder` / `AVAudioPlayer`, `isMeteringEnabled` |
| `LivonMedia` | upload, audio picker, preview, viewer | `URLSession` multipart/stream upload, `UIDocumentPickerViewController` |
| `LivonMic` | `start`, `stop`, `onLevel` | `AVAudioEngine` tap, RMS per ~90 ms |
| `LivonNotifications` | `showNotification`, `showCallNotification`, `cancelCallNotification`, `haptic`, pending-link helpers | `UNUserNotificationCenter` + `UIImpactFeedbackGenerator`; call actions can be `UNNotificationAction`s until CallKit lands |

When a pod lands, remove the platform guard in the matching `supports*` flag
(`src/qr.ts`, `src/audio.ts`, `src/media.ts`), nothing else.

## 7. CodePush on iOS

`Info.plist` is already pointed at the project's own server:

```xml
<key>CodePushDeploymentKey</key><string>livon-ios-prod</string>
<key>CodePushServerURL</key>
<string>https://kysruqhxuwybsunpxudr.supabase.co/functions/v1/codepush</string>
```

The Edge Function currently hard-codes `DEPLOYMENT_KEY = 'livon-android-prod'`
(`supabase/functions/codepush/index.ts`). Unknown keys get
`{ update_info: { is_available: false } }`, which is why an iOS build is quiet
rather than broken. Before the first iOS OTA:

1. Accept both keys (or a small key → platform map) and keep release lists per
   platform — iOS bundles and Android bundles are not interchangeable.
2. Extend `tools/release-ota.sh` with `--platform ios`: bundle
   `index.js` → `main.jsbundle`, compile with Hermes, zip the same way, and
   publish under the iOS key. Keep labels monotonic **per platform**; the
   server's downgrade guard is shared logic.
3. Keep `targetBinaryRange` in sync with the iOS `MARKETING_VERSION` /
   `CURRENT_PROJECT_VERSION`.

The JS side needs no change: `App.tsx` already wraps the app in `codePush()`
with `ON_APP_START` / `ON_NEXT_RESTART`.

## 8. Signing, TestFlight, App Store

1. Enrol in the Apple Developer Program ($99/year).
2. Register the App ID `com.livon`; enable Push Notifications, Background
   Modes, and (later) PushKit.
3. In Xcode → target → Signing & Capabilities: pick the team, automatic
   signing. Set `DEVELOPMENT_TEAM` if you prefer it in the project file.
4. Archive (`Product → Archive`) and upload to App Store Connect.
5. TestFlight: internal testing needs no review; external testing does.
   Builds expire after 90 days.
6. App Store submission assets:
   - **App icon**: `ios/livOn/Images.xcassets/AppIcon.appiconset` is still the
     empty template. Add a 1024×1024 PNG with no alpha (Xcode generates the
     smaller sizes), then archive;
   - 6.9" and 6.5" iPhone screenshots (plus iPad if you keep iPad support);
   - privacy nutrition labels: contact info (account), photos, audio data,
     device identifiers, diagnostics; **no tracking**;
   - review notes with a test account — calls need two accounts to demo;
   - encryption: `ITSAppUsesNonExemptEncryption=false` is already set; WebRTC
     and HTTPS are standard encryption, which is exempt.
7. `PrivacyInfo.xcprivacy` is already present in the target. Re-check it if a
   new SDK is added (Firebase and WebRTC both ship their own manifests).

## 9. Verification before calling it done

```bash
npx tsc --noEmit
npx --no-install jest
plutil -lint ios/livOn/Info.plist ios/livOn/PrivacyInfo.xcprivacy
cd ios && pod install

xcodebuild -workspace ios/livOn.xcworkspace -scheme livOn \
  -configuration Debug -sdk iphonesimulator \
  -destination 'platform=iOS Simulator,name=iPhone 17,OS=26.3.1' \
  -derivedDataPath ios/build/DerivedData build
```

Then on a device: sign in on two accounts, place a foreground call, toggle the
speaker pill, background the app during a call (audio should continue), and
kill the app and call it again (expected to fail until CallKit lands).
