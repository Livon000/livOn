# Shadow Call — Architecture Plan

> Akatsuki-style holographic silhouette calls for livOn. Dark canvas, glowing
> translucent avatars, aura intensity that rises with a speaker's voice.
> No faces, no rooms, no clothes — presence projected from one dark place to another.

Status: **plan (approved direction)** — no call code exists yet.

---

## 1. Ground truth: what the codebase already has

| Asset | Where it lives | Reuse |
|---|---|---|
| Supabase Realtime channels | `src/socket.ts` (`subscribeToChat`, `subscribeToAllMessages`) | Exact pattern to copy for the signaling channel |
| Zustand store + optimistic updates | `src/chatStore.ts`, `src/chatCache.ts` (800 ms disk persistence) | `callStore.ts` follows the same shape |
| Mic permission flow with friendly copy | `src/audio.ts` (`ensureMicPermission`) | Called before any call attempt |
| Waveform / level plumbing | `LivonAudio` native module, `onRecordingProgress` events | Concept reused; live calls use WebRTC stats instead |
| FCM data-push with tap-to-open | `src/notifications.ts` + `LivonNotifications.getPendingChat` | Incoming-call push uses the same mechanism |
| Edge Function push pipeline | `supabase/functions/notify-message` (Postgres webhook → FCM HTTP v1) | Clone as `notify-call` |
| Neon design language | `src/theme.ts` (`bg #05070D`, `accent #00E5FF`, `purple #7C5CFF`, `glow()` helper), `src/ui.tsx` (`Avatar` with `avatarColor()`, `StatusDot`, `GlowDivider`) | Silhouettes are avatars re-colored and shadow-shaped |
| Android-only native modules | `android/app/src/main/java/com/livon/` | Pattern for the future segmentation module |

What is **missing** (the real work):

- No WebRTC anywhere (`react-native-webrtc` not installed).
- No live audio or video — only recorded voice notes.
- No presence (typing is UI-only; `sendTyping` is a documented stub).
- No TURN servers — Supabase Realtime carries *data*, not media.
- No Android **CallStyle** notification support for incoming calls.

## 2. Stack decisions

| Concern | Choice | Why |
|---|---|---|
| Media transport | `react-native-webrtc` | Only mature RN WebRTC lib; bare-RN friendly, matches Android-first plan |
| Signaling | Supabase Realtime channel (`broadcast` + `presence`) | Already proven in-app; auth flows through the existing Supabase session; zero new infra |
| NAT traversal | STUN: Google (`stun:stun.l.google.com:19302`). TURN: **Metered** (`turn.metered.ca`) or self-hosted `coturn` on a VPS | Supabase has no TURN; P2P silently fails behind carrier CGNAT without it. TURN keys live server-side in Edge Function responses, never in the bundle |
| Media servers (v1–v2) | None — full mesh P2P | 1:1 calls don't need SFU. Bandwidth: one uplink/downlink |
| Group "ritual" calls (Phase 3) | Self-hosted LiveKit (SFU) | Mesh caps out ≈ 4 participants; LiveKit has a first-class RN SDK and can reuse the same silhouette rendering |
| Level metering | `RTCRtpSender/Receiver.getStats()` → `audioLevel` (≈ 2 Hz) | No extra native code; drives the glow. `onRecordingProgress` levels are for *recordings*, not live tracks |
| Future silhouette video | Kotlin module: CameraX → MediaPipe **Selfie Segmentation** → masked capturer → WebRTC | Frame shaders on WebRTC tracks are not reachable from JS; native frame processing is the only clean path on Android |

Explicitly **rejected**: Agora (vendor lock, cost pattern), LiveKit-only from day one
(SFU is overkill for 1:1 and couples the biggest feature to external infra),
Apple Vision (app is Android-first).

## 3. That map — system overview

```
 Caller A                         Signaling (Supabase)                Callee B
─────────                ─────────────────────────────────          ─────────
 callStore.ts                 channel `call:{chatId}`               callStore.ts
   │   ── presence:ring ───────────────▶────────────────▶  ProjectionSeal screen
   │   ◀── presence:accept ──────────────────────────────       │
   │   ◀── offer (broadcast) ────────────────────────────       │
   │   ── answer ───────────────────────────────────────▶       │
   │   ◀── ice ─ ─ ─ ─ ─ ─ ─ ICE candidates ─ ─ ─ ─ ─ ─ ▶       │
   │                                                            │
   └────────── P2P media (STUN/TURN) ── audio only ──────────────┘
                    ▲
                    └── getStats audioLevel → silhouette glow (both sides)
```

