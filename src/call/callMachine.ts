/**
 * Pure call rules: media intent, network quality, and the voice → video
 * handshake. Everything here is a plain function of its inputs so the tricky
 * decisions (what to do when the camera is denied, when a link is "poor",
 * when an upgrade may start) can be tested without a device or a peer.
 *
 * The signaling engine owns the side effects; it asks this module what the
 * next state should be.
 */

export type CallMode = 'voice' | 'video';

export type CallQuality = 'good' | 'fair' | 'poor';

/** Where a mid-call video upgrade is in its handshake. */
export type UpgradeStage = 'idle' | 'outgoing' | 'incoming' | 'declined' | 'accepted';

export type MediaPermissions = { mic: boolean; camera: boolean };

export type MediaIntentResult = {
  /** What the call will actually run as. */
  mode: CallMode;
  /** True when the user asked for video but the camera was not available. */
  fellBack: boolean;
  /** One line the UI can show, or null when nothing needs saying. */
  notice: string | null;
};

/* ── media intent + permissions ─────────────────────────────────────── */

/**
 * A video call needs the camera; a voice call only the microphone. When the
 * camera is refused we do not drop the call — the requirement is to degrade
 * to voice and say so, which is also what a system dialer does.
 */
export function resolveMediaIntent(
  intent: CallMode,
  permissions: MediaPermissions
): MediaIntentResult {
  if (!permissions.mic) {
    return {
      mode: 'voice',
      fellBack: intent === 'video',
      notice: 'Microphone access is off — allow it in Settings to call.',
    };
  }
  if (intent === 'video' && !permissions.camera) {
    return {
      mode: 'voice',
      fellBack: true,
      notice: 'Camera access is off — joining with voice only.',
    };
  }
  return { mode: intent, fellBack: false, notice: null };
}

/* ── network quality ────────────────────────────────────────────────── */

export type NetworkSample = {
  /** Round-trip time in milliseconds (0 when unknown). */
  rttMs: number;
  /** Outbound packet loss, percent 0..100. */
  lossPct: number;
  /** Available outgoing bitrate in kbps (0 when unknown). */
  bitrateKbps: number;
};

/**
 * Callers should treat `poor` as "tell the user", not "tear the call down":
 * a bad patch of mobile data usually recovers on its own.
 */
export function qualityFrom(sample: NetworkSample): CallQuality {
  const { rttMs, lossPct, bitrateKbps } = sample;
  if (lossPct >= 8 || rttMs >= 450 || (bitrateKbps > 0 && bitrateKbps < 120)) return 'poor';
  if (lossPct >= 3 || rttMs >= 250 || (bitrateKbps > 0 && bitrateKbps < 260)) return 'fair';
  return 'good';
}

export type VideoProfile = {
  width: number;
  height: number;
  frameRate: number;
  maxBitrate: number;
};

/**
 * The ladder the encoder follows. Poor links get a smaller frame and a much
 * lower bitrate before they get choppy audio.
 */
export function videoProfileFor(quality: CallQuality): VideoProfile {
  switch (quality) {
    case 'poor':
      return { width: 320, height: 240, frameRate: 12, maxBitrate: 220_000 };
    case 'fair':
      return { width: 640, height: 360, frameRate: 20, maxBitrate: 520_000 };
    default:
      return { width: 1280, height: 720, frameRate: 24, maxBitrate: 900_000 };
  }
}

export function isQualityNoticeWorthy(quality: CallQuality): boolean {
  return quality === 'poor';
}

/* ── voice → video upgrade ──────────────────────────────────────────── */

export type UpgradeEvent = 'ask' | 'accept' | 'decline' | 'cancel' | 'reset';

/**
 * The handshake is deliberately small: only one side may have a request in
 * flight, an acceptance always wins, and anything else returns to idle so a
 * dropped message can never wedge the UI.
 */
export function upgradeStageAfter(stage: UpgradeStage, event: UpgradeEvent): UpgradeStage {
  if (event === 'reset') return 'idle';
  if (event === 'ask') return stage === 'incoming' ? 'incoming' : 'outgoing';
  if (event === 'accept') return stage === 'outgoing' || stage === 'incoming' ? 'accepted' : stage;
  if (event === 'decline') return stage === 'outgoing' || stage === 'incoming' ? 'declined' : stage;
  return stage;
}

/**
 * An upgrade may only be asked for on a live voice call with exactly one
 * other person and a camera to turn on. Group calls keep their audio-only
 * mesh; asking there would need per-peer negotiation.
 */
export function canRequestUpgrade(input: {
  phase: string;
  mode: CallMode;
  peers: number;
  isCorom: boolean;
}): boolean {
  return (
    input.phase === 'inCall' &&
    input.mode === 'voice' &&
    !input.isCorom &&
    input.peers === 1
  );
}

/** Whether a received upgrade prompt should be shown to the user right now. */
export function shouldPromptUpgrade(input: {
  phase: string;
  mode: CallMode;
  isCorom: boolean;
}): boolean {
  return input.phase === 'inCall' && input.mode === 'voice' && !input.isCorom;
}

/* ── copy ───────────────────────────────────────────────────────────── */

/** `m:ss`, matching the in-call timer. */
export function formatCallClock(startedAt: number | null, now = Date.now()): string {
  const total = Math.max(0, Math.round(((startedAt ? now - startedAt : 0) as number) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** The quality pill only exists for fair/poor links. */
export function qualityLabel(quality: CallQuality): string | null {
  if (quality === 'poor') return 'Poor connection';
  if (quality === 'fair') return 'Weak connection';
  return null;
}
