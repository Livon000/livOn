-- A sticker may carry its own short sound. The message keeps the URL so a
-- recipient can play it without access to the sender's pack.
alter table public.messages add column if not exists sticker_audio_url text;