Push notification only covers the **ring** when the app is dead/backgrounded;
once the app is alive, presence/broadcast does everything in realtime.

## 4. Signaling protocol

New file `src/call/callSignaling.ts`. One Supabase channel per call attempt,
room name = `call:{sessionId}` where `sessionId` is a `crypto.randomUUID()`
minted by the caller (**not** `chatId` — a chat can host many attempts; collision
-joiners would otherwise cross-talk stale rooms).

All events use `channel.send({ type: 'broadcast', event, payload })`:

| Event | Dir | Payload | Purpose |
|---|---|---|---|
| `ring` | A→B | `{ sessionId, chatId, fromId, toIds, kind: 'shadow' }` | Also mirrored via FCM push for dead app |
| `accept` | B→A | `{ sessionId }` | Transition to `connecting` |
| `decline` | B→A | `{ sessionId, reason }` | Caller tears down; A logs a missed call |
| `offer` | A→B | `{ sessionId, sdp }` | Caller owns the offer (avoids glare) |
| `answer` | B→A | `{ sessionId, sdp }` | |
| `ice` | ↔ | `{ sessionId, candidate }` | Trickle ICE |
| `state` | ↔ | `{ sessionId, phase }` | `connected / muted / leaving` — cheap UI sync |
| `bye` | ↔ | `{ sessionId }` | Graceful hangup |

Reliability contract:

- `ring` is **durable**: an `incoming_calls` row (see §8) makes the ring
  survive an FCM retry; broadcast is best-effort, the row is truth on reconnect.
- Every other event is allowed to be lossy *except* offer/answer, which are
  retried with the same `sessionId` until an ack broadcast arrives.
- Callee must verify the caller is a member of `chatId` (RLS makes the
  `incoming_calls` select fail otherwise) — stranger rings are structurally
  impossible, mirroring the corom philosophy.

## 5. Call state machine (`src/call/callStore.ts`, zustand)

```
idle ── call(chat, peers) ──▶ ringOut ──accept──▶ connecting ─connected─▶ inCall ──bye/leave──▶ idle
        │                      │  ▲                  │ timeout (45 s)   ▲ failed
        └── onRing ──────────▶ │  └── timeout/cancel └──────────────────┘
                               └────▶  ringing → no answer (30–45 s) → missed
```

Store surface mirrors `chatStore` conventions:

```ts
type CallState = {
  phase: 'idle' | 'ringOut' | 'ringing' | 'connecting' | 'inCall' | 'failed';
  sessionId: string | null;
  chat: { id: string; name: string } | null;
  participants: Participant[];      // id, seat, speaking, muted, connection
  micMuted: boolean;
  startedAt: number | null;
};
```

One active call, globally. `RootNavigator` renders `<CallLayer />` **above the
tab navigator** (a full-screen overlay, not a route) so an incoming call
interrupts any screen — same philosophy as the update sheet in `UpdateGate.tsx`.

## 6. The rendering: silhouette avatars

New file `src/call/AvatarSilhouette.tsx`. Deliberately **procedural** in v1 —
no video track is decoded on screen; the avatar is a composed vector shape
driven by live audio state. This is what makes Phase 1 shippable.

Composition (all Animated loop-registered values, fixed to 60 fps by batching):

| Layer | Construction | Animation driver |
|---|---|---|
| `aura` | radial-ish glow from 3 stacked `LinearGradient` rings (matching existing faux-glass technique — no blur lib) | `audioLevel` (0..1), spring-smoothed, EMA over ~3 samples |
| `body` | translucent single-color `View` with `borderRadius` shaped as hood/torso silhouette | slow idle sway (`transform: rotate` ±2°, 6 s period) |
| `flicker` | overlay `View`, animated opacity 1.0→0.86 | pseudo-random value noise, 90–140 ms ticks |
| `scanlines` | repeating `LinearGradient` stripe overlay | translate at 12 px/s, loops forever |
| `ring` | circular seat marker; hash-reused from `avatarColor(userId)` so each member owns a hue (purple/crimson/cyan by hash tier) | steady; brightens 1 step while `speaking` |

