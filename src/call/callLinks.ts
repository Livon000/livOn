/**
 * Deep links used by incoming-call notifications.
 *
 *   livon://incoming-call?sessionId=..&fromId=..&name=..&kind=direct|corom
 *   livon://decline-call?sessionId=..
 *
 * The payload is self-contained so a cold start can rebuild the ringing screen
 * without waiting for a realtime channel that has already moved on.
 */
import type { IncomingCallPush } from './callSignaling';

export type ParsedIncomingCall = IncomingCallPush & { auto: boolean };

function params(url: string): URLSearchParams {
  const query = url.includes('?') ? url.split('?')[1] : '';
  return new URLSearchParams(query.split('#')[0]);
}

export function isIncomingCallLink(url: string): boolean {
  return url.startsWith('livon://incoming-call');
}

export function isDeclineCallLink(url: string): boolean {
  return url.startsWith('livon://decline-call');
}

export function parseIncomingCallLink(url: string): ParsedIncomingCall | null {
  if (!isIncomingCallLink(url)) return null;
  const p = params(url);
  const sessionId = p.get('sessionId') ?? '';
  const fromId = p.get('fromId') ?? '';
  if (!sessionId || !fromId) return null;
  return {
    sessionId,
    fromId,
    chatId: p.get('chatId') ?? undefined,
    name: p.get('name') ?? undefined,
    kind: p.get('kind') ?? undefined,
    mode: p.get('mode') ?? undefined,
    photo: p.get('photo') ?? undefined,
    hostId: p.get('hostId') ?? undefined,
    coromName: p.get('coromName') ?? undefined,
    ts: p.get('ts') ? Number(p.get('ts')) : undefined,
    auto: p.get('auto') === '1',
  };
}

export function parseDeclineCallLink(url: string): string | null {
  if (!isDeclineCallLink(url)) return null;
  return params(url).get('sessionId');
}

export function buildIncomingCallLink(payload: IncomingCallPush, auto: boolean): string {
  const p = new URLSearchParams({
    sessionId: payload.sessionId,
    fromId: payload.fromId,
    chatId: payload.chatId ?? '',
    name: payload.name ?? 'livOn',
    kind: payload.kind ?? 'direct',
    mode: payload.mode ?? 'voice',
    ...(payload.photo ? { photo: payload.photo } : {}),
    hostId: payload.hostId ?? payload.fromId,
    coromName: payload.coromName ?? '',
    ...(payload.ts ? { ts: String(payload.ts) } : {}),
    ...(auto ? { auto: '1' } : {}),
  });
  return `livon://incoming-call?${p.toString()}`;
}

export function buildDeclineCallLink(sessionId: string): string {
  return `livon://decline-call?sessionId=${encodeURIComponent(sessionId)}`;
}
