/**
 * Liv AI client.
 *
 * The model lives behind a Supabase Edge Function so no API key ever ships in
 * the app. The function answers with a sanitised theme patch; this module
 * re-validates every field before it reaches the store, then falls back to the
 * offline parser if the function is missing, slow or returns garbage.
 */
import { supabase } from '../supabase';
import { isPresetId, sanitizeChat, sanitizeColors } from '../theme';
import { interpretLocally } from './local';
import type { LivReply, ThemePatch, ThemeSnapshot } from './types';

const CLOUD_TIMEOUT_MS = 6000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    promise
      .then(value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      });
  });
}

/** Never trust the model: accept only known presets, hex colours and knob ranges. */
function sanitizePatch(raw: unknown): ThemePatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const patch: ThemePatch = {};

  if (isPresetId(data.preset)) patch.preset = data.preset;

  const colors = sanitizeColors(data.colors);
  if (Object.keys(colors).length) patch.colors = colors;

  const chat = sanitizeChat(data.chat);
  // Only the background picker may set a photo: the model has no image and
  // must never be able to point the chat at an arbitrary remote URL.
  delete chat.wallpaperImage;
  if (chat.wallpaper === 'photo') delete chat.wallpaper;
  if (Object.keys(chat).length) patch.chat = chat;

  return Object.keys(patch).length ? patch : null;
}

async function requestCloud(prompt: string, current: ThemeSnapshot): Promise<LivReply | null> {
  const { data, error } = await supabase.functions.invoke('liv-ai-style', {
    body: {
      prompt,
      theme: {
        preset: current.preset,
        colors: current.colors,
        chat: current.chat,
      },
    },
  });

  if (error || !data || typeof data !== 'object') return null;

  const payload = data as Record<string, unknown>;
  const patch = sanitizePatch(payload.patch);
  if (!patch) return null;

  const reply =
    typeof payload.reply === 'string' && payload.reply.trim()
      ? payload.reply.trim().slice(0, 400)
      : 'Done — I updated your livOn style.';

  return { reply, patch, source: 'cloud' };
}

/**
 * Ask Liv AI for a style change.
 *
 * Always resolves: if the cloud path fails, the local interpreter answers.
 * Nothing here can touch messages, calls or any other app.
 */
export async function askLivAi(prompt: string, current: ThemeSnapshot): Promise<LivReply> {
  const cloud = await withTimeout(requestCloud(prompt, current), CLOUD_TIMEOUT_MS);
  if (cloud) return cloud;
  return interpretLocally(prompt, current);
}
