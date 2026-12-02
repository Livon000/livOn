-- Call logs live in the conversation they belong to, next to the messages.
-- The row's `text` carries a tiny JSON payload (mode, outcome, duration) the
-- same way karaoke rows carry theirs; `kind` only has to say "this is a call".
alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages
  add constraint messages_kind_check
  check (kind in ('text', 'voice', 'image', 'video', 'sticker', 'call'));
