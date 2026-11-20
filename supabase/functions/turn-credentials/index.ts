/**
 * Supabase Edge Function: turn-credentials
 *
 * Returns a fresh ICE server list for calls. TURN credentials are short-lived
 * and provider-specific, so the app never hard-codes them: it asks this
 * function, which asks the TURN provider.
 *
 * Secrets (set with `supabase secrets set ...`):
 *   TURN_PROVIDER         "metered" (default) or "turnix"
 *   TURN_API_KEY          provider API key
 *   TURN_APP              Metered only: the dashboard subdomain, e.g. "livon"
 *                         (-> https://livon.metered.live/api/v1/turn/credentials)
 *   TURN_CREDENTIALS_URL  optional full override URL, for any other provider
 *
 * Without these secrets it returns an empty list, and the app quietly falls
 * back to the static `app-updates/ice.json` list and then to public STUN.
 */

const PROVIDER = (Deno.env.get('TURN_PROVIDER') ?? 'metered').toLowerCase();
const API_KEY = Deno.env.get('TURN_API_KEY') ?? '';
const TURN_APP = Deno.env.get('TURN_APP') ?? '';
const OVERRIDE_URL = Deno.env.get('TURN_CREDENTIALS_URL') ?? '';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=300',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    },
  });

type IceServer = { urls: string | string[]; username?: string; credential?: string };

/** Providers disagree on the envelope; accept array, {iceServers} or {ice_servers}. */
function normalize(body: any): IceServer[] {
  const list = Array.isArray(body)
    ? body
    : Array.isArray(body?.iceServers)
      ? body.iceServers
      : Array.isArray(body?.ice_servers)
        ? body.ice_servers
        : Array.isArray(body?.ice_servers_list)
          ? body.ice_servers_list
          : [];

  const out: IceServer[] = [];
  for (const entry of list) {
    if (!entry) continue;
    // Some providers nest the urls under `url` or return {urls, username, credential}.
    const urls = entry.urls ?? entry.url ?? entry.uris;
    const list = Array.isArray(urls) ? urls : urls ? [urls] : [];
    const cleaned = list.filter((u: unknown) => typeof u === 'string' && u.length > 0);
    if (cleaned.length === 0) continue;
    out.push({
      urls: cleaned as string[],
      username: entry.username ?? entry.user,
      credential: entry.credential ?? entry.password ?? entry.pass,
    });
  }
  return out;
}

async function fetchMetered(): Promise<any> {
  if (!API_KEY) return null;
  if (OVERRIDE_URL) {
    const res = await fetch(OVERRIDE_URL, {
      headers: { Authorization: `Bearer ${API_KEY}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`turn credentials HTTP ${res.status}`);
    return res.json();
  }
  if (!TURN_APP) return null;
  const url = `https://${TURN_APP}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(API_KEY)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`metered HTTP ${res.status}`);
  return res.json();
}

async function fetchTurnix(): Promise<any> {
  if (!API_KEY) return null;
  const res = await fetch('https://turnix.io/api/v1/credentials/ice', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ initiator_client: 'livon', receiver_client: 'livon' }),
  });
  if (!res.ok) throw new Error(`turnix HTTP ${res.status}`);
  return res.json();
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return json({ ok: true });

  const url = new URL(req.url);
  // /turn-credentials/turnix and /turn-credentials/metered select a provider
  // without redeploying, handy when switching accounts.
  const override = url.pathname.split('/').filter(Boolean).pop();
  const provider = override === 'metered' || override === 'turnix' ? override : PROVIDER;

  try {
    const body = provider === 'turnix' ? await fetchTurnix() : await fetchMetered();
    const iceServers = normalize(body);
    if (iceServers.length === 0) {
      console.warn('turn-credentials: no credentials configured, returning empty list');
    }
    return json({ iceServers, provider });
  } catch (e) {
    console.error('turn-credentials error:', e);
    // 200 with an empty list: the app treats this as "use the static fallback".
    return json({ iceServers: [], provider, error: String(e) });
  }
});