Palette rules: caller's echo is drawn slightly brighter on the local side
("self-projection"); bodies at ~70% opacity; **faces never render** because
there is no camera input at all in v1 — the weakest link is absent, not hidden.

Speaking detection:

```ts
// every 500 ms while inCall, per participant
const stats = await pc.getStats();
// consume `inbound-rtp.audioLevel` (remote) / `outbound-rtp.audioLevel` (local)
// map: level < 0.05 → silent, else speaking = EMA(level)
```

Aura intensity tiers (mirrors the sealing-ritual feel): `silent` dim ember →
`speaking` steady glow → `loud` (level > 0.5) glow overshoot + 1 px scale pulse.

**Spatial layout** (`src/call/RingLayout.tsx`): participants seated on an
ellipse; caller at 6 o'clock, callee opposite. *True* stereo panning of WebRTC
remote audio is not reachable from JS, so v1 fakes it honestly:

- Non-focus seats render 12% smaller at 70% brightness.
- The **active speaker's seat** gets a light scale-up emphasis so attention
  follows the ear, not just the eye.
- Native stereo `AudioTrack` channel-mapping is listed as a Phase 2 native
  enhancement (Kotlin `setVolume(panning)` on the track's audio sink).

## 7. Incoming call UX — "the projection seal"

- `src/call/ProjectionSeal.tsx` — full-screen overlay, pure black.
  Center: the caller's silhouette avatar inside an **expanding contractive
  ring pair** (two `Animated` circles phase-offset, evoking the Akatsuki
  summon ring). Text: `INCOMING PROJECTION // {name}`. Buttons: **JOIN** /
  **DISPRACT**.
- When app is foregrounded: `ring` broadcast fires, seal overlays instantly.
  Foreground FCM data payload triggers the same path (`liveListener` already
  exists in `notifications.ts`).
- When app is dead/backgrounded: FCM push (data-only, channel
  `livOn calls`, IMPORTANCE_HIGH + full-screen intent, §8) → native
  **CallStyle notification** (Android 12+; requires ~1 day of Kotlin work in
  `LivonNotifications`) with Answer/Decline actions that deep-link
  `livon://join-call?session=…` — handled like `getPendingChat` today.
- Decline writes a missed-call system message (§8) so history stays honest.

## 8. Touches to existing systems

### Database (new migration `supabase/shadow_call.sql`)

```sql
-- durable ring, allows reconnect + stranger-proof via RLS
create table incoming_calls (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid references chats(id) not null,
  caller uuid references profiles(id) not null,
  session_id uuid not null unique,
  created_at timestamptz default now(),
  expires_at timestamptz not null           -- created_at + 45 s
);
-- RLS: select/insert/delete only for members of chat_id

-- call log rides the existing messages pipeline
alter table messages
  add column call_kind text check (call_kind in ('missed','ended','declined'));
-- rows: kind='text', call_kind set, text = duration summary for searchability
```

Log rows are inserted by the caller at teardown (`ended`, with duration),
by callee on decline (`declined`), and by either on ring timeout (`missed`).
Because it is one `messages` row, **push, chat list previews, and realtime
all work with zero new plumbing**.

### Edge Function — clone `notify-message` → `supabase/functions/notify-call`

Postgres webhook on `incoming_calls` INSERT → FCM data-only message:
`{ type: 'call', chatId, sessionId, callerName }` to callee tokens.
Delete webhook on caller cancel (or short TTL row).
Supports the CallStyle notification channel.

### `src/notifications.ts`

Add `CALL` channel creation (`IMPORTANCE_HIGH`, full-screen intent),
`getPendingCall()` alongside `getPendingChat()`, and `callStyle` support.
Native changes in `LivonNotifications` are only needed for CallStyle
(Android 12+) — everything else reuses existing methods.

### `src/socket.ts`

- Add `subscribeToPresence()` — Supabase Presence channel keyed by user id;
  payload `{ ready: boolean, inCall: boolean }`. Powers the **"Ready to
  Project"** ghost-dot status in `PeopleScreen` (faint flickering
  `StatusDot` variant) and prevents double-ringing someone already in a call.
