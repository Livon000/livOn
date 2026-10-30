/**
 * livOn — futuristic dark theme.
 * Near-black surfaces with neon blue / cyan accents.
 */

export const colors = {
  // Surfaces
  bg: '#05070D', // app background (near-black, blue tint)
  panel: '#0B1220', // raised panels / inputs
  panelAlt: '#111A2E', // secondary surface
  header: '#070B14', // top bar
  headerDark: '#04060C',

  // Neon accents
  accent: '#00E5FF', // cyan primary
  accentDim: '#0088A8',
  link: '#22D3EE', // interactive text / buttons
  glow: '#00B4FF',
  purple: '#7C5CFF',

  // Bubbles
  outgoing: '#0A2E4A', // my messages (deep blue)
  incoming: '#0E1626', // their messages (dark slate)

  // Text
  text: '#E6F7FF', // primary (icy white)
  subtext: '#6B8CAE', // muted blue-grey
  border: '#16243D', // hairlines
  borderGlow: '#1E4D6B',

  // Status
  danger: '#FF4D6D',
  success: '#22D3EE',
  warning: '#FFB020',
};

/** Neon glow shadow for cards, buttons and bubbles. */
export const glow = (color: string, radius = 12, opacity = 0.55) => ({
  shadowColor: color,
  shadowOpacity: opacity,
  shadowRadius: radius,
  shadowOffset: { width: 0, height: 0 },
  elevation: Math.round(radius / 3),
});

export const gradients = {
  // Used by the header/auth screens for a subtle atmospheric wash.
  header: ['#070B14', '#0A1526', '#070B14'],
  accent: ['#00E5FF', '#22D3EE'],

  // Message bubbles — light at the top edge, deep at the bottom, so the eye
  // reads a lit surface rather than a flat fill.
  bubbleMine: ['#12557F', '#0B3352', '#0A2E4A'],
  bubbleTheirs: ['#17243C', '#101A2C', '#0B1220'],

  // Neural Drop cards: deeper and more transparent than a text bubble so the
  // neon waveform reads as light on glass.
  voiceGlass: ['rgba(9, 16, 32, 0.96)', 'rgba(5, 9, 20, 0.94)', 'rgba(4, 7, 16, 0.96)'],

  // Tombstones ("deleted for everyone") — same card, all the light drained out.
  bubbleDeleted: ['rgba(11, 15, 24, 0.94)', 'rgba(6, 9, 16, 0.94)'],

  // "Frosted glass" surfaces. Not a real blur — the panels are translucent and
  // the content scrolls underneath, which reads the same over a dark theme at
  // a fraction of the cost.
  glassHeader: ['rgba(10, 17, 30, 0.97)', 'rgba(5, 7, 13, 0.90)'],
  glassBar: ['rgba(5, 7, 13, 0.0)', 'rgba(5, 7, 13, 0.88)', 'rgba(5, 7, 13, 0.99)'],
  glassPanel: ['rgba(24, 36, 58, 0.80)', 'rgba(14, 22, 38, 0.65)'],

  // Accent button.
  cta: ['#22D3EE', '#00B8D4'],
};

export function initials(name?: string, phone?: string) {
  const src = (name || '').trim();
  if (src) {
    const parts = src.split(/\s+/).slice(0, 2);
    return parts.map(p => p[0]?.toUpperCase() ?? '').join('');
  }
  if (phone) return phone.slice(-2);
  return '?';
}

/** Deterministic neon avatar colour from a string. */
export function avatarColor(seed: string) {
  const palette = [
    '#00E5FF', '#7C5CFF', '#00B4FF', '#22D3EE', '#4D7CFF',
    '#00FFC6', '#8B5CF6', '#38BDF8', '#2DD4BF', '#A855F7',
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

export function formatTime(ts: number) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatListTime(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  if (sameDay) return formatTime(ts);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}

export function formatDayDivider(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'TODAY';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'YESTERDAY';
  return d.toLocaleDateString([], { day: '2-digit', month: 'long', year: 'numeric' }).toUpperCase();
}
