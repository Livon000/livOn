/**
 * Supabase Edge Function: codepush
 *
 * A tiny, CodePush-compatible update server. The React Native CodePush client
 * (@revopush/react-native-code-push) calls three endpoints under
 * `${serverUrl}/v0.1/public/codepush/`:
 *
 *   GET  update_check?deployment_key=&app_version=&package_hash=&label=…
 *   POST report_status/download
 *   POST report_status/deploy
 *
 * Releases are described by `releases.json` in the public `codepush` Storage
 * bucket, which `tools/release-ota.sh` writes. Every entry is a zip containing
 * `index.android.bundle` (Hermes bytecode) plus the bundled assets.
 *
 * This function only ever serves JavaScript and assets. Native changes still
 * require a new APK through the in-app update gate.
 */

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BUCKET = 'codepush';
const DEPLOYMENT_KEY = 'livon-android-prod';

type Release = {
  label: string;
  packageHash: string;
  packageSize?: number;
  downloadUrl: string;
  targetBinaryRange: string;
  isMandatory?: boolean;
  description?: string;
  createdAt?: string;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    },
  });

// ---------------------------------------------------------------------------
// Minimal semver matching: exact ("1.0.24"), tilde ("~1.0.24"), caret
// ("^1.0.24"), comparators (">=1.0.24 <1.1.0") and "*".
// ---------------------------------------------------------------------------
const parse = (v: string) => {
  const m = v.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

const cmp = (a: number[], b: number[]) => {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
};

function satisfiesComparator(version: number[], token: string): boolean {
  if (token === '*' || token === 'x') return true;
  const m = token.match(/^(>=|<=|>|<|=|\^|~)?\s*(.+)$/);
  if (!m) return false;
  const op = m[1] ?? '=';
  const target = parse(m[2]);
  if (!target) return false;

  switch (op) {
    case '=':
      return cmp(version, target) === 0;
    case '>':
      return cmp(version, target) > 0;
    case '>=':
      return cmp(version, target) >= 0;
    case '<':
      return cmp(version, target) < 0;
    case '<=':
      return cmp(version, target) <= 0;
    case '~':
      return (
        cmp(version, target) >= 0 &&
        version[0] === target[0] &&
        version[1] === target[1]
      );
    case '^':
      return (
        cmp(version, target) >= 0 &&
        (target[0] > 0
          ? version[0] === target[0]
          : target[1] > 0
            ? version[0] === 0 && version[1] === target[1]
            : cmp(version, target) === 0)
      );
    default:
      return false;
  }
}

function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  if (!v) return false;
  return range
    .split('||')
    .some(group =>
      group
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .every(token => satisfiesComparator(v, token))
    );
}

async function loadReleases(): Promise<Release[]> {
  const res = await fetch(
    // Cache-buster: Supabase's CDN otherwise serves the previous manifest for a
    // few minutes after a publish, which makes brand-new OTA releases invisible.
    `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/releases.json?t=${Date.now()}`,
    { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY }, cache: 'no-store' }
  );
  if (!res.ok) return [];
  const body = await res.json().catch(() => ({}));
  const releases = Array.isArray(body?.releases) ? body.releases : [];
  // Newest first; the release script appends, so reverse a copy.
  return releases.slice().reverse();
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return json({ ok: true });

  const url = new URL(req.url);
  const route = url.pathname.replace(/^.*\/v0\.1\/public\/codepush\//, '').replace(/\/+$/, '');

  try {
    // Telemetry: the app telling us it downloaded or applied a bundle. Nothing
    // to do beyond acknowledging, but a 200 keeps the client quiet.
    if (route === 'report_status/download' || route === 'report_status/deploy') {
      await req.body?.cancel();
      return json({ ok: true });
    }

    if (route !== 'update_check') {
      return json({ error: 'not found', route }, 404);
    }

    const deploymentKey = url.searchParams.get('deployment_key') ?? '';
    const appVersion = url.searchParams.get('app_version') ?? '';
    const packageHash = url.searchParams.get('package_hash') ?? '';
    const label = url.searchParams.get('label') ?? '';

    if (deploymentKey !== DEPLOYMENT_KEY) {
      return json({ update_info: { is_available: false } });
    }

    const releases = await loadReleases();
    // Labels are `v1`, `v2`, … and must only ever move forward. Without this
    // guard a client running v4 asks for updates, the newest entry whose hash
    // differs is v3, and the server happily offers a downgrade — which the
    // CodePush client then classifies as a rollback and refuses to install.
    const labelNumber = (value: string) => {
      const m = String(value).match(/(\d+)\s*$/);
      return m ? Number(m[1]) : 0;
    };
    const currentLabel = labelNumber(label);
    const match = releases.find(
      r =>
        satisfies(appVersion, r.targetBinaryRange) &&
        r.packageHash !== packageHash &&
        labelNumber(r.label) > currentLabel
    );

    if (!match) {
      return json({ update_info: { is_available: false } });
    }

    return json({
      update_info: {
        is_available: true,
        label: match.label,
        package_hash: match.packageHash,
        package_size: match.packageSize ?? 0,
        download_url: match.downloadUrl,
        description: match.description ?? '',
        is_mandatory: match.isMandatory === true,
        target_binary_range: match.targetBinaryRange,
        should_run_binary_version: false,
      },
    });
  } catch (e) {
    console.error('codepush error:', e);
    return json({ error: String(e) }, 500);
  }
});
