-- Message editing, WhatsApp style.
--
-- Only the sender can change a message's text, which the existing messages
-- UPDATE policy already allows (the same policy "delete for everyone" uses), so
-- this is just the timestamp the bubble needs to label the message "Edited".
-- The UPDATE lands on the realtime channel, so the other side sees the new text
-- without reloading.

alter table public.messages
  add column if not exists edited_at timestamptz;
