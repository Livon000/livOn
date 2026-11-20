/**
 * Supabase Edge Function: announce-update
 *
 * Sends one announcement push to every registered device (or a subset via
 * `toIds`). Used to tell users that a new in-app update is available; tapping
 * the notification opens livOn, where the UpdateGate shows the download.
 *
 * Body (all optional):
 *   { title?: string, body?: string, toIds?: string[], dryRun?: boolean }
 *
 * Secrets required (same as notify-call / notify-message):
 *   FCM_SERVICE_ACCOUNT — the full Firebase service-account JSON, as a string
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

// ---------------------------------------------------------------------------
// Google OAuth: turn the service account into an access token for FCM.
// (Shared verbatim with notify-call.)
// ---------------------------------------------------------------------------
function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s/g, '');
  const raw = atob(b64);
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  return buf.buffer;
}

function base64url(input: ArrayBuffer | string): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getAccessToken(sa: any): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp: iat + 3600,
    })
  );

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${header}.${claims}`)
  );

  const jwt = `${header}.${claims}.${base64url(sig)}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!res.ok) throw new Error(`token exchange failed: ${await res.text()}`);
  const json = await res.json();
  return json.access_token as string;
}

Deno.serve(async req => {
  try {
    const body = await req.json().catch(() => ({}));
    const title = String(body?.title ?? 'A new livOn update is ready').slice(0, 80);
    const message = String(
      body?.body ?? 'Open livOn and tap Update to get the latest fixes.'
    ).slice(0, 180);
    const dryRun = body?.dryRun === true;
    const toIds = Array.isArray(body?.toIds) ? body.toIds.filter(Boolean) : [];

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    let query = supabase.from('device_tokens').select('token, platform');
    if (toIds.length > 0) query = query.in('user_id', toIds);
    const { data: rows, error } = await query;
    if (error) throw error;

    const tokens = Array.from(
      new Set((rows ?? []).map((r: any) => String(r.token ?? '')).filter(Boolean))
    );
    if (dryRun) {
      return new Response(JSON.stringify({ dryRun: true, devices: tokens.length }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (tokens.length === 0) return new Response('no tokens', { status: 200 });

    const sa = JSON.parse(Deno.env.get('FCM_SERVICE_ACCOUNT')!);
    const accessToken = await getAccessToken(sa);

    const data = {
      type: 'update',
      title,
      body: message,
      chatId: '',
      peerId: '',
    };

    const results = await Promise.all(
      tokens.map(async token => {
        const res = await fetch(
          `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              message: {
                token,
                data,
                android: { priority: 'high', ttl: '86400s' },
              },
            }),
          }
        );

        if (!res.ok) {
          const err = await res.text();
          if (err.includes('UNREGISTERED') || err.includes('NOT_FOUND')) {
            await supabase.from('device_tokens').delete().eq('token', token);
          }
          return { token, ok: false, err };
        }
        return { token, ok: true };
      })
    );

    const sent = results.filter(r => r.ok).length;
    const failures = results.filter(r => !r.ok);
    return new Response(
      JSON.stringify({
        devices: tokens.length,
        sent,
        failed: failures.length,
        errors: failures.slice(0, 3).map(r => ({
          token: r.token.slice(-6),
          err: String(r.err ?? '').slice(0, 300),
        })),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (e) {
    console.error('announce-update error:', e);
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
});
