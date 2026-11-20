# Calling: how the media path works, and the free relay setup

## Why calls need a relay (TURN)

WebRTC tries a direct path first (host candidates), then asks a STUN server what
the phone's public address looks like, then — if neither side can be reached —
falls back to a TURN relay.

On Indian mobile carriers (Jio/Airtel/Vi) and most home routers, phones sit
behind carrier-grade NAT. The direct and STUN paths then cannot connect, and
without TURN the call stays in `connecting` until the 22 s timer fails it. That
is the "linking silhouettes… then red error" symptom.

A TURN relay is a small server with a public IP that forwards the encrypted
media packets. It never sees the audio itself, only encrypted DTLS packets.

## Where the credentials come from

```
app start ──► GET /functions/v1/turn-credentials ──► provider REST API
                        │                                  │
                        └────────── iceServers ◄───────────┘
                                        │
                              RTCPeerConnection
```

- `supabase/functions/turn-credentials/index.ts` holds the provider key as a
  Supabase secret and returns a short-lived `iceServers` array.
- `src/call/iceConfig.ts` caches it for ten minutes, then refreshes.
- If the function returns nothing (no key configured, provider down), the app
  falls back to `app-updates/ice.json`, then to public STUN. Calling degrades to
  "works on easy networks" rather than failing to start.

## Free provider setup (no card)

### Metered (recommended, supported out of the box)

1. Sign up at <https://www.metered.ca/stun-turn> — email only, no card.
2. In the dashboard open **TURN Server** and copy:
   - the **API key**, and
   - the app subdomain shown as `https://<app>.metered.live` (or the full
     credentials URL).
3. Set the secrets and redeploy:

   ```bash
   npx supabase secrets set \
     TURN_PROVIDER=metered \
     TURN_API_KEY=... \
     TURN_APP=yourapp
   npx supabase functions deploy turn-credentials \
     --project-ref kysruqhxuwybsunpxudr --use-api --no-verify-jwt --yes
   ```

4. Verify:

   ```bash
   curl -s https://kysruqhxuwybsunpxudr.supabase.co/functions/v1/turn-credentials | jq
   ```

   It must return a non-empty `iceServers` array containing `turn:` URLs.

### Turnix (10 GB/month free, alternative)

```bash
npx supabase secrets set TURN_PROVIDER=turnix TURN_API_KEY=...
npx supabase functions deploy turn-credentials \
  --project-ref kysruqhxuwybsunpxudr --use-api --no-verify-jwt --yes
```

### Any other provider

Set `TURN_CREDENTIALS_URL` to a URL that returns `iceServers` (or an array) and
`TURN_API_KEY`; the function sends it as `Authorization: Bearer <key>`.

## Verifying on a phone

```bash
adb logcat -c && adb shell am force-stop com.livon
adb shell am start -n com.livon/.MainActivity
adb shell am force-stop com.livon && adb shell am start -n com.livon/.MainActivity
adb logcat -d | grep -E '\[call\] (ice config|ice out)'
```

Expected:

```
[call] ice config 5 servers, 4 relay
[call] ice out <peer> relay
```

`relay` candidates only appear when the TURN server accepted the credentials, so
this is a complete test of the relay path — it does not need a second phone.
If `relay` never appears, the credentials are wrong or the provider is down.

## Self-hosted coturn (optional, later)

`tools/setup-coturn.sh` installs a hardened coturn on any Debian/Ubuntu VPS and
prints a ready `ice.json`. Publish it with:

```bash
npm run publish:ice -- --file ./ice.json
```

## Things that do not work

- **Public "free TURN" hostnames.** `openrelay.metered.ca` now resolves to
  192.0.2.1 (TEST-NET-1, unroutable) — that is what silently disabled relayed
  calls. Abused public relays get shut down; anything without an account should
  be treated as dead.
- **coturn on your Mac + ngrok.** TURN allocates a UDP port range
  (49160-49200 here) plus 3478/udp; free tunnels forward a single port and are
  usually TCP-only, so relayed media cannot flow.
- **Free app hosts (Render/Railway/Fly).** They run HTTP services; they do not
  give you UDP relays or the port range TURN needs.
