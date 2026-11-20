This is a new [**React Native**](https://reactnative.dev) project, bootstrapped using [`@react-native-community/cli`](https://github.com/react-native-community/cli).

# Getting Started

> **Note**: Make sure you have completed the [Set Up Your Environment](https://reactnative.dev/docs/set-up-your-environment) guide before proceeding.

## Step 1: Start Metro

First, you will need to run **Metro**, the JavaScript build tool for React Native.

To start the Metro dev server, run the following command from the root of your React Native project:

```sh
# Using npm
npm start

# OR using Yarn
yarn start
```

## Step 2: Build and run your app

With Metro running, open a new terminal window/pane from the root of your React Native project, and use one of the following commands to build and run your Android or iOS app:

### Android

```sh
# Using npm
npm run android

# OR using Yarn
yarn android
```

### iOS

For iOS, remember to install CocoaPods dependencies (this only needs to be run on first clone or after updating native deps).

The first time you create a new project, run the Ruby bundler to install CocoaPods itself:

```sh
bundle install
```

Then, and every time you update your native dependencies, run:

```sh
bundle exec pod install
```

For more information, please visit [CocoaPods Getting Started guide](https://guides.cocoapods.org/using/getting-started.html).

```sh
# Using npm
npm run ios

# OR using Yarn
yarn ios
```

If everything is set up correctly, you should see your new app running in the Android Emulator, iOS Simulator, or your connected device.

This is one way to run your app — you can also build it directly from Android Studio or Xcode.

## Step 3: Modify your app

Now that you have successfully run the app, let's make changes!

Open `App.tsx` in your text editor of choice and make some changes. When you save, your app will automatically update and reflect these changes — this is powered by [Fast Refresh](https://reactnative.dev/docs/fast-refresh).

When you want to forcefully reload, for example to reset the state of your app, you can perform a full reload:

- **Android**: Press the <kbd>R</kbd> key twice or select **"Reload"** from the **Dev Menu**, accessed via <kbd>Ctrl</kbd> + <kbd>M</kbd> (Windows/Linux) or <kbd>Cmd ⌘</kbd> + <kbd>M</kbd> (macOS).
- **iOS**: Press <kbd>R</kbd> in iOS Simulator.

## Congratulations! :tada:

You've successfully run and modified your React Native App. :partying_face:

### Now what?

- If you want to add this new React Native code to an existing application, check out the [Integration guide](https://reactnative.dev/docs/integration-with-existing-apps).
- If you're curious to learn more about React Native, check out the [docs](https://reactnative.dev/docs/getting-started).

# Troubleshooting

If you're having issues getting the above steps to work, see the [Troubleshooting](https://reactnative.dev/docs/troubleshooting) page.

# Learn More

To learn more about React Native, take a look at the following resources:

- [React Native Website](https://reactnative.dev) - learn more about React Native.
- [Getting Started](https://reactnative.dev/docs/environment-setup) - an **overview** of React Native and how setup your environment.
- [Learn the Basics](https://reactnative.dev/docs/getting-started) - a **guided tour** of the React Native **basics**.
- [Blog](https://reactnative.dev/blog) - read the latest official React Native **Blog** posts.
- [`@facebook/react-native`](https://github.com/facebook/react-native) - the Open Source; GitHub **repository** for React Native.

# Android releases and in-app updates

livOn is distributed as a direct APK, not through Google Play. On launch, and
when the app returns to the foreground after six hours, it fetches
`latest.json` from the public Supabase Storage bucket `app-updates`, compares
`versionCode` with the installed build, and shows an update sheet. Tapping
**Update now** downloads the APK for the phone's CPU architecture and opens
Android's package installer. Android always asks the user to confirm the
install.

The first update also needs the **Install unknown apps** permission for livOn
(Android Settings → Apps → livOn → Install unknown apps). The app opens that
screen automatically when it is needed.

## Publish a new version

```sh
npm run release -- --notes "What changed in this build"
```

This command:

1. bumps `versionCode` and the patch version in `android/app/build.gradle`
   and `package.json`,
2. builds signed release APKs split by CPU architecture,
3. uploads the APKs and a new `latest.json` to Supabase Storage,
4. removes APKs for older versions to stay inside the storage quota.

Add `--install` to also install the universal APK on the connected phone.

Other options:

```sh
npm run release -- --minor --notes "New feature"
npm run release -- --major --notes "Big redesign"
npm run release -- --version 2.0.0 --mandatory --notes "Required security update"
```

A `--mandatory` update hides the Later button. Users still confirm the Android
install prompt.

## Requirements

- Supabase CLI logged in (`npx supabase login`) or `SUPABASE_SERVICE_ROLE_KEY`
  set in the environment.
- `jq`.
- A connected Android phone for `--install` (optional).
- The Supabase Storage bucket `app-updates` must exist and be public. The free
  plan caps each file at 50 MB; the per-ABI APKs are about 22–30 MB.

## Signing

> **Important:** the current release build is signed with
> `android/app/debug.keystore`. That key is not secret. Anyone who has it can
> sign a malicious APK that Android would accept as an update to livOn.
>
> Before distributing to people you do not trust, create a private release
> keystore, update `signingConfigs.release` in `android/app/build.gradle`, and
> keep the keystore and passwords out of git. Switching keys means existing
> installs must be uninstalled once, because Android refuses an update signed
> with a different key.

## Files

- `src/updates.ts` — manifest fetch, version/ABI helpers, native download wrapper.
- `src/components/UpdateGate.tsx` — update sheet, progress and error states.
- `android/app/src/main/java/com/livon/LivonUpdaterModule.kt` — download + installer.
- `tools/release-android.sh` — build/upload/publish automation.

# iOS

The iOS target builds and launches on the simulator (verified with Xcode 26.3
and the iOS 26.3.1 runtime). Publishing still needs the Apple Developer
Program; Firebase/APNs, CallKit background ringing and the remaining native
bridges are not wired yet. The exact steps are in
[`docs/ios.md`](./docs/ios.md).

# Corom Chats

Coroms are private group chats that only exist for their members. There is no
search, public directory or link preview: the creator mints a **single-use QR
code for one person at a time**, and the code burns when that person scans it
(and expires after 24 hours). Non-members cannot see the chat, its messages or
its roster.

- Entry point: the **COROMS** chip in the Chats header → **SCAN QR TO JOIN**, or
  **＋** to create one.
- Creator controls: the **QR** pill on their corom row, or tapping the title
  inside the room, opens the invite screen with a generated QR and the roster.
- Group rooms show a group avatar, member count, and sender names above received
  bubbles.

## Database contract

All corom state lives in the existing `chats` / `chat_members` / `messages`
tables, so direct chats and coroms share one message pipeline:

- `chats.type = 'corom'`, plus `name` and `created_by` (`supabase/corom_chats.sql`).
- `corom_invites` — creator-only RLS; `token` is a single-use UUID with
  `expires_at`, `used_by` and `used_at`.
- `create_corom(name)`, `create_corom_invite(chat_id)` (creator only) and
  `join_corom(token)` are `SECURITY DEFINER` RPCs, mirroring `join_direct_chat`.
- `api.chats()` filters `type = 'direct'`; coroms load through `api.coroms()`.

## QR implementation

No camera or SVG dependency is involved:

- `android/app/src/main/java/com/livon/LivonQrModule.kt` encodes invites with
  ZXing core into a PNG in the app cache (`generate`), and opens Google's Code
  Scanner UI for scanning (`scan`, no CAMERA permission required).
- `src/qr.ts` wraps the module and accepts either a bare token or
  `livon://join-corom?token=…`.
