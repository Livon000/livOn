/**
 * Supabase Edge Function: notify-message
 *
 * Triggered by a Postgres webhook on every INSERT into `public.messages`.
 * Looks up the recipient's device tokens and sends an FCM push via HTTP v1.
 *
 * Secrets required (supabase secrets set ...):
 *   FCM_SERVICE_ACCOUNT  — the full Firebase service-account JSON, as a string
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

type WebhookPayload = {
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  table: string;
  record: {
    id: string;
    chat_id: string;
    sender_id: string;
    text: string;
    kind?: 'text' | 'voice' | 'image' | 'video';
    view_limit?: number | null;
    audio_duration_ms?: number | null;
    created_at: string;
  };
};

/** 73000 -> "1:13". */
function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Google OAuth: turn the service account into an access token for FCM.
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
Deno.serve(async req => {
  try {
    const payload: WebhookPayload = await req.json();
    if (payload.type !== 'INSERT') return new Response('ignored', { status: 200 });

    const msg = payload.record;

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    // Who is in this chat, other than the sender?
    const { data: members } = await supabase
      .from('chat_members')
      .select('user_id')
      .eq('chat_id', msg.chat_id)
      .neq('user_id', msg.sender_id);

    const recipientIds = (members ?? []).map(m => m.user_id);
    if (recipientIds.length === 0) return new Response('no recipients', { status: 200 });

    // Sender name for the notification title.
    const { data: sender } = await supabase
      .from('users')
      .select('name, email, photo_url')
      .eq('id', msg.sender_id)
      .maybeSingle();

    const senderName = sender?.name?.trim() || sender?.email || 'New message';

    // Where should it go?
    const { data: tokens } = await supabase
      .from('device_tokens')
      .select('token, platform')
      .in('user_id', recipientIds);

    if (!tokens || tokens.length === 0) return new Response('no tokens', { status: 200 });

    const sa = JSON.parse(Deno.env.get('FCM_SERVICE_ACCOUNT')!);
    const accessToken = await getAccessToken(sa);

    // Voice notes and photos/videos have no text body — describe them instead
    // of pushing an empty notification.
    const viewLimit = msg.view_limit ?? 0;
    const caption = (msg.text ?? '').trim();
    // A karaoke drop is a voice row carrying a `karaoke:v1:` text block; the
    // recipient is told the media type only, never the song it used.
    const isKaraoke = (msg.text ?? '').startsWith('karaoke:v1:');
    const body =
      msg.kind === 'voice'
        ? `${isKaraoke ? '🎤 Karaoke' : '🧠 Neural Drop'} · ${formatDuration(
            msg.audio_duration_ms ?? 0
          )}`
        : msg.kind === 'image' || msg.kind === 'video'
        ? `${msg.kind === 'image' ? '📷 Photo' : '🎬 Video'}${
            viewLimit === 1 ? ' · view once' : viewLimit === 2 ? ' · view twice' : ''
          }${caption ? ` · ${caption.length > 80 ? `${caption.slice(0, 80)}…` : caption}` : ''}`
        : caption.length > 120
        ? `${caption.slice(0, 120)}…`
        : caption;

    const results = await Promise.all(
      tokens.map(async ({ token, platform }) => {
        // Android is sent a data-only message: the app posts the notification
        // itself from its background handler. A `notification` block would
        // make the FCM SDK post a second, identical notification on top of it.
        // iOS still needs the block — it has no way to display a data-only
        // message.
        const isIos = platform === 'ios';

        const message: Record<string, unknown> = isIos
          ? {
              token,
              notification: { title: senderName, body },
              data: { chatId: msg.chat_id, peerId: msg.sender_id },
              apns: { payload: { aps: { sound: 'default' } } },
            }
          : {
              token,
              data: {
                chatId: msg.chat_id,
                peerId: msg.sender_id,
                title: senderName,
                body,
              },
              android: { priority: 'high' },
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

        // A stale token (UNREGISTERED) should be pruned.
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
    console.error('notify-message error:', e);
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
});
