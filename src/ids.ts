/**
 * Client-side ids.
 *
 * An outgoing message is given its final uuid before it ever reaches the
 * network. That is what makes the offline queue safe to retry: if the insert
 * landed but the response was lost, the second attempt hits the primary key
 * instead of creating a second copy of the same message.
 */

const HEX = '0123456789abcdef';

/** RFC 4122 v4 uuid. Uses the platform RNG when it has one. */
export function newId(): string {
  const platform = (globalThis as any)?.crypto;
  if (typeof platform?.randomUUID === 'function') {
    return platform.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof platform?.getRandomValues === 'function') {
    platform.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  // Version 4, variant 1.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += HEX[bytes[i] >> 4] + HEX[bytes[i] & 0x0f];
    if (i === 3 || i === 5 || i === 7 || i === 9) out += '-';
  }
  return out;
}
