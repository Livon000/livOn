/**
 * Supabase Edge Function: notify-call
 *
 * Invoked by the app before ringing a peer (`supabase.functions.invoke`).
 * Wakes backgrounded / killed phones with a high-priority, data-only FCM
 * message so the native background handler can post the full-screen incoming
 * call notification.
 *
 * Body:
 *   { toIds: string[], sessionId, chatId?, fromId, name?, kind?, hostId?, coromName? }
 *
 * Secrets required (same as notify-message):
 *   FCM_SERVICE_ACCOUNT — the full Firebase service-account JSON, as a string
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

// ---------------------------------------------------------------------------
// Google OAuth: turn the service account into an access token for FCM.
// (Shared verbatim with notify-message.)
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

// ---------------------------------------------------------------------------
type CallPayload = {
  toIds: string[];
  sessionId: string;
  chatId?: string;
  fromId: string;
  name?: string;
  kind?: 'direct' | 'corom' | string;
  hostId?: string;
  coromName?: string;
  ts?: number;
};

Deno.serve(async req => {
  try {
    const body: CallPayload = await req.json();
    const toIds = Array.isArray(body?.toIds) ? body.toIds.filter(Boolean) : [];
    if (!body?.sessionId || !body?.fromId || toIds.length === 0) {
      return new Response('missing fields', { status: 400 });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const name = (body.name ?? 'livOn').trim() || 'livOn';
    const isCorom = body.kind === 'corom';
    const title = name;
    const notificationBody = isCorom
      ? `${name} started a Corom call${body.coromName ? ` · ${body.coromName}` : ''}`
      : `${name} is calling you`;

    const { data: tokens } = await supabase
      .from('device_tokens')
      .select('token, platform')
      .in('user_id', toIds);

    if (!tokens || tokens.length === 0) return new Response('no tokens', { status: 200 });

    const sa = JSON.parse(Deno.env.get('FCM_SERVICE_ACCOUNT')!);
    const accessToken = await getAccessToken(sa);

    const data = {
      type: 'call',
      sessionId: body.sessionId,
      chatId: body.chatId ?? '',
      fromId: body.fromId,
      name,
      kind: isCorom ? 'corom' : 'direct',
      hostId: body.hostId ?? body.fromId,
      coromName: body.coromName ?? '',
      ts: String(body.ts ?? Date.now()),
      title,
      body: notificationBody,
    };

    const results = await Promise.all(
      tokens.map(async ({ token, platform }) => {
        const isIos = platform === 'ios';

        // Android: data-only. The app's background handler posts the
        // full-screen call notification itself using the `calls` channel.
        const message: Record<string, unknown> = isIos
          ? {
              token,
              notification: { title, body: notificationBody },
              data,
              apns: {
                payload: {
                  aps: { sound: 'default', 'interruption-level': 'time-sensitive' },
                },
                headers: { 'apns-priority': '10' },
              },
            }
          : {
              token,
              data,
              android: {
                priority: 'high',
                ttl: '60s',
              },
            };

        const res = await fetch(
          `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ message }),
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

    return new Response(JSON.stringify({ sent: results.length, results }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (e) {
    console.error('notify-call error:', e);
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
});
