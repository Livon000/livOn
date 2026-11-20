/**
 * ICE server configuration, fetched at runtime.
 *
 * Calls only connect across different carriers / networks when at least one
 * relay (TURN) server is reachable. TURN credentials rotate and expire, so the
 * list lives in Supabase Storage (`app-updates/ice.json`) instead of being
 * baked into the APK:
 *
 *   {
 *     "iceServers": [
 *       { "urls": ["turn:turn.example.com:3478?transport=udp"],
 *         "username": "livon", "credential": "…" }
 *     ]
 *   }
 *
 * Anything the server returns is appended to a public STUN entry, so a bad or
 * empty document degrades to the previous STUN-only behaviour instead of
 * breaking calling. The list is cached for ten minutes and refreshed in the
 * background; the call path never waits on the network.
 */
import { SUPABASE_URL } from '../supabase';

export type IceServerConfig = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

const ICE_CONFIG_URL = `${SUPABASE_URL}/storage/v1/object/public/app-updates/ice.json`;
/**
 * Preferred source: our own function, which mints short-lived credentials from
 * the TURN provider. Static `ice.json` stays as a manual fallback, and public
 * STUN as the last resort, so a provider outage never breaks calling outright.
 */
const TURN_CREDENTIALS_URL = `${SUPABASE_URL}/functions/v1/turn-credentials`;

/** Always present: the cheap path that works on most home/mobile networks. */
const STUN: IceServerConfig[] = [
  {
    urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
  },
];

const TTL_MS = 10 * 60 * 1000;

let servers: IceServerConfig[] = STUN;
let fetchedAt = 0;
let inFlight: Promise<void> | null = null;

/** What the next RTCPeerConnection should use. Synchronous, never blocks. */
export function currentIceServers(): IceServerConfig[] {
  return servers;
}

function usable(server: any): server is IceServerConfig {
  if (!server) return false;
  const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
  return urls.some((u: unknown) => typeof u === 'string' && u.trim().length > 0);
}

/**
 * Refreshes the list when the cache is stale. Safe to call on every call start
 * and on app foreground; concurrent calls share one request.
 */
export async function refreshIceServers(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - fetchedAt < TTL_MS) return;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      let remote: IceServerConfig[] = [];

      // 1. Short-lived credentials from the TURN provider (preferred).
      try {
        const res = await fetch(`${TURN_CREDENTIALS_URL}?t=${now}`, {
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const body = await res.json().catch(() => null);
          remote = Array.isArray(body?.iceServers) ? body.iceServers.filter(usable) : [];
        }
      } catch {
        // Provider unreachable; try the static list below.
      }

      // 2. Hand-published static list, if the function had nothing.
      if (remote.length === 0) {
        try {
          const res = await fetch(`${ICE_CONFIG_URL}?t=${now}`, {
            headers: { Accept: 'application/json' },
          });
          if (res.ok) {
            const body = await res.json().catch(() => null);
            remote = Array.isArray(body?.iceServers) ? body.iceServers.filter(usable) : [];
          }
        } catch {
          // keep STUN only
        }
      }

      servers = remote.length > 0 ? [...remote, ...STUN] : STUN;
      fetchedAt = now;
      const relays = servers.filter(s => {
        const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
        return urls.some(u => String(u).startsWith('turn:') || String(u).startsWith('turns:'));
      }).length;
      console.log('[call] ice ready', servers.length, 'servers,', relays, 'relay');
    } catch {
      // Offline or blocked: keep whatever we already have.
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}