- While implementing presence anyway, wire the dormant typing indicator:
  `sendTyping` finally broadcasts — a free bonus fix.

### `src/audio.ts`

Export a `micPermissionState()` split from `ensureMicPermission()` so the call
layer can pre-flight *before* showing the ring UI, rather than popping the
dialog mid-gesture (same trap the voice-note code documents).

## 9. Dependencies & permissions

```
npm i react-native-webrtc
```

- `react-native-webrtc` ships its own Android bits; no CocoaPods drama on the
  Android-first path. Pin a version compatible with RN 0.88 / React 19.
- `AndroidManifest.xml`: `RECORD_AUDIO` already requested at runtime via
  `LivonAudio` flow; **no new permission** for audio-only calls
  (`MODIFY_AUDIO_SETTINGS`, optional, for speaker routing).
- `Foreground service type microphone` (Android 14+) for the CallStyle
  notification if it plays media from a killed-cold-start.
- iOS note: react-native-webrtc works on iOS too; only `LivonAudio`-dependent
  bits (voice notes) stay Android-only per existing convention.

## 10. Milestones (each independently shippable to your APK users)

**M0 — Presence + visual language (≈ 1 day, no native work)**
- `subscribeToPresence`, "Ready to Project" statuses, `AvatarSilhouette`
  component with idle animation (no call wiring — gut-check the aesthetic
  first; this is the cheapest possible look-test).

**M1 — Signaling skeleton (≈ 1 day)**
- `callSignaling.ts`, `callStore.ts`, `incoming_calls` migration, `notify-call`
  Edge Function, `CallLayer` overlay + `ProjectionSeal`, ring/accept/decline
  end-to-end **without media** — so you can already see the ritual flow work
  before audio exists.

**M2 — Live audio (≈ 1–2 days + STUN/TURN account)**
- `react-native-webrtc`, offer/answer/ICE plumbing, `getStats` level → glow,
  mute, speaker toggle, hangup, call-log messages, FCM push to dead app,
  basic ring timeout rules. Turn-account decision: Metered vs coturn.

**M3 — Incoming-call polish (≈ 1 day, small Kotlin task)**
- CallStyle notification, full-screen intent, `livon://join-call` deep link,
  banner ring while in another chat.

**M4 — Shadow video (≈ 1–2 weeks, the flagship)**
- Kotlin module `LivonShadow`: CameraX + MediaPipe Selfie Segmentation
  → masked `Bitmap` pipeline → WebRTC video capturer streaming the silhouette.
  Receiver-side: plain `RTCView` (the mask travels *with* the stream —
  faces never cross the network, which is the actual privacy guarantee).
- Bandwidth-dupe guard for weak networks: a luma/contrast-shader fallback that
  streams a 240×320 mask-only video (~25 kbps) when energy or signal is tight.

**M5 — Corom rituals (open scope)**
- Migrate group calls to self-hosted LiveKit. Silhouette component is reused
  as-is; only media plumbing changes. Multi-seat circle layout with speaker
  emphasis already exists from M2.

## 11. Risks & open questions

| Risk | Mitigation |
|---|---|
| TURN cost/ops burden | Start Metered free tier (10 GB/mo); measure per-call relay usage in M2 telemetry before committing to coturn |
| Supabase Realtime broadcast latency spikes under load | offer/answer/ice are retried; call livable even on 300 ms signaling |
| `getStats` audioLevel quality varies per device | Clamp + EMA; fall back to RMS from `onRecordingProgress`-style native metering if a device reports zeros |
| Battery/background audio | Foreground-service only while `inCall`; gRPC-style keepalive not needed (WebRTC keeps its own ice-heartbeats) |
| **CallStyle implementation surprise** | Scoped to M3, isolated in one Kotlin class; if it drags, ship M2 without it (in-app ringing only) and land it after |
| RLS on `incoming_calls` | Mirror the exact policy style of `corom_invites` (creator-member-only) |
| User privacy if video slips through in M4 | Mask applied in Kotlin **before** the capturer; add a debug toggle that logs a red-paint check ("no raw frame ever reaches the sender pipeline") |
